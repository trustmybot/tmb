// Everything Claude Code-specific that tmb names: the host, its files, tmb's marker, its caps.
// One place, so no other file spells a Claude Code path or number of its own.
import path from "node:path";
import { PROJECT_DIR_NAME, registerFamilyOrder, registerRoleModelFamily } from "../../engine/index.ts";
import { MARKERS as SHARED_MARKERS, SERVER_KEY } from "../common/index.ts";
import { OAUTH_TOKEN_VARIABLE, statusLineSource } from "./subscription.ts";
import { registerStatusLine, type StartWay } from "../host-adapter.ts";
import { OPENROUTER_KEY } from "../api-keys.ts";

export { SERVER_KEY };
export { CHECKSUM_LINE_PREFIX } from "../common/index.ts";

export const HOST_ID = "claude-code";

const withoutContextSize = (model: string): string => model.replace(/\[\d+[km]\]$/u, "");

/** `default` clears a session's model choice and names no model an agent file takes; Claude Code resolves its other words, such as `opusplan` and `best`, itself (2.1.328). */
export const isSettingWord = (model: string): boolean => withoutContextSize(model.trim().toLowerCase()) === "default";

/** The family of a model Claude Code names: an alias, or an ID in Anthropic's form or a cloud provider's, such as `us.anthropic.claude-opus-5-6-v1:0`. */
export function claudeModelFamily(model: string): string | undefined {
  const name = withoutContextSize(model)
    .replace(/^(?:[a-z-]+\.)?anthropic\./u, "")
    .replace(/@\d{8}$/u, "")
    .replace(/-v\d+(?::\d+)?$/u, "");
  if (MODELS.aliases.some((alias) => alias === name)) return name;
  return /^claude-([a-z]+)-\d+(?:[.-]\d+)*$/u.exec(name)?.[1] ?? /^claude-\d+(?:[.-]\d+)*-([a-z]+)(?:-\d+)*$/u.exec(name)?.[1];
}

registerRoleModelFamily(claudeModelFamily);

/** Anthropic's model families from the least to the most capable, by its own tiers (trustmybot/tmb#1388). A new version needs no change, a new family does. */
const FAMILY_ORDER = ["haiku", "sonnet", "opus", "fable"] as const;
registerFamilyOrder(FAMILY_ORDER);

/** The model family the planner's attribution line names when the session start names no model. */
export const MODEL_FAMILY = "Claude";
export const HOST_NAME = "Claude Code";
/** The program the Human runs to start Claude Code. */
export const HOST_COMMAND = "claude";
/** How the user starts Claude Code in a project. */
export const START_WAYS: readonly StartWay[] = [{ name: null, steps: [`Run \`${HOST_COMMAND}\` in this folder.`, "Trust the folder, if it asks."] }];
export const RESTART_HOST = "restart Claude";
/** A conversation keeps the definition of a tool it loaded, also once the server lists a new one (anthropics/claude-code#97369); a compacted one and a new subagent load it again. */
export const RELOAD_TOOLS = "`/compact`, or a subagent started now,";

/** The user's own config file, in the folder CLAUDE_CONFIG_DIR names or in the user's home folder: each repo's private tool servers are in it. */
export const USER_CONFIG_FILE = ".claude.json";

export const FILES = {
  /** Project-scoped tool servers. */
  mcpJson: ".mcp.json",
  /** Records that init created .mcp.json, so remove deletes the file only when it was tmb's. */
  mcpJsonCreatedMarker: path.join(PROJECT_DIR_NAME, "claude-code-created.json"),
  /** Records which of the settings' worktree links tmb added, so tmb changes and removes only its own. */
  sharedFoldersMarker: path.join(PROJECT_DIR_NAME, "claude-code-shared-folders.json"),
  /** The Human's per-user, per-project settings: tmb's hooks, the enabled tool server and the worktree links. */
  settings: path.join(".claude", "settings.local.json"),
  /** Subagent definitions, one `<name>.md` each. */
  agentsDir: path.join(".claude", "agents"),
  /** Skills, one `<name>/SKILL.md` each. */
  skillsDir: path.join(".claude", "skills"),
  skillFile: "SKILL.md",
} as const;

/** The settings key that lists the enabled servers from .mcp.json. */
export const ENABLED_SERVERS_KEY = "enabledMcpjsonServers";

/** The settings object for worktrees, and its key listing the folders Claude Code links into every worktree it makes, subagents' included. */
export const WORKTREE_KEY = "worktree";
export const SYMLINK_DIRECTORIES_KEY = "symlinkDirectories";

/**
 * A YAML comment as the frontmatter's first line: Claude Code ignores it, and it tells tmb the file
 * is its own. `earlier` are the markers earlier builds wrote, newest first, still recognised as tmb's. A file
 * whose marker line the Human deleted is no longer tmb's, and tmb never touches it again.
 */
export const MARKERS = {
  current: SHARED_MARKERS.current,
  earlier: [
    "# Written by tmb init and deleted by tmb remove; tmb init replaces any edit.",
    "# Written by tmb setup and deleted by tmb remove; tmb setup replaces any edit.",
  ],
} as const;

/** What Claude Code's sandbox writes into each folder it let a command write to, relative to that folder. */
export const WRITE_MARKERS: readonly string[] = [".claude/.cc-writes"];

/**
 * Claude Code's cap on one text a hook gives it, in characters. Over it, the model sees a path and
 * the first 2,000 characters only; the cap is per text, and cannot be raised.
 */
export const HOOK_TEXT_CAP = 10_000;
/**
 * The most UTF-8 bytes of group posts BoToB may give one prompt. It counts the bytes of the framed text, never fewer than its
 * characters, and gives a post whole or leaves it unread, so below the cap Claude Code never cuts a post that BoToB counts as read.
 */
export const GROUP_POSTS_MAX_BYTES = 9_000;
/** The most each session-start text may have: below the cap, so a text tmb fits is never cut by Claude Code. */
export const SESSION_TEXT_BUDGET = 8_000;

/**
 * Claude Code's question tool, and what one call of it takes: at most four questions, each with two
 * to four options and a header of at most twelve characters. `sessionVariable` is the variable
 * Claude Code sets, to 1, for every command a session runs.
 */
export const ASK_TOOL = {
  name: "AskUserQuestion",
  maxQuestions: 4,
  minOptions: 2,
  maxOptions: 4,
  headerLength: 12,
  /** An option's label is a few words; tmb cuts a longer one, unless its option must be shown whole. The tool itself sets no limit. */
  labelLength: 60,
  sessionVariable: "CLAUDECODE",
} as const;

/** The subagent Claude Code starts when the call names no subagent_type. */
export const DEFAULT_SUBAGENT = "general-purpose";

/**
 * The models and efforts Claude Code takes for a subagent (code.claude.com/docs/en/sub-agents). An
 * agent file's `model:` takes an alias, a full model id or `inherit`, and its `effort:` one of the
 * efforts. The Agent tool's own `model` and `effort` parameters set them for one start: its `model`
 * takes an alias only, and the start's pair wins over the agent file's.
 */
export const MODELS = {
  aliases: ["opus", "sonnet", "haiku", "fable"],
  efforts: ["low", "medium", "high", "xhigh", "max"],
  /** The tool that starts a subagent, and its parameters for one start's model and effort. */
  startTool: "Agent",
  startModel: "model",
  startEffort: "effort",
  /** The agent file's model that runs the subagent on the main conversation's model. */
  inherit: "inherit",
  /** The environment variables that put another effort or model in place of the one a start names. */
  overridingEnv: ["CLAUDE_CODE_EFFORT_LEVEL", "CLAUDE_CODE_SUBAGENT_MODEL_FORCE"],
} as const;

/** What opens a full model id Claude Code reports a run's model as; an alias, or a cloud provider's own name for a model, opens with something else. */
export const FULL_MODEL_ID_PREFIX = "claude-";

/**
 * `claude -p`, one prompt run to its end (`claude --help`, 2.1.353). No one answers a permission question
 * there, so the flags allow edits in the folder, shell commands and tmb's tools. `--add-dir`, `--mcp-config`
 * and `--allowedTools` each take several values, so the prompt comes first and the allowed tools last.
 */
export const ROLE_RUN = {
  print: "-p",
  agent: "--agent",
  model: "--model",
  effort: "--effort",
  maxBudget: "--max-budget-usd",
  maxTurns: "--max-turns",
  resume: "--resume",
  addFolder: "--add-dir",
  settings: "--settings",
  mcpConfig: "--mcp-config",
  strictMcpConfig: "--strict-mcp-config",
  tools: "--tools",
  appendSystemPrompt: "--append-system-prompt",
  disableSlashCommands: "--disable-slash-commands",
  disallowedTools: "--disallowedTools",
  permissionMode: "--permission-mode",
  allowedTools: "--allowedTools",
  output: ["--output-format", "stream-json", "--verbose"],
  permissions: ["--permission-mode", "acceptEdits", "--allowedTools", "Bash", `mcp__${SERVER_KEY}`],
} as const;

/**
 * Claude Code flags and environment for a role running on a model a local server serves (trustmybot/tmb#1089).
 */
export const LOCAL_RUN = {
  /**
   * Claude Code sends system messages in mid-conversation to a model it does not know, and each
   * makes the server read the last turns again; to this older name it sends none and still sends
   * the effort. `modelOverrides` in the inline `--settings` maps this name to the server's model.
   */
  model: "claude-opus-4-6",
  /** A fixed word that is no secret, so Claude Code sends no real credential to the local server. */
  authToken: "tmb-local",
  /** The smallest context window Claude Code accepts for `CLAUDE_CODE_AUTO_COMPACT_WINDOW`; a lower value warns and falls back to 100,000. */
  autoCompactWindow: 100_000,
  /** `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`, so compaction triggers at about 48,000 to 52,000 tokens of the 100,000 window, leaving room for an answer inside a 64k server window. */
  autoCompactPct: 55,
  /** `CLAUDE_CODE_MAX_OUTPUT_TOKENS`: caps one answer so the conversation and its answer fit in the server's 64k window. */
  maxOutputTokens: 12_000,
  /** Claude Code's built-in tools for an interactive planner running on a local model (trustmybot/tmb#1117). */
  plannerBuiltInTools: ["Read", "Edit", "Write", "Bash", "Skill"] as readonly string[],
  /** Permission mode for a local interactive planner: manual avoids Claude Code's default auto mode stalling on the local server. */
  plannerPermissionMode: "manual",
  /** Pre-allowed tool rules for a local interactive planner, before the dynamic Bash role-start rule. */
  plannerAllowedTools: [`mcp__${SERVER_KEY}`] as readonly string[],
  /** Environment variable that trims Claude Code's default system prompt for a local interactive planner. */
  simpleSystemPromptVar: "CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT",
  /** How a local planner on Claude Code starts a worker or reviewer: through Bash in the background. */
  plannerStartNote:
    "Start a worker or a reviewer only by running the startOn command of its brief with Bash in the background, then read task_brief or feature_brief when it ends.",
  /**
   * Prefixes of inherited environment variables removed from the started process before tmb sets
   * its own variables, so any `ANTHROPIC_*` variable a later Claude Code adds is cleared too.
   */
  unsetEnvPrefixes: ["ANTHROPIC_"] as readonly string[],
  /**
   * Environment variables removed from the started process and blanked in the inline `--settings`'s
   * `env`. Both are needed: removing them from the process environment (alongside `unsetEnvPrefixes`)
   * stops inherited values, and blanking them in `--settings` (alongside `"apiKeyHelper": ""` and
   * `"customHeadersHelper": ""`) stops Claude Code from applying entries from the user's or project's
   * settings files key by key after start. Started from the Claude desktop app with
   * `CLAUDE_CODE_ENTRYPOINT=claude-desktop`, Claude Code ignores the given token and sends the user's
   * own sign-in token to the server; `ANTHROPIC_CUSTOM_HEADERS` can hold a key for the user's own
   * gateway and is sent to whatever address Claude Code talks to; the rest are sign-in tokens,
   * host/cloud credentials, cloud/gateway providers and model overrides.
   */
  unsetEnv: [
    "CLAUDE_CODE_ENTRYPOINT",
    OAUTH_TOKEN_VARIABLE,
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_MANTLE",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
    "CLAUDE_CODE_USE_GATEWAY",
    "ANTHROPIC_CUSTOM_HEADERS",
    "ANTHROPIC_BETAS",
    "CLAUDE_CODE_EXTRA_BODY",
    "CLAUDE_CODE_EXTRA_METADATA",
    "ANTHROPIC_UNIX_SOCKET",
    "ANTHROPIC_PROFILE",
    "ANTHROPIC_IDENTITY_TOKEN",
    "ANTHROPIC_IDENTITY_TOKEN_FILE",
    "ANTHROPIC_FEDERATION_RULE_ID",
    "ANTHROPIC_AWS_API_KEY",
    "ANTHROPIC_FOUNDRY_API_KEY",
    "ANTHROPIC_FOUNDRY_AUTH_TOKEN",
    "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
    "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
    "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
    "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
    "CLAUDE_CODE_HOST_AUTH_ENV_VAR",
    "CLAUDE_CODE_HOST_CREDS_FILE",
    "CLAUDE_CODE_HOST_GATEWAY_KEY_HELPER",
    "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
    "ANTHROPIC_MODEL",
    "ANTHROPIC_DEFAULT_MODEL",
    "ANTHROPIC_DEFAULT_OPUS_MODEL",
    "ANTHROPIC_DEFAULT_SONNET_MODEL",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    "ANTHROPIC_DEFAULT_FABLE_MODEL",
    "ANTHROPIC_CUSTOM_MODEL_OPTION",
    "CLAUDE_CODE_SUBAGENT_MODEL",
    "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
  ],
} as const;

/** The user's own Anthropic API key: tmb's name for it, and Claude Code's, which its first event names as the key's source. */
export const API_KEY = {
  variable: "TMB_ANTHROPIC_API_KEY",
  hostVariable: "ANTHROPIC_API_KEY",
  vendorVariable: "ANTHROPIC_API_KEY",
  source: "ANTHROPIC_API_KEY",
} as const;

/** The user's own OpenRouter key as Claude Code takes it: as the bearer token of a custom address, for which its first event names no source. */
export const OPENROUTER_API_KEY = { ...OPENROUTER_KEY, hostVariable: "ANTHROPIC_AUTH_TOKEN", source: "none" } as const;

const PROVIDER_MANAGED_VAR = "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST";

/** Where Anthropic's own API answers. */
export const ANTHROPIC_API_ORIGIN = "https://api.anthropic.com";

/** Whether a base address leads to another server than Anthropic's own API, which the Claude desktop app names to every command it runs. */
export function isGateway(address: string | undefined): boolean {
  if (address === undefined || address.trim() === "") return false;
  const url = URL.parse(address.trim());
  return url === null || url.origin !== ANTHROPIC_API_ORIGIN;
}

/**
 * Claude Code's environment for a role the user's own API key pays for. Every other sign-in and provider is cleared as a
 * local run clears it (LOCAL_RUN); the key itself goes into the process's environment alone, never into the inline
 * `--settings`, which is an argument that every user of the machine can read.
 */
export const API_RUN = {
  env: {
    /** Claude Code then ignores the sign-in, address and provider variables of settings files, which would replace the process's own (code.claude.com/docs/en/env-vars). */
    [PROVIDER_MANAGED_VAR]: "1",
    /** Claude Code then keeps the key from the commands, hooks and tool servers it starts, and runs in its default permission mode whatever `--permission-mode` says. */
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
  },
  /** Blanked in the inline settings beside LOCAL_RUN's list: other sign-ins and addresses, for a Claude Code that does not know the variable above. */
  blankedEnv: ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_API_BASE_URL"] as readonly string[],
  /** The rule that lets a role edit files in its folder in the default permission mode; its agent file still denies a role that may not edit. */
  editRule: "Edit(**)",
} as const;

/** What a role on OpenRouter has beside API_RUN. */
export const OPENROUTER_RUN = {
  baseUrl: "https://openrouter.ai/api",
  /** The model behind each of Claude Code's own family names, so that no background call or subagent goes to another model than the role's. */
  modelEnv: ["ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL"] as readonly string[],
  /** Blanked in the inline settings beside LOCAL_RUN's list. The variable of the key is not: blanked there it would take the key away. */
  blankedEnv: ["CLAUDE_CODE_API_BASE_URL"] as readonly string[],
  /** JSON that Claude Code adds to the body of each request. */
  extraBodyVar: "CLAUDE_CODE_EXTRA_BODY",
} as const;

/** The end of a run that reached `--max-budget-usd`, as its `result` event names it. */
export const BUDGET_REACHED = "error_max_budget_usd";
/** The end of a run that reached `--max-turns`, as its `result` event names it. */
export const TURNS_REACHED = "error_max_turns";

/**
 * The prompt cache lifetimes an agent file's `experimental.cacheTtl` takes (code.claude.com/docs/en/sub-agents).
 * A role's cache time outside them is not written, and tmb init says so.
 */
export const CACHE_TTLS: readonly string[] = ["5m", "1h"];

/** One pair offered for a role: Claude Code's names, and the words onboarding shows. */
export type ModelOffer = { model: string; effort: string; label: string; detail: string; reason?: string };

/**
 * The pairs onboarding offers for the worker and reviewer, the fallback recommendation first. Each
 * card question holds at most four options (ASK_TOOL), and the engine adds "same as the session".
 */
export const MODEL_OFFERS: readonly ModelOffer[] = [
  {
    model: "claude-opus-5-6",
    effort: "medium",
    label: "Opus, medium effort",
    detail: "Careful work for a fair number of tokens",
    reason: "it does a task or a review well without the tokens a higher effort or a session on the dearest model spends",
  },
  {
    model: "claude-opus-5-6",
    effort: "high",
    label: "Opus, high effort",
    detail: "Better on hard work, more tokens per task",
  },
  {
    model: "claude-sonnet-5-6",
    effort: "medium",
    label: "Sonnet, medium effort",
    detail: "Fewest tokens, may miss more on hard work",
  },
];

/**
 * `claude plugin eval` as skill_eval runs it (trustmybot/tmb#614): two throwaway plugins of one
 * name, with the skill and without it, each declaring tmb's server, since the eval ignores the
 * project's .mcp.json. Their runs live in tmb's state under the project, never in the skill folder.
 */
export const SKILL_EVAL = {
  /** The throwaway plugins' one name, so a tool is named the same in both arms. */
  pluginName: "tmbeval",
  /** Where the runs live, one folder each, from the project's root. */
  runsDir: path.join(PROJECT_DIR_NAME, "skill-evals"),
  /** The arms, as folder and file names in a run's folder. */
  withSkill: "with-skill",
  withoutSkill: "without-skill",
  /** A run's own record: when it started and what it ran. */
  runFile: "run.json",
  /** The plugins' folder in a run's folder, one plugin per arm. */
  pluginsDir: "plugins",
  pluginManifest: path.join(".claude-plugin", "plugin.json"),
  pluginSkillsDir: "skills",
  evalsDir: "evals",
  /** The eval's own folders under evals/ that hold no case. */
  notCases: ["results", "mocks", "node_modules", "files"],
  casePrompt: "prompt.md",
  caseFile: "case.yaml",
  caseVersion: "1.1",
  /** The scaffold tmb writes into every copied case. */
  scaffoldScript: "tmb-scaffold.sh",
  /** The prefix a case names tmb's tools by, as a session in the project sees them. */
  projectToolPrefix: `mcp__${SERVER_KEY}__`,
  /** The run's script, and the page that leads to every case's report. */
  runScript: "run.sh",
  reportFile: "report.html",
  /** The copy of the project every case of a run copies from, while the run goes on; the script that builds it, its list of a workspace root's files, its output and exit status. */
  copyDir: "copy",
  copyScript: "copy.sh",
  copyList: "copy.list",
  copyLog: "copy.log",
  copyExit: "copy.exit",
  /** Written last, once the run has ended and its shared copy is gone. */
  endedFile: "ended",
  /** A case's files in its own folder, one per arm and case: the eval's result, its output folder with the HTML report, what it printed and its exit status. */
  caseFiles: { json: "result.json", output: "output", report: path.join("output", "report.html"), stdout: "stdout.log", stderr: "stderr.log", exit: "exit" },
  subcommand: ["plugin", "eval"],
  fixedFlags: ["--ablation", "none", "--mocks", "off", "--scaffold", "--no-publish", "--trust-plugin"],
} as const;

/** A tool of the server `server` as Claude Code names it when the plugin `plugin` declares the server. */
export function pluginToolName(plugin: string, server: string, tool: string): string {
  return `mcp__plugin_${plugin}_${server}__${tool}`;
}

registerStatusLine(HOST_ID, statusLineSource(HOST_COMMAND, [
  API_KEY.variable, API_KEY.hostVariable, ...API_RUN.blankedEnv,
  ...LOCAL_RUN.unsetEnv.filter((name) => name !== "CLAUDE_CODE_ENTRYPOINT"),
], isGateway));
