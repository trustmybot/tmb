// The titles Codex keeps of its chats, from session_index.jsonl in the user's Codex folder: a JSON object per line with the
// session's id and its title. The file and its format are Codex's own and may change; a failure of any kind means no names.
import { readFileSync } from "node:fs";
import path from "node:path";
import { type HostEnv, hostFolder, streamEventOf } from "../common/index.ts";
import { USER_FOLDER } from "./host.ts";

const TITLES_FILE = "session_index.jsonl";

/** Each chat's title by its session id; one with no title is left out. Never throws. */
export function sessionNames(env: HostEnv = process.env): Map<string, string> {
  try {
    const lines = readFileSync(path.join(hostFolder(env, USER_FOLDER.variable, USER_FOLDER.name), TITLES_FILE), "utf8").split("\n");
    // Codex adds a line for a renamed chat, so the last one of an id holds its title now.
    const newest = new Map(
      lines.flatMap((line) => {
        const { id, thread_name: title } = streamEventOf(line) ?? {};
        return typeof id === "string" && typeof title === "string" ? [[id, title.trim()] as const] : [];
      }),
    );
    return new Map([...newest].filter(([, title]) => title !== ""));
  } catch {
    return new Map();
  }
}
