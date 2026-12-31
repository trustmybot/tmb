// The subagents a Claude Code process ran, told from the files Claude Code keeps of them: it raises no SubagentStop
// for one that dies with its process. The files are undocumented, so what one does not say is null, never an error.
import { readFileSync } from "node:fs";
import type { HostSubagent } from "../../engine/index.ts";
import { type HostEnv, isObject } from "../common/index.ts";
import { type SubagentFiles, subagentFilesOf } from "./activity.ts";
import { firstPromptOfTranscript } from "./usage.ts";

/** What a subagent used, as its stop gives it to the engine. */
export type SubagentReading = ReturnType<HostSubagent["read"]>;

/** The role a subagent was started as. */
function roleIn(metaFile: string): string | null {
  try {
    const meta: unknown = JSON.parse(readFileSync(metaFile, "utf8"));
    return isObject(meta) && typeof meta.agentType === "string" ? meta.agentType : null;
  } catch {
    return null;
  }
}

/** The prompt a subagent started with and that line's time: the lines before it can be shared with other subagents, and older than this one. */
function startIn(transcript: string): ReturnType<HostSubagent["start"]> {
  try {
    for (const line of readFileSync(transcript, "utf8").split("\n")) {
      const prompt = firstPromptOfTranscript(line);
      if (prompt === null) continue;
      const { timestamp } = JSON.parse(line) as { timestamp?: unknown };
      return { prompt, at: typeof timestamp === "string" && Number.isFinite(Date.parse(timestamp)) ? timestamp : null };
    }
  } catch {
    // Read as a transcript that holds no start prompt.
  }
  return { prompt: null, at: null };
}

/** Every subagent that ran under one of the sessions; `read` gives what its files say of its usage. */
export function subagentsOf(hostSessionIds: readonly string[], read: (files: SubagentFiles) => SubagentReading, env?: HostEnv): HostSubagent[] {
  return subagentFilesOf(hostSessionIds, env).map((files) => ({
    hostAgentId: files.hostAgentId,
    role: roleIn(files.meta),
    start: () => startIn(files.transcript),
    read: () => read(files),
  }));
}
