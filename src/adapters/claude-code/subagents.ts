// The subagents a Claude Code process ran, told from the files Claude Code keeps of them: it raises no SubagentStop
// for one that dies with its process. The files are undocumented, so what one does not say is null, never an error.
import { readFileSync, statSync } from "node:fs";
import type { HostSubagent } from "../../engine/index.ts";
import { type HostEnv, isObject } from "../common/index.ts";
import { type SubagentFiles, subagentFilesOf } from "./activity.ts";
import { firstPromptOfTranscript } from "./usage.ts";

/** What a subagent used, as its stop gives it to the engine. */
export type SubagentReading = ReturnType<HostSubagent["read"]>;

/** How much later than the mark of a subagent that ended by itself its transcript's last line can be: Claude Code writes both at its end, in no fixed order. */
const MARK_ALLOWANCE_MS = 1_000;

/** The role a subagent was started as, and when Claude Code marked it as ended by itself: it writes `finished` into the file then, so the file's time is the mark's. */
function metaIn(metaFile: string): { role: string | null; markedAt: Date | null } {
  try {
    const meta: unknown = JSON.parse(readFileSync(metaFile, "utf8"));
    if (!isObject(meta)) return { role: null, markedAt: null };
    return { role: typeof meta.agentType === "string" ? meta.agentType : null, markedAt: meta.finished === true ? statSync(metaFile).mtime : null };
  } catch {
    return { role: null, markedAt: null };
  }
}

/** The time a transcript line names; null for a line that names none or is no JSON, as the last one of a killed subagent can be. */
function timeOf(line: string): string | null {
  try {
    const entry: unknown = JSON.parse(line);
    return isObject(entry) && typeof entry.timestamp === "string" && Number.isFinite(Date.parse(entry.timestamp)) ? entry.timestamp : null;
  } catch {
    return null;
  }
}

/** Whether a subagent was resumed after its mark: its transcript then has a later line, while the mark stays until it ends by itself again. */
function wentOnAfter(markedAt: Date, transcript: string): boolean {
  const latest = markedAt.getTime() + MARK_ALLOWANCE_MS;
  try {
    return readFileSync(transcript, "utf8").split("\n").findLast((line) => Date.parse(timeOf(line) ?? "") > latest) !== undefined;
  } catch {
    return false;
  }
}

/** The prompt a subagent started with and that line's time: the lines before it can be shared with other subagents, and older than this one. */
function startIn(transcript: string): ReturnType<HostSubagent["start"]> {
  try {
    for (const line of readFileSync(transcript, "utf8").split("\n")) {
      const prompt = firstPromptOfTranscript(line);
      if (prompt === null) continue;
      return { prompt, at: timeOf(line) };
    }
  } catch {
    // Read as a transcript that holds no start prompt.
  }
  return { prompt: null, at: null };
}

/** Every subagent that ran under one of the sessions; `read` gives what its files say of its usage. Its transcript is read only when the engine asks for what it tells. */
export function subagentsOf(hostSessionIds: readonly string[], read: (files: SubagentFiles) => SubagentReading, env?: HostEnv): HostSubagent[] {
  return subagentFilesOf(hostSessionIds, env).map((files) => {
    const { role, markedAt } = metaIn(files.meta);
    let endedAt: string | null | undefined;
    return {
      hostAgentId: files.hostAgentId,
      role,
      get endedAt() {
        if (endedAt === undefined) endedAt = markedAt === null || wentOnAfter(markedAt, files.transcript) ? null : markedAt.toISOString();
        return endedAt;
      },
      start: () => startIn(files.transcript),
      read: () => read(files),
    };
  });
}
