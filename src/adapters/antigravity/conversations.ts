// The conversations agy and the desktop app keep in the user's home folder, each with its transcript: a session's is named by
// the session's own id, and a subagent has a conversation of its own beside it.
import { existsSync } from "node:fs";
import path from "node:path";
import type { EndedUsage, ModelUsage, RequestReading, SessionReading } from "../../engine/index.ts";
import { entriesIn, homeFolder, type HostEnv, isFileNameId, sessionKey, splitsIn, type StartedAgents, type Transcript, withStartedAgents } from "../common/index.ts";
import { CONVERSATION_TRANSCRIPT, CONVERSATIONS } from "./host.ts";
import { conversationFolderOf, readTranscript, requestsOfTranscriptFile, sessionReadingOf, type TranscriptReading } from "./transcript.ts";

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

/** The transcripts the waiting usage may be in: those of the sessions that wait, and every one when a run does. */
function transcriptsFor(waiting: readonly EndedUsage[], env: HostEnv): Transcript[] {
  const sessions = new Set(waiting.flatMap(({ of, hostSessionId }) => (of === "session" && hostSessionId !== null ? [sessionKey(hostSessionId)] : [])));
  const kinds = waiting.some(({ of }) => of === "run") ? (["session", "run"] as const) : (["session"] as const);
  const ids = new Set(conversationFolders(env).flatMap((folder) => entriesIn(folder).map(({ name }) => name)));
  return [...ids].flatMap((id) => {
    const file = transcriptOf(id, env);
    if (file === undefined) return [];
    const session = sessionKey(id);
    const read = () => requestsOfTranscriptFile(file);
    return kinds.filter((of) => of === "run" || sessions.has(session)).map((of): Transcript => ({ of, session, read }));
  });
}

/** A run without its session: its usage is in its subagent's conversation, which no usage names, or in the session's own when the session claimed it. */
const inAnyConversation = (usage: EndedUsage): EndedUsage => (usage.of === "run" ? { ...usage, hostSessionId: null } : usage);

/** The split usage of each waiting run and session that exactly one split in the kept transcripts fits, by id. */
export function splitsOf(waiting: readonly EndedUsage[], split: readonly EndedUsage[], env: HostEnv = process.env): Map<string, ModelUsage[]> {
  return splitsIn(transcriptsFor(waiting, env), waiting.map(inAnyConversation), split.map(inAnyConversation));
}
