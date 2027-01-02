// The subagents a Claude Code process ran, told from the files Claude Code keeps of them: it raises no SubagentStop
// for one that dies with its process. The files are undocumented, so what one does not say is null, never an error.
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import type { HostSubagent } from "../../engine/index.ts";
import { type CopiedRequests, entriesIn, type HostEnv, isObject, type JsonObject, type ModelRequest, type StartedAgents } from "../common/index.ts";
import { besideTranscript, type SubagentFiles, subagentFilesOf, subagentTranscriptBeside } from "./activity.ts";
import { firstPromptOfTranscript, requestsCopiedFrom, requestsSince } from "./usage.ts";

/** What a subagent used, as its stop gives it to the engine. */
export type SubagentReading = ReturnType<HostSubagent["read"]>;

/** How much later than the mark of a subagent that ended by itself its transcript's last line can be: Claude Code writes both at its end, in no fixed order. */
const MARK_ALLOWANCE_MS = 1_000;

/** What Claude Code says of a subagent in its meta file; null when that is missing or no JSON object. */
function metaOf(metaFile: string): JsonObject | null {
  try {
    const meta: unknown = JSON.parse(readFileSync(metaFile, "utf8"));
    return isObject(meta) ? meta : null;
  } catch {
    return null;
  }
}

/** The role a subagent was started as, and when Claude Code marked it as ended by itself: it writes `finished` into the file then, so the file's time is the mark's. */
function metaIn(metaFile: string): { role: string | null; markedAt: Date | null } {
  const meta = metaOf(metaFile);
  if (meta === null) return { role: null, markedAt: null };
  try {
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

/** How much of a transcript is read at a time: most start prompts end within it. */
const CHUNK_BYTES = 32 * 1024;

/** The lines of the file, read only as far as they are asked for. Throws when it cannot be read. */
function* linesOf(file: string): Generator<string> {
  const fd = openSync(file, "r");
  try {
    let rest = Buffer.alloc(0);
    for (;;) {
      const chunk = Buffer.alloc(CHUNK_BYTES);
      const count = readSync(fd, chunk, 0, CHUNK_BYTES, null);
      if (count === 0) break;
      rest = Buffer.concat([rest, chunk.subarray(0, count)]);
      for (let end = rest.indexOf("\n"); end !== -1; end = rest.indexOf("\n")) {
        yield rest.toString("utf8", 0, end);
        rest = rest.subarray(end + 1);
      }
    }
    yield rest.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** The prompt a subagent started with and that line's time: the lines before it can be shared with other subagents, and older than this one. Nothing after it is read. */
function startIn(transcript: string): ReturnType<HostSubagent["start"]> {
  try {
    for (const line of linesOf(transcript)) {
      const prompt = firstPromptOfTranscript(line);
      if (prompt === null) continue;
      return { prompt, at: timeOf(line) };
    }
  } catch {
    // Read as a transcript that holds no start prompt.
  }
  return { prompt: null, at: null };
}

/** The prompt the subagent `hostAgentId` of the main session whose transcript is at `mainTranscript` started with; null when its own transcript does not hold it. */
export function startPromptOf(mainTranscript: string, hostAgentId: string): string | null {
  const transcript = subagentTranscriptBeside(mainTranscript, hostAgentId);
  return transcript === null ? null : startIn(transcript).prompt;
}

/** Every subagent that ran under one of the sessions; `read` gives what its files say of its usage, in all or from `since` to `until`. Its transcript is read only when the engine asks for what it tells. */
export function subagentsOf(hostSessionIds: readonly string[], read: (files: SubagentFiles, since?: string, until?: string) => SubagentReading, env?: HostEnv): HostSubagent[] {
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
      read: (since, until) => read(files, since, until),
    };
  });
}

/** The main agent of a session, as the starter of a subagent. */
const MAIN = Symbol("main agent");

/**
 * Which agent started a subagent: the one its meta file names in `parentAgentId`, or the main agent, which Claude Code does not
 * name, for a subagent at depth 1. Null when the file says neither, as an older Claude Code's does.
 */
function starterIn(metaFile: string): string | typeof MAIN | null {
  const meta = metaOf(metaFile);
  if (typeof meta?.parentAgentId === "string") return meta.parentAgentId;
  return meta?.spawnDepth === 1 ? MAIN : null;
}

/**
 * The ids of these requests of the subagent whose transcript is at `transcript` that its starter made: another subagent when its meta file
 * names one, else the main agent, whose transcript is at `mainTranscript`. Null when the starter's transcript cannot be read.
 */
export function copiedRequestsOf(transcript: string | undefined, mainTranscript: string | undefined, requests: readonly ModelRequest[]): CopiedRequests {
  const place = transcript === undefined ? null : besideTranscript(transcript);
  const starter = place === null || place.hostAgentId === null ? null : starterIn(path.join(place.folder, `agent-${place.hostAgentId}.meta.json`));
  if (place !== null && typeof starter === "string") return requestsCopiedFrom(path.join(place.folder, `agent-${starter}.jsonl`), requests, false);
  return mainTranscript === undefined ? null : requestsCopiedFrom(mainTranscript, requests, true);
}

/**
 * The agents started inside the one whose transcript is at `transcript`, a subagent's or a main session's, at any depth, with their
 * requests from `since` to `until`, each open when left out. Claude Code keeps the subagents of a session in one folder whatever their depth, so only the
 * small meta file of each is read, and the transcripts of those started inside alone. An agent whose starter is not known may be one of them.
 */
export function startedAgentsOf(transcript: string | undefined, since?: string, until?: string): StartedAgents {
  const place = transcript === undefined ? null : besideTranscript(transcript);
  if (place === null) return { agents: [], missing: [] };
  const { folder, hostAgentId: own } = place;
  const ids = new Set(entriesIn(folder).flatMap(({ name }) => /^agent-(.+?)(?:\.meta\.json|\.jsonl)$/.exec(name)?.[1] ?? []));
  ids.delete(own ?? "");
  const byStarter = Map.groupBy(ids, (id) => starterIn(path.join(folder, `agent-${id}.meta.json`)));
  const agents: { agentId: string; requests: NonNullable<ReturnType<typeof requestsSince>> }[] = [];
  // An agent that others name as their starter and that left no files names no starter of its own either.
  const withoutFiles = [...byStarter.keys()].filter((id) => typeof id === "string" && id !== own && !ids.has(id)) as string[];
  const missing: StartedAgents["missing"][number][] = [...(byStarter.get(null) ?? []), ...withoutFiles].map((agentId) => ({ agentId, cause: "starter_unknown" }));
  const waiting = [...(byStarter.get(own ?? MAIN) ?? [])];
  const seen = new Set<string>();
  for (let agentId = waiting.shift(); agentId !== undefined; agentId = waiting.shift()) {
    if (seen.has(agentId)) continue;
    seen.add(agentId);
    waiting.push(...(byStarter.get(agentId) ?? []));
    const requests = requestsSince(path.join(folder, `agent-${agentId}.jsonl`), since, until);
    if (requests === null) missing.push({ agentId, cause: "unreadable" });
    else agents.push({ agentId, requests });
  }
  return { agents, missing };
}
