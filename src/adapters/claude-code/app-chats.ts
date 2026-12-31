// The chats of Claude Code's desktop app, one JSON file each in the app's data folder, which name the sessions of a chat: an edit and a
// clear each start another. The format is the app's own and may change, so every field is checked, and a surprise means no answer.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { type HostConversation, isTestRun, registerHostConversations } from "../../engine/index.ts";
import { entriesIn, homeFolder, type HostEnv, isFileNameId, isObject } from "../common/index.ts";
import { HOST_ID } from "./host.ts";

/** The variable the app names its chat in. Every command started from inside the chat inherits it, another `claude` too, so it alone proves nothing. */
export const HOST_CONVERSATION_VARIABLE = "CLAUDE_CODE_HOST_SESSION_ID";

const CHAT_FILE_END = ".json";

/** The app's folder of chats; null where the app does not run, and in a test run, which must not read the developer's own. */
export function appChatsFolder(env: HostEnv, platform: NodeJS.Platform = process.platform): string | null {
  if (isTestRun(env)) return null;
  const appData = platform === "darwin" ? path.join(homeFolder(env), "Library", "Application Support") : platform === "win32" ? env.APPDATA?.trim() : undefined;
  return appData ? path.join(appData, "Claude", "claude-code-sessions") : null;
}

const isId = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** The sessions one copy of the chat's file lists, the current one last; null when it is not as tmb knows it. Throws when it cannot be read. */
function listedIn(file: string, chat: string): string[] | null {
  const held: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isObject(held)) return null;
  const { sessionId, cliSessionId, priorCliSessionIds = [] } = held;
  if (sessionId !== chat || !isId(cliSessionId) || !Array.isArray(priorCliSessionIds) || !priorCliSessionIds.every(isId)) return null;
  return [...priorCliSessionIds, cliSessionId];
}

/** The chat as all copies of its file say together, with the current session of the copy written last; null when one is not as tmb knows it. */
function chatOf(chat: string, files: readonly string[]): HostConversation | null {
  try {
    const copies = files.map((file) => ({ writtenAt: statSync(file).mtimeMs, listed: listedIn(file, chat) })).sort((one, other) => one.writtenAt - other.writtenAt);
    const listed = copies.flatMap((copy) => copy.listed ?? []);
    const current = copies.at(-1)?.listed?.at(-1);
    return current === undefined || copies.some((copy) => copy.listed === null) ? null : { id: chat, hostSessionIds: [...new Set(listed)], currentHostSessionId: current };
  } catch {
    return null;
  }
}

/** The folders two levels down, each of which may have a copy of a chat's file; `list` reads one folder. */
const copyFolders = (folder: string, list: typeof entriesIn): string[] =>
  [1, 2].reduce((folders) => folders.flatMap((each) => list(each).filter((entry) => entry.isDirectory()).map(({ name }) => path.join(each, name))), [folder]);

/** The chat `env` names, when its file in `folder` lists the session `hostSessionId`; null otherwise. Reads that chat's file alone. Never throws. */
export function chatOfSession(hostSessionId: string, env: HostEnv, folder: string | null = appChatsFolder(env)): HostConversation | null {
  const chat = env[HOST_CONVERSATION_VARIABLE]?.trim();
  if (folder === null || !chat || !isFileNameId(chat)) return null;
  const files = copyFolders(folder, entriesIn).map((each) => path.join(each, `${chat}${CHAT_FILE_END}`));
  const found = chatOf(chat, files.filter((file) => existsSync(file)));
  return found?.hostSessionIds.includes(hostSessionId) === true ? found : null;
}

function strictEntriesIn(dir: string): ReturnType<typeof entriesIn> {
  return statSync(dir, { throwIfNoEntry: false }) === undefined ? [] : readdirSync(dir, { withFileTypes: true });
}

/** Every chat with a file in `folder` that lists one of these sessions. A chat whose file is not as tmb knows it is left out; throws when a folder cannot be read. */
export function chatsHolding(hostSessionIds: readonly string[], folder: string | null): HostConversation[] {
  if (folder === null) return [];
  const files = copyFolders(folder, strictEntriesIn).flatMap((each) => strictEntriesIn(each).filter(({ name }) => name.endsWith(CHAT_FILE_END)).map(({ name }) => path.join(each, name)));
  const wanted = new Set(hostSessionIds);
  return [...Map.groupBy(files, (file) => path.basename(file, CHAT_FILE_END))].flatMap(([chat, copies]) => {
    const found = chatOf(chat, copies);
    return found?.hostSessionIds.some((id) => wanted.has(id)) === true ? [found] : [];
  });
}

/** Gives the engine the app's chats, as the environment of the asking process names them. */
export function registerAppChats(env: HostEnv = process.env, folder: () => string | null = () => appChatsFolder(env)): void {
  registerHostConversations(HOST_ID, {
    ofSession: (hostSessionId) => chatOfSession(hostSessionId, env, folder()),
    holding: (hostSessionIds) => chatsHolding(hostSessionIds, folder()),
  });
}
