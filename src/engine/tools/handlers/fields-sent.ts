// Which settings let tmb send what `sync.issues.push` names: a change to a mirrored issue's type, labels, assignees and priority, and what is
// written locally, posted. Each is asked for when it is made, and by the syncer again before it sends one that waited, so both keep to one rule.
import { type IssueSyncPush, listsSource, mustAllow, renameSteps, type Settings, settingsOf, syncOf } from "../../workspace/index.ts";

/** The fields of a mirrored issue tmb writes to its remote only under `sync.issues.direction = "bidirectional"` with `sync.issues.push` holding `fields` (trustmybot/tmb#948). */
export const BIDIRECTIONAL_FIELDS = ["type", "labels", "assignees", "priority"] as const;

/** What of the local record `sync.issues.push` lets tmb post on the remote. */
export type PostKind = Exclude<IssueSyncPush, "fields">;

/** The user's own text, put back over somebody else's edit: the direction alone lets tmb send it. */
const KEPT_TEXTS = "kept texts";
type Sending = IssueSyncPush | typeof KEPT_TEXTS;

/** What `sync` says of the issues once it is on, also while it is off. */
const issuesOnceOn = ({ sync }: Settings) => syncOf({ sync: sync === null ? null : { ...sync, enabled: true } }).issues;

/** Why the setting in force for `repo` does not name this kind of post, in plain words; null while it does. Sync that is only switched off, or issues off, take nothing out of it. */
export function kindLeft(settings: Settings, repo: string | null, kind: PostKind): string | null {
  const { direction, push } = issuesOnceOn(settingsOf(settings, repo));
  const where = repo === null ? "" : ` for the repo ${repo}`;
  if (direction !== "bidirectional") return `sync.issues.direction is "${direction}"${where}, so what waited is not posted`;
  return push.includes(kind) ? null : `sync.issues.push no longer names "${kind}"${where}, so what waited is not posted`;
}

/**
 * Why tmb does not send `kind` of an issue of `repo`, as the start of a sentence, and the values that would have it do so; null when it
 * sends them. Each value is named where it is in force, the repo's own table or the workspace's. Where the repo sets one of them itself,
 * what to change is named in its own table, so no other repo changes with it. `named` names the repo beside a workspace's value too, for a
 * refusal that speaks of two repos.
 */
function notPushed(settings: Settings, repo: string | null, kind: Sending, named = false): { why: string; needs: string } | null {
  // tmb does no work in an exempt repo, though the workspace's settings are the ones in force there.
  const isPost = kind !== "fields" && kind !== KEPT_TEXTS;
  if (isPost && repo !== null && settings.repos?.[repo]?.exempt === true) return { why: `while the repo ${repo} is exempt`, needs: `exempt = false and a base_branch for the repo ${repo}` };
  const inForce = settingsOf(settings, repo);
  // The repo's own values, when they have effect.
  const own = inForce === settings || repo === null ? undefined : settings.repos?.[repo]?.sync;
  const off = inForce.sync?.enabled === false;
  // While sync is off, what the setting says once it is on, so the refusal names all there is to change.
  const { direction, push, enabled } = issuesOnceOn(inForce);
  // A post is only sent once the remote's issues were read, so it can be told from one that is there already.
  const unread = isPost && !enabled;
  const pull = direction !== "bidirectional";
  const isNamedIn = (list: readonly IssueSyncPush[]): boolean => kind === KEPT_TEXTS || list.includes(kind);
  if (!off && !unread && !pull && isNamedIn(push)) return null;
  const inRepo = (before: string, value: string, isOwn: boolean): string => {
    if (isOwn) return `${before} the repo ${repo}'s ${value}`;
    if (!named) return `${before} ${value}`;
    if (inForce !== settings) return `${before} ${value} in the repo ${repo}`;
    const where = repo === null ? "the project folder" : `the repo ${repo} as it is ${settings.repos?.[repo] === undefined ? "not in repos" : "exempt"}`;
    return `${before} the workspace's ${value}, in force for ${where},`;
  };
  const why = off
    ? inRepo("while", "sync.enabled is false", own?.enabled !== undefined)
    : unread
      ? inRepo("while", "sync.issues.enabled is false", own?.issues?.enabled !== undefined || own?.preset !== undefined)
      : pull
        ? inRepo("under", 'sync.issues.direction = "pull"', own?.issues?.direction !== undefined)
        : inRepo("while", `sync.issues.push does not hold "${kind}"`, own?.issues?.push !== undefined);
  // Under pull the push in force is empty; once the direction is set, the workspace's counts again for a repo with none of its own.
  const pushes = own?.issues?.push ?? issuesOnceOn(settings).push;
  const pushed = [...pushes, kind].map((each) => JSON.stringify(each)).join(", ");
  const needs = [...(off ? ["sync.enabled = true"] : []), ...(unread ? ["sync.issues.enabled = true"] : []), ...(pull ? ['sync.issues.direction = "bidirectional"'] : []), ...(isNamedIn(pushes) ? [] : [`sync.issues.push = [${pushed}]`])];
  const inOwnTable = [own?.enabled, own?.issues?.direction, own?.issues?.push, ...(unread ? [own?.preset, own?.issues?.enabled] : [])].some((value) => value !== undefined);
  return { why, needs: `${[needs.slice(0, -1).join(", "), ...needs.slice(-1)].filter((part) => part !== "").join(" and ")}${inOwnTable ? ` for the repo ${repo}` : ""}` };
}

/** Why tmb does not send a change to the BIDIRECTIONAL_FIELDS of an issue of `own` on `remote`, as `notSent` answers. */
export const fieldsNotSent = (projectDir: string, settings: Settings, own: string | null, remote: string): NotSent | null => notSent(projectDir, settings, own, remote, "fields");

/** Why tmb does not post this kind of what an issue of `own` holds on `remote`, as `notSent` answers. */
export const postsNotSent = (projectDir: string, settings: Settings, own: string | null, remote: string, kind: PostKind): NotSent | null => notSent(projectDir, settings, own, remote, kind);

/** Why tmb does not put a text the user kept back on `remote` for an issue or a pull request of `own`, as `notSent` answers. */
export const textsNotSent = (projectDir: string, settings: Settings, own: string | null, remote: string): NotSent | null => notSent(projectDir, settings, own, remote, KEPT_TEXTS);

/** The remote this kind of an issue of `own` is posted on: the one it is mirrored on, else the one its repo's issues come from. Null when there is none or the settings do not send it there. */
export function postRemote(projectDir: string, settings: Settings, own: string | null, mirroredOn: string | null, kind: PostKind): string | null {
  // Asked first, so a project that posts nothing asks git nothing.
  if (notPushed(settings, own, kind) !== null) return null;
  const remote = mirroredOn ?? listsSource(projectDir, settings, own).remote;
  return remote !== null && postsNotSent(projectDir, settings, own, remote, kind) === null ? remote : null;
}

type NotSent = { why: string; ways: string };

/**
 * Why tmb does not send `kind` of an issue of `own` on `remote`, and the ways to have it do so; null when every repo that must allow it
 * (mustAllow) does. The issue's own settings are a limit no other repo lifts, and the remote is read by the deciding repo's, so what that
 * repo does not send would drift.
 */
function notSent(projectDir: string, settings: Settings, own: string | null, remote: string, kind: Sending): NotSent | null {
  const { others, decider } = mustAllow(projectDir, settings, own, remote);
  const inForce = settingsOf(settings, own);
  // While the sync of the issue's own repo is off, that alone is said: it holds the write whoever decides.
  const ownOff = inForce !== settings && inForce.sync?.enabled === false;
  const ownStop = notPushed(settings, own, kind, others.length > 0 && !ownOff);
  const otherStops = ownOff ? [] : others.flatMap((repo) => notPushed(settings, repo, kind, true) ?? []);
  if (otherStops.length === 0) return ownStop === null ? null : { why: ownStop.why, ways: `set ${ownStop.needs}` };
  const stops = [...(ownStop === null ? [] : [ownStop]), ...otherStops];
  // Repos with the same to change are all held by the workspace's value, as a repo's own names the repo: it is said once, with no repo listed.
  const needs = [...new Set(stops.map((stop) => stop.needs))];
  const whys = needs.map((need) => {
    const [stop, another] = stops.filter((each) => each.needs === need);
    return (another === undefined ? stop! : (notPushed(settings, null, kind) ?? stop!)).why.replace(/,$/, "");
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
