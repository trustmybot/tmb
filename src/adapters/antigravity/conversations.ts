// The conversations agy and the desktop app keep in the user's home folder, each with its transcript: a session's is named by
// the session's own id, and a subagent has a conversation of its own beside it.
import { existsSync } from "node:fs";
import path from "node:path";
import type { RequestReading, SessionReading } from "../../engine/index.ts";
import { homeFolder, type HostEnv, isFileNameId, type StartedAgents, withStartedAgents } from "../common/index.ts";
import { CONVERSATION_TRANSCRIPT, CONVERSATIONS } from "./host.ts";
import { conversationFolderOf, readTranscript, sessionReadingOf, type TranscriptReading } from "./transcript.ts";

const conversationFolders = (env: HostEnv): string[] => CONVERSATIONS.map((folder) => path.join(homeFolder(env), folder));

/** The kept transcript of the conversation `id`, agy's when the app has one too; undefined when neither has it or the id can name no folder. */
export function transcriptOf(id: string, env: HostEnv = process.env): string | undefined {
  if (!isFileNameId(id)) return undefined;
  return conversationFolders(env).map((folder) => path.join(folder, id, CONVERSATION_TRANSCRIPT)).find((file) => existsSync(file));
}

/**
 * The requests of the run whose transcript is at `file` and was read as `reading`, with those of the agents started inside it, at any
 * depth: an agent's transcript names the conversation of each agent it started, which is kept in the folder beside its own. A start whose
 * result names no conversation may have failed, or may be of an agent whose requests are missing.
 */
export function runRequestsOf(file: string | undefined, reading: TranscriptReading): RequestReading {
  const own = file === undefined ? null : conversationFolderOf(file);
  const agents: { agentId: string; requests: TranscriptReading["requests"] }[] = [];
  const missing: StartedAgents["missing"][number][] = [];
  const seen = new Set<string | null>(own === null ? [] : [path.basename(own)]);
  const waiting = [...reading.started];
  for (let agentId = waiting.shift(); agentId !== undefined; agentId = waiting.shift()) {
    if (agentId !== null && seen.has(agentId)) continue;
    seen.add(agentId);
    const transcript = own === null || agentId === null || !isFileNameId(agentId) ? null : path.join(path.dirname(own), agentId, CONVERSATION_TRANSCRIPT);
    if (transcript === null || !existsSync(transcript)) {
      missing.push({ agentId, cause: "unreadable" });
      continue;
    }
    const { requests, started } = readTranscript(transcript);
    waiting.push(...started);
    agents.push({ agentId: agentId!, requests });
  }
  return withStartedAgents(reading.requests, { agents, missing });
}

/** What the kept transcript of the session `id`, which tmb started for a role, says of its run. */
export function runReadingOf(id: string): SessionReading {
  const file = transcriptOf(id);
  const reading = readTranscript(file);
  return { ...sessionReadingOf(reading), ...runRequestsOf(file, reading) };
}
