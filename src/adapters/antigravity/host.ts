// Everything Antigravity-specific that tmb names: the host, its files and keys, tmb's marker.
// One place, so no other file spells an Antigravity path or key of its own. The formats are agy 1.6.1's,
// as real runs showed them (trustmybot/tmb#785).
import path from "node:path";
import { type Capability, type ModelChoice, PROJECT_DIR_NAME, registerFamilyOrder, registerRoleModelFamily, runningName } from "../../engine/index.ts";
import { SERVER_KEY } from "../common/index.ts";
import type { StartWay } from "../host-adapter.ts";

export { SERVER_KEY };
export { MARKERS, CHECKSUM_LINE_PREFIX, LISTENER_LEASE_MS } from "../common/index.ts";

export const HOST_ID = "antigravity";
/** The model family the planner's attribution line names when the session start names no model. */
export const MODEL_FAMILY = "Gemini";
export const HOST_NAME = "Antigravity";
/** The program the Human runs to start Antigravity's command line. */
export const HOST_COMMAND = "agy";
/** How the user starts Antigravity in a project. */
export const START_WAYS: readonly StartWay[] = [{ name: null, steps: [`Run \`${HOST_COMMAND}\` in this folder, or open the folder in the app.`, "Trust the folder, if it asks."] }];
/** agy starts a project's tool servers when a session starts, so a new session picks up a moved one. */
export const RESTART_HOST = "quit agy and start it again in this folder";
/** agy's docs have a Restart of one server in `/mcp`, and do not say that its new tool definitions reach a running conversation (docs/cli/mcp, read 2026-12-23). */
export const RELOAD_TOOLS = "A new agy session";

/** The object of tool servers in agy's tool server config, one entry per server with `command` and `args`. */
export const SERVERS_KEY = "mcpServers";
/** How long agy waits for one tmb tool call before ending it (default 3 minutes); a worker's `task_close` runs checks that may each take 10 minutes. */
export const TOOL_TIMEOUT_SECONDS = 3600;

/**
 * The rule that lets agy call tmb's tools with no question per call, and where the Human puts it: agy reads
 * permissions from the user's settings or a run's `--settings`, never from a project file, so tmb names it and never writes it.
 */
export const ALLOW_RULE = `mcp(${SERVER_KEY}/*)`;
/** The rules that allow every tool server's tools, tmb's among them. */
export const ALLOW_RULES_WIDER: readonly string[] = ["mcp(*)", "mcp(*/*)"];
/** The rule that lets agy run any command. `command` with no target allowed none in a headless run (agy 1.6.4). */
export const COMMAND_RULE = "command(*)";
export const USER_SETTINGS = "~/.gemini/antigravity-cli/settings.json";
export const ALLOW_KEY_PATH = "permissions.allow";

/** Where agy and then the desktop app keep their conversations, under the user's home folder, one folder each named by its id, and the transcript in it. */
export const CONVERSATIONS: readonly string[] = [path.join(".gemini", "antigravity-cli", "brain"), path.join(".gemini", "antigravity", "brain")];
export const CONVERSATION_TRANSCRIPT = path.join(".system_generated", "logs", "transcript_full.jsonl");

/** The prompt size at which a Gemini model's price changes, from https://aistudio.google.com/docs/pricing.md. */
export const PROMPT_LIMITS: readonly number[] = [200_000];

export const FILES = {
  /** The project's folder agy reads its tool servers, agents and skills from. */
  agentsRoot: ".agents",
  /** The project's tool server config. */
  config: path.join(".agents", "mcp_config.json"),
  /** The config in `/` form. */
  configPosixPath: ".agents/mcp_config.json",
  /** The project's hooks: named hook sets, tmb's under HOOK_SET_KEY beside the Human's. */
  hooks: path.join(".agents", "hooks.json"),
  /** The hooks file in `/` form. */
  hooksPosixPath: ".agents/hooks.json",
  /** Records what setup created, the config, the hooks file and the .agents folder, so remove deletes only what was tmb's. */
  createdMarker: path.join(PROJECT_DIR_NAME, "antigravity-created.json"),
  /** Which tmb role each subagent conversation runs, as its start named it: agy's later hooks of that conversation name no role. */
  agentRoles: path.join(PROJECT_DIR_NAME, "antigravity-agents.json"),
  /** Subagent definitions, one `<name>.md` each: YAML frontmatter, then the prompt as the body. */
  agentsDir: path.join(".agents", "agents"),
  agentFileExtension: ".md",
  /** Skills, one `<name>/SKILL.md` each, the same folder and format as Codex's. */
  skillsDir: path.join(".agents", "skills"),
  skillFile: "SKILL.md",
} as const;

/** A file or folder of tmb's under the project in `/` form: its parts joined by `/`. */
export const posixPath = (relative: string): string => relative.split(path.sep).join("/");

/**
 * The words an agent file's `model` takes besides `inherit`, the session's model, and what agy 1.6.2 runs a
 * subagent of such a file on: a model family at an effort, as `agy models` names it. agy lists no agent whose
 * file names any other model, and `agy --model` refuses these words.
 */
export const MODEL_ALIASES: ReadonlyMap<string, { readonly family: string; readonly effort: string }> = new Map([
  ["flash", { family: "gemini-4-hydrogen", effort: "high" }],
  ["pro", { family: "gemini-helium", effort: "xhigh" }],
]);
/** The ids `agy models` lists (1.6.2), the only ones tmb gives `agy --model`. One that ends in an effort runs at that effort alone, and the others take none. */
export const MODEL_IDS: readonly string[] = [
  "gemini-4-neon-low",
  "gemini-4-neon-medium",
  "gemini-4-neon-high",
  "gemini-4-neon-xhigh",
  "gemini-4-carbon-low",
  "gemini-4-carbon-medium",
  "gemini-4-carbon-high",
  "gemini-helium-low",
  "gemini-helium-medium",
  "gemini-helium-high",
  "gemini-helium-xhigh",
  "gemini-4-hydrogen-low",
  "gemini-4-hydrogen-medium",
  "gemini-4-hydrogen-high",
  "gemini-4-hydrogen-xhigh",
  "gemini-pro-orchestrator-neon",
  "gemini-pro-orchestrator",
];
/** Every model a role may name on this host. */
export const ANTIGRAVITY_MODELS: readonly string[] = [...MODEL_ALIASES.keys(), ...MODEL_IDS];
export const INHERIT_MODEL = "inherit";

/** The pairs onboarding offers for the worker and reviewer, the fallback recommendation first. The effort is in the id, so none names one here; onboarding stores the family and the effort apart. */
export const MODEL_OFFERS: readonly ModelChoice[] = [
  {
    model: "gemini-4-neon-medium",
    label: "Gemini 4 Neon, medium effort",
    detail: "Careful work for a fair number of tokens",
    reason: "it does a task or a review well without the tokens a higher effort spends",
  },
  {
    model: "gemini-4-neon-high",
    label: "Gemini 4 Neon, high effort",
    detail: "Better on hard work, more tokens per task",
  },
  {
    model: "gemini-helium-medium",
    label: "Gemini Helium, medium effort",
    detail: "Another Gemini model, at the same effort",
  },
];

/** The levels a model's name in an agy transcript ends in, after a `-`: the effort the model ran at, as in `gemini-4-neon-medium`; those `agy models` of 1.6.1 lists. */
export const EFFORT_LEVELS: readonly string[] = ["low", "medium", "high", "xhigh"];

function familyOfId(model: string): string | undefined {
  const matched = /^gemini-(?:[0-9]+(?:\.[0-9]+)*-)?([a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*)$/.exec(model)?.[1];
  const effort = matched?.split("-").at(-1);
  return effort !== undefined && EFFORT_LEVELS.includes(effort) ? matched!.slice(0, -effort.length - 1) : matched;
}
const KNOWN_FAMILIES: readonly (string | undefined)[] = MODEL_IDS.map(familyOfId);
/** The family of a model agy names by its id or by one of its agent files' words, or the word itself for a family of the ids tmb knows. */
export const geminiModelFamily = (model: string): string | undefined => (KNOWN_FAMILIES.includes(model) ? model : familyOfId(MODEL_ALIASES.get(model)?.family ?? model));

registerRoleModelFamily(geminiModelFamily);

/**
 * Google's model families from the least to the most capable. No source ranks all four, so the order follows their list prices,
 * the aliases above (`flash` is Hydrogen, `pro` is Helium) and Google's description of Carbon (trustmybot/tmb#1388). A new version needs no change, a new family does.
 */
const FAMILY_ORDER = ["hydrogen", "helium", "neon", "carbon"] as const;
registerFamilyOrder(FAMILY_ORDER);

/**
 * What a role runs on when its header names a model agy does not know, by the name in tmb's shipped role headers:
 * the family and default effort `agy --model` gets, and the alias its agent file names. A file takes only an alias or
 * `inherit`, and no alias stands for gemini-4-neon, so a subagent started inside agy runs on `pro`, as does one whose
 * role names an id of that family.
 */
export const MODEL_COUNTERPARTS: ReadonlyMap<string, { readonly family: string; readonly effort: string; readonly alias: string }> = new Map([
  ["opus", { family: "gemini-4-neon", effort: "medium", alias: "pro" }],
]);

/**
 * agy's question tool, and what one call of it takes: one question or more, each with at least two options, every
 * option one text. The names are those in the program of agy 1.6.4, which also numbers the options, adds a write-in
 * option and asks for the recommended option first, with this mark before it. Seen in the Antigravity app on
 * 2026-12-27: one card of four pick-one questions, each answered with an option, returned a line per question in
 * order, `A1: ` and the option's whole text with its marks; a message the user sends while the card is open cancels
 * it. Not seen: a question to pick several of, a skipped question, a text the user wrote.
 */
export const ASK_TOOL = {
  name: "ask_question",
  minOptions: 2,
} as const;

/**
 * `agy --print`, one prompt run to its end (`agy --help`, 1.6.2). The help does not say whether the prompt is
 * the flag's value or a word after the flags, so the flag and the prompt come last, which reads as either.
 */
export const ROLE_RUN = { print: "--print", agent: "--agent", model: "--model", effort: "--effort", addFolder: "--add-dir", settings: "--settings", output: ["--output-format", "stream-json"] } as const;

/**
 * An agent file's frontmatter keys. `subagent: true` lets a session start the role as its subagent, and
 * `mainAgent: true` lets `agy --agent` run it, which agy 1.6.2 otherwise refuses as an unknown agent. `tools` is always written: agy gives an agent file with no `tools` only a small read-only default set.
 */
export const AGENT_KEYS = { name: "name", description: "description", model: "model", subagent: "subagent", mainAgent: "mainAgent", tools: "tools" } as const;

/**
 * agy's built-in tools for each capability, the only names an agent file's `tools` holds: agy may hang a
 * subagent on an unknown name. tmb's own tools need no entry, as agy keeps send_message and call_mcp_tool
 * beside any list.
 */
export const CAPABILITY_TOOLS: Readonly<Record<Capability, readonly string[]>> = {
  "read-files": ["read_file"],
  "edit-files": ["edit_file", "write_file"],
  "run-commands": ["run_command", "manage_task"],
};

/** Appended to the prompt of a role with `run-commands`: agy's sandbox refuses `git add`, `git commit` and programs such as `bun`, and agy's own guidance is to bypass it only for a command it refused. */
export const SANDBOX_NOTE = `## On agy

agy's terminal sandbox refuses writes under \`.git\` (so \`git add\` and \`git commit\`) and programs outside the system's own folders (such as \`bun\`). When run_command fails with "operation not permitted" or a refused \`index.lock\`, run the same command again with \`BypassSandbox: true\`. Bypass only a command the sandbox refused, never by default.`;

/** The tools of a role none of whose capabilities maps to a tool. */
export const FALLBACK_TOOLS: readonly string[] = CAPABILITY_TOOLS["read-files"];

/** agy's built-in tools that edit or write a file, which a role with no edit right is denied. */
export const EDIT_TOOLS: readonly string[] = CAPABILITY_TOOLS["edit-files"];

/** agy's tool that defines a new agent at run time, which tmb's gate denies: tmb's subagents are the project's roles. */
export const DEFINE_AGENT_TOOL = "define_subagent";
export const DEFINE_AGENT_DENY_REASON =
  "tmb's subagents are the project's roles in .agents/agents (worker, reviewer); start one with invoke_subagent and its brief's start line instead of defining a new agent.";

/** tmb's key among the named hook sets of .agents/hooks.json. */
export const HOOK_SET_KEY = "tmb";

/** The tool the main agent starts a subagent with, and its arguments: the agent file's `name` it starts, and its first message in plain text. */
export const SPAWN_TOOL = "invoke_subagent";
export const SPAWN_FIELDS = { role: "TypeName", prompt: "Prompt" } as const;

/** What opens the JSON object naming the new subagent in the result of a start, which agy gives PostToolUse. */
export const SPAWN_RESULT_PREFIX = "Created the following subagent:";

/** The tool a tool server's tool is called through, and its arguments: the server's key, the tool's name and the tool's own arguments. */
export const MCP_TOOL = "call_mcp_tool";
export const MCP_FIELDS = { server: "ServerName", tool: "ToolName", args: "Arguments" } as const;

/** The tool that starts a new turn later, and the arguments of a one-shot timer: the wait, and the prompt the new turn gets as a system message. */
export const TIMER_TOOL = "schedule";
export const TIMER_FIELDS = { seconds: "DurationSeconds", prompt: "Prompt" } as const;
/** The waits, in seconds, of the first timer for a tool server still connecting and of the second, the last. */
export const CONNECT_WAITS = { first: 3, second: 10 } as const;

/** The tools tmb's PreToolUse hook judges; agy runs it for no other. */
export const PRE_TOOL_MATCHER = [SPAWN_TOOL, DEFINE_AGENT_TOOL, ...EDIT_TOOLS, MCP_TOOL].join("|");

/** The key of a tool call's `_meta` that names the main agent's conversation, the same id hooks give as rootConversationId. */
export const ROOT_CONVERSATION_META_KEY = "antigravity.google/root_conversation_id";

/**
 * The planner's steps when its first turn has no call_mcp_tool, for its attended session start: the app starts a project's
 * tool servers at the first message and fixes that turn's tool list at the same moment, so only a new turn has the tool.
 */
export function connectingNote(): string {
  return `First look for \`${MCP_TOOL}\` in your tool list. When it is there, set no timer. When it is missing, tmb is still connecting: nothing is wrong and no setting needs a change. Your list is fixed for this turn, so waiting inside the turn, a shell command or tmb's command line does not bring the tool. Then:

1. Before anything else, call \`${TIMER_TOOL}\` once, with \`${TIMER_FIELDS.seconds}\` ${CONNECT_WAITS.first} and a \`${TIMER_FIELDS.prompt}\` that says to go on with the user's request with tmb's tools. Tell the user in one short line that tmb is connecting and you go on by yourself, and end the turn.
2. In the turn the timer starts, go on with the user's request. If \`${MCP_TOOL}\` is still missing, do step 1 once more, with ${CONNECT_WAITS.second} seconds.
3. If it is missing after that too, set no more timers: tell the user that tmb's server did not start, and to look at MCP Servers in the app or run \`${runningName()} doctor\`.`;
}

/** The planner's line on calling tmb's tools, for its session start: agy lists a tool server's tools by name only, so a planner that looks for them among its own tools takes tmb for not connected. */
export const CALL_TOOLS_NOTE =
  `tmb's own tool names, such as \`issue_get\`, are never in your tool list, even when tmb is connected. Call each one with the ${MCP_TOOL} tool: \`${MCP_FIELDS.server}\` set to \`${SERVER_KEY}\`, ` +
  `\`${MCP_FIELDS.tool}\` to the tool's name, and \`${MCP_FIELDS.args}\` to its parameters. ` +
  "For those, read the tool's schema file in the MCP folder your system prompt names. " +
  `With \`${MCP_TOOL}\` in your list, never say tmb is not connected before such a call has failed; then quote the call's error.`;

/** The planner's line on starting a subagent in Antigravity, for its session start. */
export const START_SUBAGENT_NOTE =
  "To start a subagent in Antigravity, call the invoke_subagent tool with `TypeName` set to the role's name, such as `worker` or `reviewer`, " +
  "and put the brief's `task_id=<id>` or `feature=<name>` line at the head of `Prompt`. " +
  "The subagent runs in the background and messages you when it is done; wait for that message before you go on.";

/** The line a denied start's reason ends with, so the planner can start the subagent again. */
export const SPAWN_DENY_NOTE = "In Antigravity, call invoke_subagent with `TypeName` set to the role's name and the brief's start line at the head of `Prompt`.";
