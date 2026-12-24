// When a Codex thread last did something: the last write of its rollout. Codex keeps each thread's rollout as
// <Codex home>/sessions/<year>/<month>/<day>/rollout-<start time>-<thread id>.jsonl, a subagent being a
// thread of its own whose id is the agent_id its hooks name.
import path from "node:path";
import type { ActivityTarget } from "../../engine/index.ts";
import { entriesIn, type HostEnv, hostFolder, isFileNameId, lastWrite, oncePerRead } from "../common/index.ts";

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

const rolloutsOnce = oncePerRead(rolloutsIn);

/** The rollout of the thread `threadId`; null when none is found. */
export function rolloutOf(threadId: string, env: HostEnv = process.env): string | null {
  if (!isFileNameId(threadId)) return null;
  return rolloutsOnce(path.join(hostFolder(env, "CODEX_HOME", ".codex"), "sessions")).find(({ name }) => name.endsWith(`-${threadId}.jsonl`))?.file ?? null;
}

/** The time of the subagent's thread, or of the session's own thread for no subagent; null when no rollout is found. */
export function lastActivityOf({ hostSessionId, hostAgentId }: ActivityTarget, env: HostEnv = process.env): Date | null {
  const rollout = rolloutOf(hostAgentId ?? hostSessionId, env);
  return rollout === null ? null : lastWrite([rollout]);
}
