// When a Claude Code subagent, or a whole session, last did something: the last write of its transcript.
// Claude Code keeps a session's transcript as <config folder>/projects/<project>/<session id>.jsonl and
// each of its subagents' as <session id>/subagents/agent-<agent id>.jsonl beside it.
import { existsSync } from "node:fs";
import path from "node:path";
import type { ActivityTarget } from "../../engine/index.ts";
import { entriesIn, type HostEnv, hostFolder, isFileNameId, lastWrite, oncePerRead, sessionKey } from "../common/index.ts";

/** The folder of the projects' folders. */
export const projectsFolder = (env: HostEnv): string => path.join(hostFolder(env, "CLAUDE_CONFIG_DIR", ".claude"), "projects");

/** The project folders that hold a transcript or a folder of each session. */
function projectsBySession(projects: string): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const { name } of entriesIn(projects)) {
    const project = path.join(projects, name);
    for (const entry of entriesIn(project)) {
      const key = sessionKey(path.parse(entry.name).name);
      found.set(key, (found.get(key) ?? new Set()).add(project));
    }
  }
  return found;
}

/** The transcript Claude Code goes on from when it resumes the session; undefined once it is gone, as Claude Code deletes old ones itself. */
export function transcriptOf(hostSessionId: string, env: HostEnv = process.env): string | undefined {
  if (!isFileNameId(hostSessionId)) return undefined;
  const projects = projectsFolder(env);
  return [...(projectsBySession(projects).get(sessionKey(hostSessionId)) ?? [])].map((project) => path.join(project, `${hostSessionId}.jsonl`)).find((file) => existsSync(file));
}

const projectsBySessionOnce = oncePerRead(projectsBySession);

/**
 * The time, or null when no transcript is found. How Claude Code names a project's folder is its own,
 * and a session's id is unique, so the session is looked up in every project's folder.
 */
export function lastActivityOf({ hostSessionId, hostAgentId }: ActivityTarget, env: HostEnv = process.env): Date | null {
  if (!isFileNameId(hostSessionId) || (hostAgentId !== null && !isFileNameId(hostAgentId))) return null;
  const holding = projectsBySessionOnce(projectsFolder(env)).get(sessionKey(hostSessionId)) ?? [];
  return lastWrite(
    [...holding].flatMap((project) => {
      const session = path.join(project, hostSessionId);
      const subagents = path.join(session, "subagents");
      if (hostAgentId !== null) return [path.join(subagents, `agent-${hostAgentId}.jsonl`)];
      // The main transcript is still while a subagent works, so a session is as active as its subagents.
      return [`${session}.jsonl`, ...entriesIn(subagents).filter((entry) => entry.name.endsWith(".jsonl")).map((entry) => path.join(subagents, entry.name))];
    }),
  );
}
