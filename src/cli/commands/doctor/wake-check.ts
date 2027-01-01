// Whether a comment on GitHub can wake a session of this project (trustmybot/tmb#1198), while `wake_from` names a login: what must
// hold for it, as it is now, and what became of the last wakes. Reads the record and files alone: it wakes nobody, sends nothing and runs no btb.
import { realpathSync } from "node:fs";
import { activityProbeOf } from "../../../adapters/index.ts";
import { type CommentWakeShown, countSkippedComments, DAY_MS, heldAddress, isOpenMainPlanner, ownLogins, plannerSessionsNow, recentCommentWakes, type SessionFacts, type Settings, signsOf, type Store, type WakeObstacle, wakeObstacles } from "../../../engine/index.ts";
import { LISTENED_COMMENT_LISTS, LISTENER_ROW, listenerRuns } from "../../../syncer/index.ts";
import { askingCommand, earlierApproval, type ServiceCredential, serviceCredential } from "../../program/index.ts";
import { connectionsOf } from "../connections.ts";
import { finding } from "./record-check.ts";
import { COMMENT_WAKES_CHECK, type DoctorEnv, type Finding } from "./types.ts";

const WAKES_MAX = 5;
const WAKES_WITHIN_DAYS = 7;

const OBSTACLES: Readonly<Record<WakeObstacle, string>> = {
  not_planner: "it is not an open main planner session here",
  no_binding: "tmb knows no BoToB name of it",
  other_folder: "its BoToB name was verified for another folder",
  shared_name: "another open session has the same BoToB name",
};

const TOLD = {
  session: "that session was told of the comment at a turn since",
  other: "another session was told of the comment at a turn since",
  nobody: "no session was told of the comment at a turn since",
} satisfies Record<CommentWakeShown["told"], string>;

const wakeLine = ({ on, to, at, result, state, means, told }: CommentWakeShown): string =>
  `${on}, to ${to} at ${at}: ${result === "accepted" ? "accepted by the app" : result} (${state}): ${means}; ${TOLD[told]}`;

/** The last wakes, and how many comments of the same time were sent to nobody. */
function historyLines(store: Store, projectDir: string, open: readonly SessionFacts[], now: Date): string[] {
  const since = new Date(now.getTime() - WAKES_WITHIN_DAYS * DAY_MS);
  const wakes = recentCommentWakes(store, projectDir, open, since, WAKES_MAX, now).map(wakeLine);
  const skipped = countSkippedComments(store, since);
  return [
    ...(wakes.length === 0 ? [] : [`the last comment wakes of the last ${WAKES_WITHIN_DAYS} days, at most ${WAKES_MAX}:`, ...wakes]),
    ...(skipped === 0 ? [] : [`skipped: ${skipped} comment${skipped === 1 ? "" : "s"} of the last ${WAKES_WITHIN_DAYS} days that wake_from allows ${skipped === 1 ? "was" : "were"} sent to no session. What this check says of waking is as it is now; the record keeps no reason from then`]),
  ];
}

/** Why no wake can go out, and what the user can do about it. */
type Lack = { why: string; fix: string };

/** Only an installed tmb-dev's listener is given a BoToB provider (`managedBotobProvider`); this says nothing of another tmb that serves the project. */
const providerLack = ({ installed, program }: DoctorEnv): Lack | null =>
  installed !== null && program.channel === "dev" ? null : {
    why: "this tmb can wake no session, as only an installed tmb-dev can use BoToB, and an installed tmb-dev that serves this project may wake them",
    fix: "if a tmb-dev is installed, run `tmb-dev doctor` in the project's folder to see whether it can wake a session; with this tmb nothing can be done",
  };

/** What keeps the service credential from being used. Setup (`setupBotobForTerminal`) asks for a new one only when no file is at its path, in a private folder. */
function credentialLack({ program, stateDir, codeGraph }: DoctorEnv, scope: string, credential: ServiceCredential): Lack | null {
  const command = askingCommand(program.name, true);
  const update = `run \`${command}\` in a terminal in the project's folder`;
  const authorize = () => `${update}, which asks you to let tmb wake its sessions. If that is not confirmed, ${earlierApproval("service", { env: codeGraph?.env ?? process.env, stateDir }, scope, command)}`;
  const noWake = "so this tmb can send no wake";
  switch (credential.state) {
    case "usable":
      return null;
    case "missing":
      return { why: `no BoToB service credential is on disk, ${noWake}`, fix: authorize() };
    case "unsafe_file":
      return {
        why: `a BoToB service credential file is on disk, but it is not a private file of yours with a credential in it, ${noWake}`,
        fix: `move \`${credential.at}\` out of its folder, as setup asks for no new credential while it is there. Then ${authorize()}`,
      };
    case "unsafe_folder":
      return {
        why: `the folder of tmb's BoToB service credentials is not a private folder of yours, ${noWake}`,
        fix: `make \`${credential.at}\` a real folder of yours that only you can open (mode 0700), then run \`${program.name} doctor\` again`,
      };
    case "unchecked":
      return { why: `tmb could not check its BoToB service credential, ${noWake}`, fix: `${update}, which checks BoToB's folders and says where it stops` };
  }
}

/** Only a host whose adapter reads its hook's evidence for BoToB has main chats that tmb wakes. */
function nameLack({ adapters }: DoctorEnv, planners: readonly SessionFacts[], obstacles: Iterable<WakeObstacle>): Lack {
  const namesOf = (isWoken: boolean): string => adapters.filter(({ botobHookEvidence }) => (botobHookEvidence !== undefined) === isWoken).map(({ name }) => name).join(" or ");
  const shared = [...obstacles].includes("shared_name") ? "; of open sessions that share a BoToB name, close all but one" : "";
  return {
    why: planners.length === 1 ? "the one open planner session has no usable BoToB name" : `none of the ${planners.length} open planner sessions has a usable BoToB name`,
    fix: `open a ${namesOf(true)} main chat in the project's folder, as tmb wakes those alone${shared}. A ${namesOf(false)} chat cannot be woken, also when it is registered in BoToB: with those alone, nothing can be done yet`,
  };
}

/** What can wake a session now, the sessions it cannot wake with why, and the last wakes; none with nobody listed. A wake that failed is no failure of the check. */
export function wakeCheck(env: DoctorEnv, projectDir: string, store: Store, settings: Settings): Finding[] {
  const listed = settings.wake_from ?? [];
  if (listed.length === 0) return [];
  const names = `wake_from names ${listed.join(", ")}`;
  if (env.platform !== "darwin") return [finding(COMMENT_WAKES_CHECK, { status: "ok", summary: `${names}; comments wake sessions through BoToB, which tmb runs on macOS alone, so none wakes a session on this system` })];
  const { connections } = env;
  const signs = signsOf(projectDir, { activity: activityProbeOf(env.adapters), ...(connections === undefined ? {} : { connections: connectionsOf({ connections }, env.adapters) }) });
  const { open } = plannerSessionsNow(store, null, signs);
  const history = historyLines(store, projectDir, open, env.now());
  const details = (lines: readonly string[]) => (lines.length === 0 ? {} : { details: [...lines] });
  const rows = store.mirror.syncRows();
  const runs = rows.some((row) => row.list === LISTENER_ROW && listenerRuns(row, env.now()));
  const read = rows.flatMap(({ list, syncedAt }) => ((LISTENED_COMMENT_LISTS as readonly string[]).includes(list) && syncedAt !== null ? [syncedAt] : [])).toSorted().at(-1);
  const obstacles = wakeObstacles(store, projectDir, open);
  const unwokenHosts = new Set(env.adapters.filter(({ botobEnrollment }) => botobEnrollment !== undefined).map(({ id }) => id));
  const unwoken = open.filter(({ id, host }) => unwokenHosts.has(host) && obstacles?.has(id) === false);
  const canWake = obstacles === null ? 0 : open.length - obstacles.size - unwoken.length;
  const planners = open.filter((session) => isOpenMainPlanner(store, session));
  // A file on disk does not show that BoToB still honours it.
  const scope = realpathSync(projectDir);
  const credential = serviceCredential({ stateDir: env.stateDir, env: env.codeGraph?.env ?? process.env }, scope);
  const ofProvider = providerLack(env);
  const ofInstall = ofProvider ?? credentialLack(env, scope, credential);
  const ofNames = planners.length > 0 && canWake === 0 ? nameLack(env, planners, obstacles?.values() ?? []) : null;
  const lacks = [ofInstall, ofNames].filter((lack) => lack !== null);
  // With no planner open there is nobody to wake, whatever else is missing.
  const needsLook = planners.length > 0 && lacks.length > 0;
  const own = ownLogins(settings);
  const ofProject = listed.filter((login) => own.has(login.toLowerCase()));
  const facts = [
    `the session listener ${runs ? "runs" : "does not run"}`,
    `comments were ${read === undefined ? "never read" : `last read ${read}`}`,
    ...(needsLook || ofInstall === null ? [] : [ofInstall.why]),
    ...(credential.state === "usable" ? ["the BoToB service credential is on disk"] : []),
    ...(ofNames === null ? [`${canWake} of ${open.length} open session${open.length === 1 ? "" : "s"} ${canWake === 1 ? "has" : "have"} a usable BoToB name`] : []),
    ...(ofProject.length === 0 ? [] : [`${ofProject.join(", ")} of the list ${ofProject.length === 1 ? "is" : "are"} the project's own account, whose comments wake nobody`]),
  ];
  const unreachable = [...(obstacles ?? [])].map(([id, why]) => `${heldAddress(store, id)} cannot be woken: ${OBSTACLES[why]}`).concat(unwoken.map(({ id }) => `${heldAddress(store, id)} cannot be woken: tmb wakes no chat of its host through BoToB`));
  const shown = details([...unreachable, ...history]);
  if (!needsLook) return [finding(COMMENT_WAKES_CHECK, { status: "ok", summary: `${names}: ${facts.join("; ")}`, ...shown })];
  return [finding(COMMENT_WAKES_CHECK, {
    status: "warn",
    summary: `${names}, but ${ofProvider === null ? "no comment can wake a session: " : ""}${[...lacks.map(({ why }) => why), ...facts].join("; ")}`,
    ...shown,
    fix: { say: lacks.map(({ fix }) => fix).join(". Then ") },
  })];
}
