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

/** A tmb tool as Codex names it in a hook's `tool_name`. */
export const toolName = (tool: string): string => `mcp__${SERVER_KEY}__${tool}`;

/**
 * How long a hook's start or renew holds the session listener's lease. Codex has no session timeout
 * a hook can read, so the lease is tmb's own guess, the same as Claude Code's, kept here in the adapter.
 */
export const LISTENER_LEASE_MS = 30 * 60_000;

/** The exit code with which a PreToolUse hook denies the call; Codex gives the hook's stderr to the model as the reason. */
export const DENY_EXIT_CODE = 2;

export const FILES = {
  /** The project's Codex folder. */
  codexDir: ".codex",
  /** The project's Codex config, where its tool servers are. */
  config: path.join(".codex", "config.toml"),
  /** The config as .gitignore names it. */
  configGitignoreEntry: ".codex/config.toml",
  /** The project's Codex hooks, tmb's beside the Human's. */
  hooks: path.join(".codex", "hooks.json"),
  /** The hooks file as .gitignore names it. */
  hooksGitignoreEntry: ".codex/hooks.json",
  /** Records what setup created, the config, the hooks file and their folder, so remove deletes only what was tmb's. */
  createdMarker: path.join(PROJECT_DIR_NAME, "codex-created.json"),
} as const;
