// Everything Codex-specific that tmb names: the host, its files and keys, tmb's marker.
// One place, so no other file spells a Codex path or key of its own.
import path from "node:path";
import { PROJECT_DIR_NAME } from "../../engine/index.ts";

export const HOST_ID = "codex";
export const HOST_NAME = "Codex";
/** The program the Human runs to start Codex. */
export const HOST_COMMAND = "codex";
/** Codex starts a project's tool servers when a session starts, so a new session picks up a moved one. */
export const RECONNECT_TOOL_SERVER = "quit Codex and start it again in this folder";

/** tmb's key among the project's tool servers. */
export const SERVER_KEY = "tmb";

/** The table of tool servers in Codex's config, one sub-table per server. */
export const SERVERS_TABLE = "mcp_servers";

/** The key that sets how a server's tool calls are approved, and the value that needs no approval per call. */
export const APPROVAL_KEY = "default_tools_approval_mode";
export const APPROVAL_NONE_PER_CALL = "approve";

export const FILES = {
  /** The project's Codex folder. */
  codexDir: ".codex",
  /** The project's Codex config, where its tool servers are. */
  config: path.join(".codex", "config.toml"),
  /** The config as .gitignore names it. */
  configGitignoreEntry: ".codex/config.toml",
  /** Records what setup created, the config and its folder, so remove deletes only what was tmb's. */
  createdMarker: path.join(PROJECT_DIR_NAME, "codex-created.json"),
} as const;
