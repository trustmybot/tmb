// The conversations agy keeps in the user's home folder, each with its transcript: a session's is named by
// the session's own id, and a subagent has a conversation of its own beside it.
import path from "node:path";
import type { EndedUsage, ModelUsage } from "../../engine/index.ts";
import { entriesIn, homeFolder, type HostEnv, isFileNameId, sessionKey, splitsIn, type Transcript } from "../common/index.ts";
import { CONVERSATION_TRANSCRIPT, CONVERSATIONS } from "./host.ts";
import { requestsOfTranscriptFile } from "./transcript.ts";

const conversationsFolder = (env: HostEnv): string => path.join(homeFolder(env), CONVERSATIONS);

/** Where agy keeps the transcript of the conversation `id`; undefined for an id that can name no folder. */
export function transcriptOf(id: string, env: HostEnv = process.env): string | undefined {
  return isFileNameId(id) ? path.join(conversationsFolder(env), id, CONVERSATION_TRANSCRIPT) : undefined;
}

/** The transcripts the waiting usage may be in: those of the sessions that wait, and every one when a run does. */
function transcriptsFor(waiting: readonly EndedUsage[], folder: string): Transcript[] {
  const sessions = new Set(waiting.flatMap(({ of, hostSessionId }) => (of === "session" && hostSessionId !== null ? [sessionKey(hostSessionId)] : [])));
  const kinds = waiting.some(({ of }) => of === "run") ? (["session", "run"] as const) : (["session"] as const);
  return entriesIn(folder).flatMap(({ name }) => {
    const session = sessionKey(name);
    const read = () => requestsOfTranscriptFile(path.join(folder, name, CONVERSATION_TRANSCRIPT));
    return kinds.filter((of) => of === "run" || sessions.has(session)).map((of): Transcript => ({ of, session, read }));
  });
}

/** A run without its session: its usage is in its subagent's conversation, which no usage names, or in the session's own when the session claimed it. */
const inAnyConversation = (usage: EndedUsage): EndedUsage => (usage.of === "run" ? { ...usage, hostSessionId: null } : usage);

/** The split usage of each waiting run and session that exactly one split in agy's transcripts fits, by id. */
export function splitsOf(waiting: readonly EndedUsage[], split: readonly EndedUsage[], env: HostEnv = process.env): Map<string, ModelUsage[]> {
  return splitsIn(transcriptsFor(waiting, conversationsFolder(env)), waiting.map(inAnyConversation), split.map(inAnyConversation));
}
