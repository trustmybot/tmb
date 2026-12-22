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

/** The thread's rollout, looked for from the newest day back; null when Codex keeps none here. */
function rolloutOf(sessions: string, threadId: string): string | null {
  for (const year of datedFolders(sessions)) {
    for (const month of datedFolders(year)) {
      for (const day of datedFolders(month)) {
        const found = entriesIn(day).find((entry) => entry.name.startsWith("rollout-") && entry.name.endsWith(`-${threadId}.jsonl`));
        if (found !== undefined) return path.join(day, found.name);
      }
    }
  }
  return null;
}

/** The time of the subagent's thread, or of the session's own thread for no subagent; null when no rollout is found. */
export function lastActivityOf({ hostSessionId, hostAgentId }: ActivityTarget, env: HostEnv = process.env): Date | null {
  const threadId = hostAgentId ?? hostSessionId;
  if (!isFileNameId(threadId)) return null;
  const rollout = rolloutOf(path.join(hostFolder(env, "CODEX_HOME", ".codex"), "sessions"), threadId);
  return rollout === null ? null : lastWrite([rollout]);
}
