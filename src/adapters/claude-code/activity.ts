// When a Claude Code subagent, or a whole session, last did something: the last write of its transcript.
// Claude Code keeps a session's transcript as <config folder>/projects/<project>/<session id>.jsonl and
// each of its subagents' as <session id>/subagents/agent-<agent id>.jsonl beside it, with what it says of
// the subagent in agent-<agent id>.meta.json.
import { existsSync, statSync } from "node:fs";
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

/** The folder of the subagents that ran in the session of the transcript at `file`, and the subagent whose transcript it is, null for the main session's own; null when `file` has no transcript's name. */
export function besideTranscript(file: string): { folder: string; hostAgentId: string | null } | null {
  const { dir, name, ext } = path.parse(file);
  if (ext !== ".jsonl") return null;
  const hostAgentId = /^agent-(.+)$/.exec(name)?.[1];
  return hostAgentId === undefined ? { folder: subagentsFolder(path.join(dir, name)), hostAgentId: null } : { folder: dir, hostAgentId };
}

/** The transcript of the subagent `hostAgentId` that runs in the main session whose transcript is at `mainTranscript`; null when either has no such name. */
export function subagentTranscriptBeside(mainTranscript: string, hostAgentId: string): string | null {
  const place = besideTranscript(mainTranscript);
  return place === null || !isFileNameId(hostAgentId) ? null : path.join(place.folder, subagentFile(hostAgentId, ".jsonl"));
}

/** The files of one subagent: its own transcript, what Claude Code says of it, and the transcript of the main session it ran in. */
export type SubagentFiles = { hostAgentId: string; transcript: string; meta: string; mainTranscript: string };

const sizeOf = (file: string): number => statSync(file, { throwIfNoEntry: false })?.size ?? 0;

/**
 * The files of every subagent that ran under one of the sessions, given in their conversation's order, as far as Claude Code still
 * keeps its transcript. An edited or forked chat copies its subagents' files to the new session, and a copy's meta file can say
 * `finished` of a subagent that was killed. So each subagent is listed once, with the files whose transcript goes furthest: the
 * largest, and of equal ones the earliest session's, which is the original.
 */
export function subagentFilesOf(hostSessionIds: readonly string[], env: HostEnv = process.env): SubagentFiles[] {
  const bySession = projectsBySession(projectsFolder(env));
  const furthest = new Map<string, { files: SubagentFiles; size: number }>();
  for (const session of hostSessionIds.filter(isFileNameId).flatMap((id) => sessionFolders(id, bySession))) {
    const folder = subagentsFolder(session);
    for (const { name } of entriesIn(folder)) {
      const hostAgentId = name.replace(/^agent-/, "").replace(/\.jsonl$/, "");
      if (name !== subagentFile(hostAgentId, ".jsonl")) continue;
      const transcript = path.join(folder, name);
      const size = sizeOf(transcript);
      if (size <= (furthest.get(hostAgentId)?.size ?? -1)) continue;
      furthest.set(hostAgentId, { files: { hostAgentId, transcript, meta: path.join(folder, subagentFile(hostAgentId, ".meta.json")), mainTranscript: transcriptBeside(session) }, size });
    }
  }
  return [...furthest.values()].map(({ files }) => files);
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
