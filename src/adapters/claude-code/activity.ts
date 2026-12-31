// When a Claude Code subagent, or a whole session, last did something: the last write of its transcript.
// Claude Code keeps a session's transcript as <config folder>/projects/<project>/<session id>.jsonl and
// each of its subagents' as <session id>/subagents/agent-<agent id>.jsonl beside it, with what it says of
// the subagent in agent-<agent id>.meta.json.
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

/** The session's folder, which holds its subagents, in each project's folder that holds something of the session. */
const sessionFolders = (hostSessionId: string, bySession: Map<string, Set<string>>): string[] =>
  [...(bySession.get(sessionKey(hostSessionId)) ?? [])].map((project) => path.join(project, hostSessionId));

const transcriptBeside = (sessionFolder: string): string => `${sessionFolder}.jsonl`;
const subagentsFolder = (sessionFolder: string): string => path.join(sessionFolder, "subagents");
const subagentFile = (hostAgentId: string, extension: ".jsonl" | ".meta.json"): string => `agent-${hostAgentId}${extension}`;

/** The files of one subagent: its own transcript, what Claude Code says of it, and the transcript of the main session it ran in. */
export type SubagentFiles = { hostAgentId: string; transcript: string; meta: string; mainTranscript: string };

/** The files of every subagent that ran under one of the sessions, as far as Claude Code still keeps its transcript. */
export function subagentFilesOf(hostSessionIds: readonly string[], env: HostEnv = process.env): SubagentFiles[] {
  const bySession = projectsBySession(projectsFolder(env));
  return hostSessionIds.filter(isFileNameId).flatMap((id) => sessionFolders(id, bySession)).flatMap((session) => {
    const folder = subagentsFolder(session);
    return entriesIn(folder).flatMap(({ name }) => {
      const hostAgentId = name.replace(/^agent-/, "").replace(/\.jsonl$/, "");
      if (name !== subagentFile(hostAgentId, ".jsonl")) return [];
      return [{ hostAgentId, transcript: path.join(folder, name), meta: path.join(folder, subagentFile(hostAgentId, ".meta.json")), mainTranscript: transcriptBeside(session) }];
    });
  });
}

/** The transcript Claude Code goes on from when it resumes the session; undefined once it is gone, as Claude Code deletes old ones itself. */
export function transcriptOf(hostSessionId: string, env: HostEnv = process.env): string | undefined {
  if (!isFileNameId(hostSessionId)) return undefined;
  return sessionFolders(hostSessionId, projectsBySession(projectsFolder(env))).map(transcriptBeside).find((file) => existsSync(file));
}

const projectsBySessionOnce = oncePerRead(projectsBySession);

/**
 * The time, or null when no transcript is found. How Claude Code names a project's folder is its own,
 * and a session's id is unique, so the session is looked up in every project's folder.
 */
export function lastActivityOf({ hostSessionId, hostAgentId }: ActivityTarget, env: HostEnv = process.env): Date | null {
  if (!isFileNameId(hostSessionId) || (hostAgentId !== null && !isFileNameId(hostAgentId))) return null;
  return lastWrite(
    sessionFolders(hostSessionId, projectsBySessionOnce(projectsFolder(env))).flatMap((session) => {
      const subagents = subagentsFolder(session);
      if (hostAgentId !== null) return [path.join(subagents, subagentFile(hostAgentId, ".jsonl"))];
      // The main transcript is still while a subagent works, so a session is as active as its subagents.
      return [transcriptBeside(session), ...entriesIn(subagents).filter((entry) => entry.name.endsWith(".jsonl")).map((entry) => path.join(subagents, entry.name))];
    }),
  );
}
