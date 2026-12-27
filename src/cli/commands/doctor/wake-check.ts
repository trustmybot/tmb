// Whether a comment on GitHub can wake a session of this project (trustmybot/tmb#1198), while `wake_from` names a login: what must
// hold for it, as it is now. Wakes nobody and sends nothing.
import { activityProbeOf, sessionWakersOf } from "../../../adapters/index.ts";
import { hearingOf, ownLogins, plannerSessionsNow, type Settings, signsOf, type Store } from "../../../engine/index.ts";
import { LISTENED_COMMENT_LISTS, LISTENER_ROW, listenerRuns } from "../../../syncer/index.ts";
import { connectionsOf } from "../connections.ts";
import { finding } from "./record-check.ts";
import { COMMENT_WAKES_CHECK, type DoctorEnv, type Finding } from "./types.ts";

/** One line on the listener, the last read of the comments, the open sessions tmb can wake, and the listed logins that never wake; none with nobody listed. */
export function wakeCheck(env: DoctorEnv, projectDir: string, store: Store, settings: Settings): Finding[] {
  const listed = settings.wake_from ?? [];
  if (listed.length === 0) return [];
  const rows = store.mirror.syncRows();
  const runs = rows.some((row) => row.list === LISTENER_ROW && listenerRuns(row, env.now()));
  const read = rows.flatMap(({ list, syncedAt }) => ((LISTENED_COMMENT_LISTS as readonly string[]).includes(list) && syncedAt !== null ? [syncedAt] : [])).toSorted().at(-1);
  const { connections } = env;
  const signs = signsOf(projectDir, { activity: activityProbeOf(env.adapters), ...(connections === undefined ? {} : { connections: connectionsOf({ connections }, env.adapters) }) });
  const { open } = plannerSessionsNow(store, null, signs);
  const canWake = open.filter((session) => hearingOf(projectDir, session, sessionWakersOf(env.adapters)) === "woken").length;
  const own = ownLogins(settings);
  const ofProject = listed.filter((login) => own.has(login.toLowerCase()));
  const facts = [
    `the session listener ${runs ? "runs" : "does not run"}`,
    `comments were ${read === undefined ? "never read" : `last read ${read}`}`,
    `${canWake} of ${open.length} open session${open.length === 1 ? "" : "s"} can be woken`,
    ...(ofProject.length === 0 ? [] : [`${ofProject.join(", ")} of the list ${ofProject.length === 1 ? "is" : "are"} the project's own account, whose comments wake nobody`]),
  ];
  return [finding(COMMENT_WAKES_CHECK, { status: "ok", summary: `wake_from names ${listed.join(", ")}: ${facts.join("; ")}` })];
}
