// Everything Antigravity-specific that tmb names: the host, its files and keys, tmb's marker.
// One place, so no other file spells an Antigravity path or key of its own. The formats are agy 1.6.1's,
// as real runs showed them (trustmybot/tmb#785).
import path from "node:path";
import { PROJECT_DIR_NAME } from "../../engine/index.ts";

export const HOST_ID = "antigravity";
export const HOST_NAME = "Antigravity";
/** The program the Human runs to start Antigravity's command line. */
export const HOST_COMMAND = "agy";
/** agy starts a project's tool servers when a session starts, so a new session picks up a moved one. */
export const RECONNECT_TOOL_SERVER = "quit agy and start it again in this folder";

/** tmb's key among the project's tool servers. */
export const SERVER_KEY = "tmb";

/** The object of tool servers in agy's tool server config, one entry per server with `command` and `args`. */
export const SERVERS_KEY = "mcpServers";

/**
 * The rule that lets agy call tmb's tools with no question per call, and where the Human puts it: agy reads
 * permissions from the user's settings or a run's `--settings`, never from a project file, so tmb names it and never writes it.
 */
export const ALLOW_RULE = `mcp(${SERVER_KEY}/*)`;
export const USER_SETTINGS = "~/.gemini/antigravity-cli/settings.json";
export const ALLOW_KEY_PATH = "permissions.allow";

export const FILES = {
  /** The project's folder agy reads its tool servers, agents and skills from. */
  agentsRoot: ".agents",
  /** The project's tool server config. */
  config: path.join(".agents", "mcp_config.json"),
  /** The config as .gitignore names it. */
  configGitignoreEntry: ".agents/mcp_config.json",
  /** Records what setup created, the config and the .agents folder, so remove deletes only what was tmb's. */
  createdMarker: path.join(PROJECT_DIR_NAME, "antigravity-created.json"),
  /** Subagent definitions, one `<name>.md` each: YAML frontmatter, then the prompt as the body. */
  agentsDir: path.join(".agents", "agents"),
  agentFileExtension: ".md",
  /** Skills, one `<name>/SKILL.md` each, the same folder and format as Codex's. */
  skillsDir: path.join(".agents", "skills"),
  skillFile: "SKILL.md",
} as const;

/** A file or folder of tmb's under the project as .gitignore names it: its parts joined by `/`. */
export const gitignoreEntry = (relative: string): string => relative.split(path.sep).join("/");

/**
 * A YAML comment right after the frontmatter's `---` of an agent or skill file: agy ignores it, and it tells
 * tmb the file is its own. The same words as Codex's skill files carry, so a skill file in the shared
 * .agents/skills is tmb's for either host. A file whose marker line the Human deleted is no longer tmb's.
 */
export const MARKERS = {
  current: "# Written by tmb init and deleted by tmb remove; tmb init keeps your edits.",
  earlier: [] as readonly string[],
} as const;

/** Opens the comment line right after the marker that holds the file's own checksum, `sha256:<hex>` of its whole text without that line. */
export const CHECKSUM_LINE_PREFIX = "# checksum: ";

/** The models an agent file's `model` takes besides `inherit`, the session's model; agy refuses any other. */
export const ANTIGRAVITY_MODELS: readonly string[] = ["flash", "pro"];
export const INHERIT_MODEL = "inherit";

/** An agent file's frontmatter keys. No `tools` key: agy may hang on an unknown tool name, and a role with a list loses agy's defaults. */
export const AGENT_KEYS = { name: "name", description: "description", model: "model" } as const;

/** agy's built-in tools that edit or write a file, which a role with no edit right is denied. */
export const EDIT_TOOLS: readonly string[] = ["edit_file", "write_file"];
