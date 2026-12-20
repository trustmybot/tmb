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
 * a hook can read, so the lease is tmb's own guess, kept here in the adapter.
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
  /** Subagent definitions, one `<name>.toml` each (Codex docs, agent-configuration/subagents). */
  agentsDir: path.join(".codex", "agents"),
  agentFileExtension: ".toml",
  /** The folder that holds the skills folder, which setup records when it created it. */
  skillsRoot: ".agents",
  /** Skills, one `<name>/SKILL.md` each (Codex docs, build-skills). */
  skillsDir: path.join(".agents", "skills"),
  skillFile: "SKILL.md",
} as const;

/** A file or folder of tmb's under the project as .gitignore names it: its parts joined by `/`. */
export const gitignoreEntry = (relative: string): string => relative.split(path.sep).join("/");

/**
 * A TOML comment as the first line of an agent file, and a YAML comment opening a skill's frontmatter:
 * Codex ignores both, and they tell tmb the file is its own. A file whose marker line the Human deleted is
 * no longer tmb's, and tmb never touches it again. No earlier build wrote Codex's files.
 */
export const MARKERS = {
  current: "# Written by tmb init and deleted by tmb remove; tmb init keeps your edits.",
  earlier: [] as readonly string[],
} as const;

/** Opens the comment line right after the marker that holds the file's own checksum, `sha256:<hex>` of its whole text without that line. */
export const CHECKSUM_LINE_PREFIX = "# checksum: ";

/**
 * The Codex models a role may name, which its agent file then sets with its effort. Empty: no Codex model
 * slug has a source in tmb yet, so every role runs on the parent session's model. A role that names another
 * model, such as the one in tmb's shipped role headers, gets no model in its agent file.
 */
export const CODEX_MODELS: readonly string[] = [];

/**
 * An agent file's keys (Codex docs, agent-configuration/subagents): `name`, `description` and
 * `developer_instructions` are required; `model` and `model_reasoning_effort` are optional. An agent file
 * cannot set the sandbox, the approval policy or the tool servers: those come from the parent session.
 */
export const AGENT_KEYS = {
  name: "name",
  description: "description",
  instructions: "developer_instructions",
  model: "model",
  effort: "model_reasoning_effort",
} as const;
