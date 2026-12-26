// The conversations agy and the desktop app keep in the user's home folder, each with its transcript: a session's is named by
// the session's own id, and a subagent has a conversation of its own beside it.
import { existsSync } from "node:fs";
import path from "node:path";
import type { EndedUsage, ModelUsage } from "../../engine/index.ts";
import { entriesIn, homeFolder, type HostEnv, isFileNameId, sessionKey, splitsIn, type Transcript } from "../common/index.ts";
import { CONVERSATION_TRANSCRIPT, CONVERSATIONS } from "./host.ts";
import { requestsOfTranscriptFile } from "./transcript.ts";

const conversationFolders = (env: HostEnv): string[] => CONVERSATIONS.map((folder) => path.join(homeFolder(env), folder));

/** The kept transcript of the conversation `id`, agy's when the app has one too; undefined when neither has it or the id can name no folder. */
export function transcriptOf(id: string, env: HostEnv = process.env): string | undefined {
  if (!isFileNameId(id)) return undefined;
  return conversationFolders(env).map((folder) => path.join(folder, id, CONVERSATION_TRANSCRIPT)).find((file) => existsSync(file));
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
