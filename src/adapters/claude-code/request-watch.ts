// The requests of a Claude Code session while it goes on, its subagents' included, read from the transcripts Claude Code writes of them.
import { statSync } from "node:fs";
import path from "node:path";
import { entriesIn } from "../common/index.ts";
import type { SessionLook, SessionRequest } from "../host-adapter.ts";
import { besideTranscript, transcriptOf } from "./activity.ts";
import { sessionRequestsSince } from "./usage.ts";

/** What changes with each write of the file; null when it cannot be read. */
function versionOf(file: string): string | null {
  try {
    const { size, mtimeMs } = statSync(file);
    return `${size} ${mtimeMs}`;
  } catch {
    return null;
  }
}

/** The transcripts of every subagent of the session whose transcript is at `transcript`, at any depth: Claude Code keeps them in one folder. */
function subagentTranscripts(transcript: string): string[] {
  const { folder } = besideTranscript(transcript)!;
  return entriesIn(folder).flatMap(({ name }) => (/^agent-.+\.jsonl$/u.test(name) ? [path.join(folder, name)] : []));
}

/** The requests, each as it is first given: a subagent's transcript may open with a copy of its starter's. */
function eachOnce(requests: readonly SessionRequest[]): SessionRequest[] {
  const byId = new Map<string, SessionRequest>();
  for (const request of requests) if (!byId.has(request.id)) byId.set(request.id, request);
  return [...byId.values()];
}

/**
 * Watches the session `hostSessionId`: each call gives its requests from `since` on, reading only the files that changed.
 * No provider is given, as the one Claude Code names does not tell one address from another.
 */
export function watchSession(hostSessionId: string, since?: string): () => SessionLook {
  let transcript: string | undefined;
  const read = new Map<string, { version: string; requests: readonly SessionRequest[] }>();
  /** Reads `file` when it changed: whether it did, or null when it cannot be read. */
  const look = (file: string): boolean | null => {
    const version = versionOf(file);
    if (version === null) return null;
    if (read.get(file)?.version === version) return false;
    const requests = sessionRequestsSince(file, since);
    if (requests === null) return null;
    read.set(file, { version, requests });
    return true;
  };
  return () => {
    let changed = transcript === undefined ? null : look(transcript);
    if (changed === null) {
      transcript = transcriptOf(hostSessionId);
      changed = transcript === undefined ? null : look(transcript);
    }
    if (transcript === undefined || changed === null) return null;
    const subagents = subagentTranscripts(transcript).map(look);
    if (!changed && !subagents.includes(true)) return "unchanged";
    return { provider: null, cost: null, requests: eachOnce([...read.values()].flatMap(({ requests }) => requests)) };
  };
}
