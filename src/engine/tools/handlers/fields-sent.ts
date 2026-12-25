// Which settings let tmb send a change to a mirrored issue's type, labels, assignees and priority. The Human's edit asks before it is sent, and
// the syncer asks again before it sends one that waited, so both keep to one rule.
import { mustAllow, renameSteps, type Settings, settingsOf, syncOf } from "../../workspace/index.ts";

/** The fields of a mirrored issue tmb writes to its remote only under `sync.issues.direction = "bidirectional"` with `sync.issues.push` holding `fields` (trustmybot/tmb#948). */
export const BIDIRECTIONAL_FIELDS = ["type", "labels", "assignees", "priority"] as const;

/**
 * Why tmb does not send those fields of an issue of `repo`, as the start of a sentence, and the values that would have it do so; null when it
 * sends them. Each value is named where it is in force, the repo's own table or the workspace's. Where the repo sets one of them itself,
 * what to change is named in its own table, so no other repo changes with it. `named` names the repo beside a workspace's value too, for a
 * refusal that speaks of two repos.
 */
function fieldsNotPushed(settings: Settings, repo: string | null, named = false): { why: string; needs: string } | null {
  const inForce = settingsOf(settings, repo);
  // The repo's own values, when they have effect.
  const own = inForce === settings || repo === null ? undefined : settings.repos?.[repo]?.sync;
  // While sync is off, what the setting says once it is on, so the refusal names all there is to change.
  const issuesOf = ({ sync }: Settings) => syncOf({ sync: sync === null ? null : { ...sync, enabled: true } }).issues;
  const off = inForce.sync?.enabled === false;
  const { direction, push } = issuesOf(inForce);
  const pull = direction !== "bidirectional";
  if (!off && !pull && push.includes("fields")) return null;
  const inRepo = (before: string, value: string, isOwn: boolean): string => {
    if (isOwn) return `${before} the repo ${repo}'s ${value}`;
    if (!named) return `${before} ${value}`;
    if (inForce !== settings) return `${before} ${value} in the repo ${repo}`;
    const where = repo === null ? "the project folder" : `the repo ${repo} as it is ${settings.repos?.[repo] === undefined ? "not in repos" : "exempt"}`;
    return `${before} the workspace's ${value}, in force for ${where},`;
  };
  const why = off
    ? inRepo("while", "sync.enabled is false", own?.enabled !== undefined)
    : pull
      ? inRepo("under", 'sync.issues.direction = "pull"', own?.issues?.direction !== undefined)
      : inRepo("while", 'sync.issues.push does not hold "fields"', own?.issues?.push !== undefined);
  // Under pull the push in force is empty; once the direction is set, the workspace's counts again for a repo with none of its own.
  const pushes = (own?.issues?.push ?? issuesOf(settings).push).includes("fields");
  const needs = [...(off ? ["sync.enabled = true"] : []), ...(pull ? ['sync.issues.direction = "bidirectional"'] : []), ...(pushes ? [] : ['sync.issues.push = ["fields"]'])];
  const inOwnTable = [own?.enabled, own?.issues?.direction, own?.issues?.push].some((value) => value !== undefined);
  return { why, needs: `${needs.join(", ").replace(/, ([^,]*)$/, " and $1")}${inOwnTable ? ` for the repo ${repo}` : ""}` };
}

/**
 * Why tmb does not send those fields of an issue of `own` on `remote`, and the ways to have it do so; null when every repo that must allow it
 * (mustAllow) does. The issue's own settings are a limit no other repo lifts, and the remote is read by the deciding repo's, so a field that
 * repo does not send would drift.
 */
export function fieldsNotSent(projectDir: string, settings: Settings, own: string | null, remote: string): { why: string; ways: string } | null {
  const { others, decider } = mustAllow(projectDir, settings, own, remote);
  const inForce = settingsOf(settings, own);
  // While the sync of the issue's own repo is off, that alone is said: it holds the write whoever decides.
  const ownOff = inForce !== settings && inForce.sync?.enabled === false;
  const ownStop = fieldsNotPushed(settings, own, others.length > 0 && !ownOff);
  const otherStops = ownOff ? [] : others.flatMap((repo) => fieldsNotPushed(settings, repo, true) ?? []);
  if (otherStops.length === 0) return ownStop === null ? null : { why: ownStop.why, ways: `set ${ownStop.needs}` };
  const stops = [...(ownStop === null ? [] : [ownStop]), ...otherStops];
  // Repos with the same to change are all held by the workspace's value, as a repo's own names the repo: it is said once, with no repo listed.
  const needs = [...new Set(stops.map((stop) => stop.needs))];
  const whys = needs.map((need) => {
    const [stop, another] = stops.filter((each) => each.needs === need);
    return (another === undefined ? stop! : (fieldsNotPushed(settings, null) ?? stop!)).why.replace(/,$/, "");
  });
  const why = whys.join(", and ");
  const set = `set ${needs.join(", and ")}`;
  // One value of the workspace's that holds the issue's own repo too holds the write whoever decides.
  if (ownStop !== null && needs.length === 1) return { why, ways: set };
  if (decider !== null) return { why: `${why}, as ${decider} decides for the remote,`, ways: set };
  const steps = renameSteps(projectDir, settings, remote);
  const renamed = `if the repository was renamed or moved, point each repo that takes its issues from it at the new name (${steps.join("; ")})`;
  // Once the deciding repo is known, the issue's own settings still count, so they are to change either way.
  const ways =
    steps.length === 0
      ? set
      : ownStop === null
        ? `${renamed}, or ${set}`
        : `set ${ownStop.needs}, and then either, ${renamed}, or set ${needs.filter((need) => need !== ownStop.needs).join(", and ")}`;
  return { why: `no repo whose sync is on takes its issues from ${remote}, so tmb cannot tell which repo decides for it, and ${why},`, ways };
}
