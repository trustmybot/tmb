// Where Claude Code keeps the transcripts that may hold the split of usage stored as totals only: a run's
// in its session's <session id>/subagents/agent-<agent id>.jsonl, a session's own in <session id>.jsonl.
import path from "node:path";
import type { EndedUsage, ModelUsage } from "../../engine/index.ts";
import { entriesIn, type HostEnv, sessionKey, splitsIn, type Transcript } from "../common/index.ts";
import { projectsFolder } from "./activity.ts";
import { requestsOfTranscriptFile } from "./usage.ts";

/** The transcripts the waiting usage may be in: only those of the sessions it names, unless some run names none. */
function transcriptsFor(waiting: readonly EndedUsage[], projects: string): Transcript[] {
  const runs = waiting.filter((usage) => usage.of === "run");
  const everyRun = runs.some((usage) => usage.hostSessionId === null);
  const keysOf = (usages: readonly EndedUsage[]) => new Set(usages.flatMap(({ hostSessionId }) => (hostSessionId === null ? [] : [sessionKey(hostSessionId)])));
  const runSessions = keysOf(runs);
  const sessions = keysOf(waiting.filter((usage) => usage.of === "session"));
  return entriesIn(projects).flatMap(({ name: project }) =>
    entriesIn(path.join(projects, project)).flatMap(({ name }): Transcript[] => {
      const entry = path.join(projects, project, name);
      if (name.endsWith(".jsonl")) {
        const session = sessionKey(path.parse(name).name);
        return sessions.has(session) ? [{ of: "session", session, read: () => requestsOfTranscriptFile(entry) }] : [];
      }
      const session = sessionKey(name);
      if (!everyRun && !runSessions.has(session)) return [];
      const subagents = path.join(entry, "subagents");
      return entriesIn(subagents)
        .filter((file) => file.name.startsWith("agent-") && file.name.endsWith(".jsonl"))
        .map((file) => ({ of: "run", session, read: () => requestsOfTranscriptFile(path.join(subagents, file.name)) }));
    }),
  );
}

/** The split usage of each waiting run and session that exactly one split in Claude Code's transcripts fits, by id. */
export function splitsOf(waiting: readonly EndedUsage[], split: readonly EndedUsage[], env: HostEnv = process.env): Map<string, ModelUsage[]> {
  return splitsIn(transcriptsFor(waiting, projectsFolder(env)), waiting, split);
}
