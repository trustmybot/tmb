// Whether a hook's rollout is the one Codex writes now for a user's main conversation. native/botob-enrollment/main.m
// makes the same checks on its own, so a change to one needs the same change to the other.
import { constants as sqlite, Database } from "bun:sqlite";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isObject, type JsonObject } from "../common/index.ts";
import type { BotobHookEvidence } from "../host-adapter.ts";

const HEADER_BYTES = 64 * 1024;
const STATE_FILE = "state_5.sqlite";
const STATE_BUSY_MS = 250;
/** Where SQLite's file header holds the read version, which is 2 for a database in WAL mode. */
const READ_VERSION_OFFSET = 19;
const WAL_VERSION = 2;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ROLLOUT_ID = new RegExp(`^${UUID}$`);
const PAGE_NAME = new RegExp(`^(.*)_(${UUID})\\.jsonl$`);

/** The conversation's own rollout ID or a later page's; null when the name is not of this conversation. */
function rolloutIdOf(file: string, conversation: string): string | null {
  const leaf = path.basename(file);
  const page = PAGE_NAME.exec(leaf);
  const stem = page?.[1] ?? leaf.replace(/\.jsonl$/, "");
  return leaf.endsWith(".jsonl") && stem.startsWith("rollout-") && stem.endsWith(`-${conversation}`) ? page?.[2] ?? conversation : null;
}

function readStart(file: string, length: number): Buffer | null {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || (info.mode & 0o022) !== 0) return null;
    const buffer = Buffer.alloc(length);
    return buffer.subarray(0, readSync(fd, buffer));
  } finally {
    closeSync(fd);
  }
}

function headerOf(file: string): JsonObject | null {
  const start = readStart(file, HEADER_BYTES);
  const newline = start?.indexOf(10) ?? -1;
  if (start === null || newline < 0) return null;
  const record: unknown = JSON.parse(start.toString("utf8", 0, newline));
  return isObject(record) && record.type === "session_meta" && isObject(record.payload) ? record.payload : null;
}

function isOwnFile(file: string): boolean {
  const info = lstatSync(file, { throwIfNoEntry: false });
  return info !== undefined && info.isFile() && info.uid === process.geteuid?.() && (info.mode & 0o022) === 0 && info.nlink === 1;
}

/** Whether Codex has no state file at all; one that exists but cannot be read is not absent. */
function hasNoState(codexHome: string): boolean {
  return lstatSync(path.join(codexHome, STATE_FILE), { throwIfNoEntry: false }) === undefined;
}

/**
 * The rollout of the conversation's one live row in Codex's state; null when no such row is proven. A read-only connection
 * would still create a missing -wal or -shm file, so a WAL database is opened only when it has both.
 */
function liveRollout(codexHome: string, conversation: string): string | null {
  const file = path.join(codexHome, STATE_FILE);
  try {
    if (!isOwnFile(file)) return null;
    const usesWal = readStart(file, READ_VERSION_OFFSET + 1)?.[READ_VERSION_OFFSET] === WAL_VERSION;
    if (usesWal && ![`${file}-wal`, `${file}-shm`].every(isOwnFile)) return null;
    const db = new Database(`${pathToFileURL(file).href}?mode=ro&readonly_shm=1`,
      sqlite.SQLITE_OPEN_READONLY | sqlite.SQLITE_OPEN_URI | sqlite.SQLITE_OPEN_NOFOLLOW);
    try {
      db.exec(`PRAGMA busy_timeout = ${STATE_BUSY_MS}; PRAGMA query_only = ON`);
      const rows = db.query<{ rollout_path: unknown; live: unknown }, [string]>(
        "SELECT rollout_path, typeof(archived) = 'integer' AND archived = 0 AS live FROM threads WHERE id = ? LIMIT 2").all(conversation);
      const [row] = rows;
      return rows.length === 1 && row?.live === 1 && typeof row.rollout_path === "string" ? row.rollout_path : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

function isUserMain(header: JsonObject, conversation: string, projectDir: string): boolean {
  return header.id === conversation && header.thread_source === "user" &&
    ["parent_thread_id", "agent_id", "agent_nickname", "agent_role"].every((field) => header[field] == null) &&
    ["session_id", "thread_id", "root_thread_id"].every((field) => header[field] == null || header[field] === conversation) &&
    typeof header.cwd === "string" && realpathSync(header.cwd) === projectDir &&
    ((header.originator === "codex-tui" && header.source === "cli") ||
      (header.originator === "Codex Desktop" && header.source === "vscode"));
}

/**
 * Whether `history_base` is absent or well formed. Its `thread_id` is the ID of the rollout the page builds on, which after
 * a second rewind is another page's, so it says nothing about whose conversation this is.
 */
function hasValidBase({ history_base: base }: JsonObject, rolloutId: string): boolean {
  if (base == null) return true;
  return isObject(base) && typeof base.thread_id === "string" && ROLLOUT_ID.test(base.thread_id) && base.thread_id !== rolloutId;
}

/** Whether the hook's own rollout proves a user's main conversation in `projectDir`; `codexHome` is a canonical path. */
export function isCurrentUserRollout({ rollout, hostSessionId }: BotobHookEvidence, codexHome: string, projectDir: string): boolean {
  try {
    const rolloutId = rolloutIdOf(rollout, hostSessionId);
    if (rolloutId === null || !rollout.startsWith(path.join(codexHome, "sessions") + path.sep) || realpathSync(rollout) !== rollout) return false;
    const header = headerOf(rollout);
    if (header === null || !isUserMain(header, hostSessionId, projectDir)) return false;
    const isLive = () => liveRollout(codexHome, hostSessionId) === rollout;
    if (header.history_mode === "paginated") return hasValidBase(header, rolloutId) && isLive();
    return (header.history_mode == null || header.history_mode === "legacy") && header.history_base == null &&
      rolloutId === hostSessionId && (hasNoState(codexHome) || isLive());
  } catch {
    return false;
  }
}
