// When a Codex thread last did something: the last write of its rollout. Codex keeps each thread's rollout as
// <Codex home>/sessions/<year>/<month>/<day>/rollout-<start time>-<thread id>.jsonl, a subagent being a
// thread of its own whose id is the agent_id its hooks name.
import path from "node:path";
import type { ActivityTarget } from "../../engine/index.ts";
import { entriesIn, type HostEnv, hostFolder, isFileNameId, lastWrite } from "../common/index.ts";

/** The folders of `dir` by name, newest date first. */
const datedFolders = (dir: string): string[] =>
  entriesIn(dir)
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(dir, entry.name))
    .sort()
    .reverse();

type Rollout = { name: string; file: string };

/** Every rollout under the sessions folder, newest day first. */
function rolloutsIn(sessions: string): Rollout[] {
  const days = datedFolders(sessions).flatMap(datedFolders).flatMap(datedFolders);
  return days.flatMap((day) => entriesIn(day).filter((entry) => entry.name.startsWith("rollout-")).map((entry) => ({ name: entry.name, file: path.join(day, entry.name) })));
}

/** The rollouts read last, and the folder they are in; null between two reads of the record. */
let listed: { sessions: string; rollouts: Rollout[] } | null = null;

/**
 * The rollouts, with the day folders read once for all the lookups of one read of the record: a run
 * list, tmb doctor and a session start each judge their runs and sessions without a pause. The list is
 * dropped when that read ends, so a tool server, which lives for hours, sees the threads started since.
 */
function rolloutsOnce(sessions: string): Rollout[] {
  if (listed?.sessions !== sessions) {
    listed = { sessions, rollouts: rolloutsIn(sessions) };
    queueMicrotask(() => {
      listed = null;
    });
  }
  return listed.rollouts;
}

/** The time of the subagent's thread, or of the session's own thread for no subagent; null when no rollout is found. */
export function lastActivityOf({ hostSessionId, hostAgentId }: ActivityTarget, env: HostEnv = process.env): Date | null {
  const threadId = hostAgentId ?? hostSessionId;
  if (!isFileNameId(threadId)) return null;
  const rollout = rolloutsOnce(path.join(hostFolder(env, "CODEX_HOME", ".codex"), "sessions")).find(({ name }) => name.endsWith(`-${threadId}.jsonl`));
  return rollout === undefined ? null : lastWrite([rollout.file]);
}
