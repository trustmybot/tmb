// Whether a comment on GitHub can wake a session of this project (trustmybot/tmb#1198), while `wake_from` names a login: what must
// hold for it, as it is now, and what became of the last wakes. Reads the record and files alone: it wakes nobody, sends nothing and runs no btb.
import { realpathSync } from "node:fs";
import path from "node:path";
import { activityProbeOf } from "../../../adapters/index.ts";
import { botobOn, botobWakesPlanners, type CommentWakeShown, configFilePath, countSkippedComments, DAY_MS, heldAddress, isOpenMainPlanner, ownLogins, plannerSessionsNow, recentCommentWakes, type Session, type Settings, signsOf, type Store, type WakeObstacle, wakeObstacles } from "../../../engine/index.ts";
import { LISTENED_COMMENT_LISTS, LISTENER_ROW, listenerRuns } from "../../../syncer/index.ts";
import { credentialOnDisk } from "../../program/index.ts";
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
function historyLines(store: Store, now: Date): string[] {
  const since = new Date(now.getTime() - WAKES_WITHIN_DAYS * DAY_MS);
  const wakes = recentCommentWakes(store, since, WAKES_MAX, now).map(wakeLine);
  const skipped = countSkippedComments(store, since);
  return [
    ...(wakes.length === 0 ? [] : [`the last comment wakes of the last ${WAKES_WITHIN_DAYS} days, at most ${WAKES_MAX}:`, ...wakes]),
    ...(skipped === 0 ? [] : [`skipped: ${skipped} comment${skipped === 1 ? "" : "s"} of the last ${WAKES_WITHIN_DAYS} days that wake_from allows ${skipped === 1 ? "was" : "were"} sent to no session. What this check says of waking is as it is now; the record keeps no reason from then`]),
  ];
}

/** Whether the service credential is on disk, which does not show that BoToB still honours it. */
const hasCredential = (env: DoctorEnv, projectDir: string): boolean =>
  credentialOnDisk({ stateDir: env.stateDir, env: env.codeGraph?.env ?? process.env }, realpathSync(projectDir)) !== undefined;

/** Why no wake can go out, and what the user can do about it. */
type Lack = { why: string; fix: string };

/** What this install lacks to send any wake, whoever is open. Only an installed tmb-dev's listener is given a BoToB provider (`managedBotobProvider`). */
function installLack({ installed, program }: DoctorEnv, hasCredentialOnDisk: boolean): Lack | null {
  if (installed === null || program.channel !== "dev") {
    return { why: "this tmb has no way to use BoToB, which only an installed tmb-dev has", fix: "nothing can be done with this tmb yet; empty wake_from if you need no wakes from it" };
  }
  if (hasCredentialOnDisk) return null;
  return { why: "no usable BoToB service credential is on disk, so tmb can send no wake", fix: `run \`${program.name} update\` in a terminal in the project's folder, which asks you to let tmb wake its sessions` };
}

/** Only a host whose adapter reads its hook's evidence for BoToB has its main chats registered. */
function nameLack({ adapters }: DoctorEnv, planners: readonly Session[], obstacles: Iterable<WakeObstacle>): Lack {
  const namesOf = (isRegistered: boolean): string => adapters.filter(({ botobHookEvidence }) => (botobHookEvidence !== undefined) === isRegistered).map(({ name }) => name).join(" or ");
  const shared = [...obstacles].includes("shared_name") ? "; of open sessions that share a BoToB name, close all but one" : "";
  return {
    why: planners.length === 1 ? "the one open planner session has no usable BoToB name" : `none of the ${planners.length} open planner sessions has a usable BoToB name`,
    fix: `open a ${namesOf(true)} main chat in the project's folder, as tmb registers those alone${shared}. A ${namesOf(false)} chat cannot be woken, also when it joined BoToB itself: with those alone, nothing can be done yet`,
  };
}

/** What can wake a session now, the sessions it cannot wake with why, and the last wakes; none with nobody listed. A wake that failed is no failure of the check. */
export function wakeCheck(env: DoctorEnv, projectDir: string, store: Store, settings: Settings): Finding[] {
  const listed = settings.wake_from ?? [];
  if (listed.length === 0) return [];
  const names = `wake_from names ${listed.join(", ")}`;
  if (env.platform !== "darwin") return [finding(COMMENT_WAKES_CHECK, { status: "ok", summary: `${names}; comments wake sessions through BoToB, which tmb runs on macOS alone, so none wakes a session on this system` })];
  const history = historyLines(store, env.now());
  const details = (lines: readonly string[]) => (lines.length === 0 ? {} : { details: [...lines] });
  if (!botobWakesPlanners(settings)) {
    const keys = [...(botobOn(settings) ? [] : ["enabled = true"]), "deliver_requests = true"].join(" and ");
    return [finding(COMMENT_WAKES_CHECK, {
      status: "warn",
      summary: `${names}, but no comment can wake a session: ${botobOn(settings) ? "deliver_requests is off" : "BoToB is off"} under [botob]`,
      ...details(history),
      fix: { say: `set ${keys} under [botob] in ${path.relative(projectDir, configFilePath(store.folder))} yourself, or empty wake_from` },
    })];
  }
  const rows = store.mirror.syncRows();
  const runs = rows.some((row) => row.list === LISTENER_ROW && listenerRuns(row, env.now()));
  const read = rows.flatMap(({ list, syncedAt }) => ((LISTENED_COMMENT_LISTS as readonly string[]).includes(list) && syncedAt !== null ? [syncedAt] : [])).toSorted().at(-1);
  const { connections } = env;
  const signs = signsOf(projectDir, { activity: activityProbeOf(env.adapters), ...(connections === undefined ? {} : { connections: connectionsOf({ connections }, env.adapters) }) });
  const { open } = plannerSessionsNow(store, null, signs);
  const obstacles = wakeObstacles(store, projectDir, open);
  const canWake = obstacles === null ? 0 : open.length - obstacles.size;
  const planners = open.filter((session) => isOpenMainPlanner(store, session));
  const isCredentialed = hasCredential(env, projectDir);
  const ofInstall = installLack(env, isCredentialed);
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
    ...(isCredentialed ? ["the BoToB service credential is on disk"] : []),
    ...(ofNames === null ? [`${canWake} of ${open.length} open session${open.length === 1 ? "" : "s"} ${canWake === 1 ? "has" : "have"} a usable BoToB name`] : []),
    ...(ofProject.length === 0 ? [] : [`${ofProject.join(", ")} of the list ${ofProject.length === 1 ? "is" : "are"} the project's own account, whose comments wake nobody`]),
  ];
  const unreachable = [...(obstacles ?? [])].map(([id, why]) => `${heldAddress(store, id)} cannot be woken: ${OBSTACLES[why]}`);
  const shown = details([...unreachable, ...history]);
  if (!needsLook) return [finding(COMMENT_WAKES_CHECK, { status: "ok", summary: `${names}: ${facts.join("; ")}`, ...shown })];
  return [finding(COMMENT_WAKES_CHECK, {
    status: "warn",
    summary: `${names}, but no comment can wake a session: ${[...lacks.map(({ why }) => why), ...facts].join("; ")}`,
    ...shown,
    fix: { say: lacks.map(({ fix }) => fix).join(". Then ") },
  })];
}
