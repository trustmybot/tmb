// Everything Codex-specific that tmb names: the host, its files and keys, tmb's marker.
// One place, so no other file spells a Codex path or key of its own.
import path from "node:path";
import { type ModelChoice, OPENROUTER, PROJECT_DIR_NAME, registerFamilyOrder, registerRoleModelFamily, type SpawnCandidate, type SpawnNameKind, type Store } from "../../engine/index.ts";
import { SERVER_KEY } from "../common/index.ts";
import { OPENROUTER_KEY } from "../api-keys.ts";
import type { StartWay } from "../host-adapter.ts";

export { SERVER_KEY };
export { MARKERS, CHECKSUM_LINE_PREFIX, LISTENER_LEASE_MS } from "../common/index.ts";

export const HOST_ID = "codex";
/** The model family the planner's attribution line names when the session start names no model. */
export const MODEL_FAMILY = "Codex";
export const HOST_NAME = "Codex";
/** The program the Human runs to start Codex. */
export const HOST_COMMAND = "codex";
/** The choice that trusts every hook on the "Hooks need review" screen Codex's command line opens with (codex-cli 0.180.0). */
const TRUST_CHOICE = '"Trust all and continue"';
const DESKTOP_APP = "the ChatGPT desktop app";

/**
 * How the user starts Codex in a project, where `command` opens its command line. tmb's hooks give the planner its prompt,
 * and Codex runs them only once the user trusted them: its command line asks for that, the desktop app never does, so the command line comes first until they are.
 */
export function startWaysOf(command: string, hooksTrusted: boolean): StartWay[] {
  if (hooksTrusted) return [{ name: null, steps: [`Run \`${command}\` in this folder, or open the folder in ${DESKTOP_APP}.`, "Trust the folder, if it asks."] }];
  return [
    {
      name: null,
      steps: [`Run \`${command}\` in this folder and choose ${TRUST_CHOICE} for the hooks: needed once, before you use the desktop app.`],
      highlightFirst: true,
      greetWhere: `there or in a new session of ${DESKTOP_APP}`,
    },
  ];
}
export const START_NOTES: readonly string[] = [
  "Codex keeps trust per path, so each worktree is trusted on its own.",
  "tmb's hooks are trusted once on this machine, as every project shares the ones in the user's Codex folder, and again whenever they change. Codex runs none of them before.",
];
/** Codex starts a project's tool servers when a session starts, so a new session picks up a moved one. */
export const RESTART_HOST = "quit Codex and start it again in this folder";
/** An open chat runs a newly trusted hook only once it was archived and restored (seen in the desktop app, 2027-01-01). */
const NEW_SESSION = "then archive and restore each chat already open, or start a new one; an app restart is not needed.";
/** What the user does so that Codex, whose command line `command` opens, runs tmb's hooks. tmb never trusts them itself. */
export const trustHooks = (command: string): string => `run \`${command}\` in the project folder, choose ${TRUST_CHOICE}, ${NEW_SESSION}`;
/** The same for a hook the user trusted and turned off, about which Codex asks nothing at its start. */
export const turnOnHooks = (command: string): string => `run \`${command}\` in the project folder, turn tmb's hooks on in \`/hooks\`, ${NEW_SESSION}`;
/** Codex's docs name nothing that reloads a server's tools in a running session: `/mcp` lists them and signs in (developer-commands and extend/mcp, read 2026-12-23). */
export const RELOAD_TOOLS = "A new Codex session";

/**
 * Codex's question tool that a session may use outside Plan mode (codex-cli 0.179.0, trustmybot/tmb#1324). A question is its
 * whole text and its options, one text each, of which the user picks one or types a text; it has no field for several picks. It
 * answers at once, without saying whether anything was shown: the user's reply comes later in the running turn, as a message.
 * In a terminal each answer is a message of its own. `waitTool` ends early when a message arrives; `waitMinutes` is how long the
 * planner waits after it asks, and again after each reply that leaves questions open. A wait with no new reply ends in asking the open ones in text.
 */
export const ASK_TOOL = { name: "request_user_input_async", waitTool: "clock.sleep", waitMinutes: 5 } as const;
/** The same wait in the unit `waitTool` takes: told only the minutes, the planner slept for one and gave up. */
export const ASK_WAIT_MS = ASK_TOOL.waitMinutes * 60_000;

/**
 * The tags Codex puts around a user message that answers a card and around the reason a Stop hook held the turn with, both of which its
 * rollout keeps (codex-rs/context-fragments/src/answered_question.rs and codex-rs/protocol/src/items.rs, tag rust-v0.179.0).
 */
export const REPLY_TAG = "send_user_message_question_reply";
export const HOOK_PROMPT_TAG = "hook_prompt";

/** How often tmb holds the turn for one card: once after the ask and once after each reply but the last of a card of four, and one more. */
export const HOLD_LIMIT = 5;
/** How the reason of a hold opens, by which the rollout's holds are counted. Codex writes a reason as XML text, so it has no character XML escapes. */
export const HOLD_OPENING = "The question card you asked is still open, and it closes when this turn ends.";
/** Why tmb holds the turn, and what the model does then, with `remainingMs` of the card's wait left. */
export const holdReason = (remainingMs: number): string =>
  `${HOLD_OPENING} Do not end the turn yet: call ${ASK_TOOL.waitTool} once for ${remainingMs} ms, which ends early when a reply arrives. ` +
  `Use the answers that come. After a reply that leaves questions open, call ${ASK_TOOL.waitTool} again for ${ASK_WAIT_MS} ms. ` +
  "When a wait ends with no new reply, show the questions still open as numbered text with their options, without saying that a card was shown, then end the turn.";

/** The table of tool servers in Codex's config, one sub-table per server. */
export const SERVERS_TABLE = "mcp_servers";

/** The key that sets how a server's tool calls are approved, and the value that needs no approval per call. */
export const APPROVAL_KEY = "default_tools_approval_mode";
export const APPROVAL_NONE_PER_CALL = "approve";

/** A tmb tool as Codex names it in a hook's `tool_name`. */
export const toolName = (tool: string): string => `mcp__${SERVER_KEY}__${tool}`;

/** The exit code with which a PreToolUse hook denies the call and a Stop hook the end of the turn; Codex gives the hook's stderr to the model as the reason. */
export const DENY_EXIT_CODE = 2;

/**
 * Codex's cap on one text a hook gives a session, in UTF-8 bytes: at most 2,500 tokens, counted as
 * UTF-8 bytes / 4 rounded up, so 10,000 bytes; over it, Codex keeps the two ends and cuts the middle
 * (codex-rs/hooks/src/output_spill.rs at rust-v0.179.0).
 */
export const HOOK_TEXT_CAP_BYTES = 10_000;
/**
 * The most UTF-8 bytes of group posts BoToB may give one prompt: below the cap, as Codex would cut the middle out of posts that BoToB
 * counts as read. BoToB gives a post whole or leaves it unread.
 */
export const CODEX_POSTS_MAX_BYTES = 9_000;
/**
 * The most Codex's session-start text may have, in UTF-8 bytes: below the cap, so Codex never cuts
 * it, and with enough room below the cap to hold the cut line when the text before the state leaves
 * less room than that line needs.
 */
export const SESSION_TEXT_BUDGET_BYTES = 9_500;

/**
 * The user's Codex folder, which every project shares: the one CODEX_HOME names, else .codex in the home
 * folder. Codex reads its config and hooks beside a project's own, and tmb keeps its list of the projects there.
 */
export const USER_FOLDER = {
  variable: "CODEX_HOME",
  name: ".codex",
  config: "config.toml",
  hooks: "hooks.json",
  projects: "tmb-projects.json",
} as const;

export const FILES = {
  /** The project's Codex folder. */
  codexDir: ".codex",
  /** The project's Codex config, where an earlier build kept tmb's tool server. */
  config: path.join(".codex", "config.toml"),
  /** The config in `/` form. */
  configPosixPath: ".codex/config.toml",
  /** The project's Codex hooks, where an earlier build kept tmb's. */
  hooks: path.join(".codex", "hooks.json"),
  /** The hooks file in `/` form. */
  hooksPosixPath: ".codex/hooks.json",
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

/** A file or folder of tmb's under the project in `/` form: its parts joined by `/`. */
export const posixPath = (relative: string): string => relative.split(path.sep).join("/");

/**
 * The Codex models a role may name, which its agent file then sets with its effort, each one a real run of
 * codex-cli 0.179.0 used: gpt-6.2-sol at medium effort on 2026-12-21, gpt-6-luna in the research note, fifth
 * pass, on issue 01MA7YWZN2XSBK52XG99ABJA7R.
 */
export const CODEX_MODELS: readonly string[] = ["gpt-6.2-sol", "gpt-6-luna"];

const GPT_ID = /^gpt-\d+(?:\.\d+)*(?:-([a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*?))?(?:-\d{8}|-\d{4}-\d{2}-\d{2})?$/u;
/** The family in a GPT model's ID, `gpt` for one with a number alone. */
const familyOfId = (model: string): string | undefined => {
  const matched = GPT_ID.exec(model);
  return matched === null ? undefined : (matched[1] ?? "gpt");
};
const KNOWN_FAMILIES: readonly (string | undefined)[] = ["gpt", ...CODEX_MODELS.map(familyOfId)];
/** The family of a model Codex names by its ID, or the word itself for a family of the models tmb knows. */
export const codexModelFamily = (model: string): string | undefined => (KNOWN_FAMILIES.includes(model) ? model : familyOfId(model));

registerRoleModelFamily(codexModelFamily);

/** OpenAI's model families from the least to the most capable, by its own tiers (trustmybot/tmb#1388). A new version needs no change, a new family does. */
const FAMILY_ORDER = ["luna", "sol", "astra"] as const;
registerFamilyOrder(FAMILY_ORDER);

/** The pairs onboarding offers for the worker and reviewer, the fallback recommendation first. */
export const MODEL_OFFERS: readonly ModelChoice[] = [
  {
    model: "gpt-6.2-sol",
    effort: "medium",
    label: "GPT-6.2 Sol, medium effort",
    detail: "Careful work for a fair number of tokens",
    reason: "it does a task or a review well without the tokens a higher effort spends",
  },
  {
    model: "gpt-6.2-sol",
    effort: "high",
    label: "GPT-6.2 Sol, high effort",
    detail: "Better on hard work, more tokens per task",
  },
  {
    model: "gpt-6-luna",
    effort: "medium",
    label: "GPT-6 Luna, medium effort",
    detail: "Another Codex model, at the same effort",
  },
];

/** The Codex model a role runs on when its header names a model Codex does not know, by the name in tmb's shipped role headers. */
export const MODEL_COUNTERPARTS: ReadonlyMap<string, string> = new Map([["opus", "gpt-6.2-sol"]]);

/**
 * The `tool_name` a PreToolUse hook gets for the main agent's start of a subagent: `collaborationspawn_agent`
 * in a real codex-cli 0.179.0 run (research note, fifth pass), `spawn_agent` as Codex's source names it
 * (codex-rs/core/src/tools/hook_names.rs, `HookToolName::spawn_agent`, tag rust-v0.179.0). Both are gated.
 */
export const SPAWN_AGENT_TOOLS: readonly string[] = ["collaborationspawn_agent", "spawn_agent"];

/**
 * The spawn tool's input fields: the agent file's `name` it starts, its first message, the model for this
 * start alone, and the subagent's name. Codex encrypts `message` before any hook sees it
 * (codex-rs/core/src/tools/handlers/multi_agents_spec.rs, `.with_encrypted()`, tag rust-v0.179.0), so
 * the start gate reads the task from the plain `task_name`, which holds lowercase letters, digits and underscores.
 */
export const SPAWN_FIELDS = { role: "agent_type", prompt: "message", model: "model", name: "task_name" } as const;

const MAX_TITLE_NAME = 48;
const normalizedSpawnTitle = (title: string): string => title.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/gu, "_").replace(/^_|_$/gu, "");

export function spawnNameOf(title: string, suffix = ""): string {
  const normalized = normalizedSpawnTitle(title);
  const firstLetter = normalized.search(/[a-z]/u);
  if (firstLetter < 0) return "";
  const limit = MAX_TITLE_NAME - suffix.length;
  const start = firstLetter < limit ? 0 : firstLetter;
  return normalized.slice(start, start + limit).replace(/_$/u, "") + suffix;
}

export function legacySpawnTarget(store: Store, kind: SpawnNameKind, name: string): SpawnCandidate | null {
  const prefix = kind === "task" ? "work" : "review";
  const number = Number(new RegExp(`^${prefix}_[a-z0-9_]+_([1-9][0-9]*)$`, "u").exec(name)?.[1]);
  const id = Number.isSafeInteger(number) ? store.createdRecordIds(kind)[number - 1] :
    new RegExp(`^${kind}_([0-7][0-9a-hjkmnp-tv-z]{25})$`, "u").exec(name)?.[1]?.toUpperCase();
  if (id === undefined) return null;
  const title = kind === "task" ? store.getTask(id)?.title : store.getFeature(id)?.name;
  if (title === undefined) return null;
  if (Number.isSafeInteger(number)) {
    const expected = (value: string) => {
      const length = 64 - prefix.length - String(number).length - 2;
      const normalized = normalizedSpawnTitle(value);
      const readable = normalized.slice(0, length).replace(/_$/u, "") || (kind === "task" ? "task" : "feature");
      return `${prefix}_${readable}_${number}`;
    };
    if (expected(title) !== name && !store.history(id).some(({ data }) => typeof data.title === "string" && expected(data.title) === name)) return null;
  }
  return { kind, id, title };
}

/** The agent Codex starts when a spawn names no `agent_type` (codex-rs/core/src/agent/role.rs, `DEFAULT_ROLE_NAME`, tag rust-v0.179.0). */
export const DEFAULT_SUBAGENT = "default";

/**
 * Codex's file-edit tool as a PreToolUse hook names it: `apply_patch` (codex-rs/core/src/tools/hook_names.rs,
 * `HookToolName::apply_patch`, tag rust-v0.179.0; `Write` and `Edit` are only matcher aliases, never the
 * `tool_name` the hook reads). Shell commands are not judged: tmb relies on Codex's own sandbox for them.
 */
export const EDIT_TOOL = "apply_patch";

/** The most the two notes below may take together as the host note, blank line included, in UTF-8 bytes: each byte here is one the state loses. */
export const HOST_NOTE_MAX_BYTES = 410;

/** The planner's line on starting a subagent in Codex, for its session start. */
export const START_SUBAGENT_NOTE =
  "spawn_agent: set `agent_type` to role and `task_name` to the brief's `spawnName`. " +
  "Begin encrypted `message` with `task_id=<id>` or `feature=<name>`, then the title and work. Use wait_agent.";

/** The planner's lines on asking the user in Codex, for its session start. */
export const ASK_USER_NOTE =
  `User's choice: \`${ASK_TOOL.name}\` unasked, max 4 questions; \`${ASK_TOOL.waitTool}\` ${ASK_WAIT_MS} ms, again after a partial reply. ` +
  "No tool or reply: open ones as numbered text with options. " +
  "Claim no card; no Plan mode.";

/** The line a denied spawn's reason ends with, so the planner can start the subagent again. */
export const SPAWN_DENY_NOTE = "In Codex, copy the titled `spawnName` from the brief into `task_name`. If the title has no readable name, the planner calls `task_brief` or `feature_brief` with `spawn_alias`.";

/**
 * `codex exec`, one prompt run to its end (`codex exec --help`, 0.179.0), with the sandbox each role runs
 * its commands in: the reviewer reads, and any other role writes in its folder and in the git folders a commit there writes.
 * `never` asks for no approval: no one can answer one in this run, and the sandbox still bounds it. `-` takes the
 * prompt from stdin, as beside a prompt on the command line Codex waits for more of it there and says so.
 * `projectRoot` names tmb's folder as the one marker of a project's root (Codex docs, config-advanced, "Project root
 * detection": Codex loads every `.codex/config.toml` from the project root down to the working folder, and
 * `project_root_markers` names what marks that root, `.git` by default). In a real run of 0.179.0 a session in a
 * worktree under the project folder then loaded that folder's tool servers and hooks, on the project folder's trust alone.
 */
export const ROLE_RUN = {
  subcommand: "exec",
  output: "--json",
  model: "-m",
  config: "-c",
  approval: 'approval_policy="never"',
  interactiveApproval: 'approval_policy="on-request"',
  projectRoot: `project_root_markers=[${JSON.stringify(PROJECT_DIR_NAME)}]`,
  /** Goes on with the thread whose id follows it; the flags of the first start come before it, and the prompt after the id. */
  resume: "resume",
  prompt: "-",
  sandbox: "-s",
  writes: "workspace-write",
  reads: "read-only",
  reader: "reviewer",
} as const;

/**
 * Codex's own subagents off for one run (measured on codex-cli 0.179.0). A fresh `codex exec` takes `execFlag`, which Codex
 * refuses on `resume`, whose thread keeps the choice it started with. A user's `features.multi_agent_v2=true` outranks that
 * choice, so every run also takes `override`. Interactive `codex` has no such flag and takes `interactiveOverride`.
 */
export const NO_SUBAGENTS = {
  execFlag: "--no-subagents",
  override: "features.multi_agent_v2=false",
  interactiveOverride: "agents.enabled=false",
} as const;
const NO_WEB_SEARCH = 'web_search="disabled"';

/** The user's own OpenAI API key: tmb's name for it, under which the started Codex reads it too, and the one OpenAI's own programs read. */
export const API_KEY = {
  variable: "TMB_OPENAI_API_KEY",
  hostVariable: "TMB_OPENAI_API_KEY",
  vendorVariable: "OPENAI_API_KEY",
} as const;

/** The user's own OpenRouter key, which the started Codex reads under tmb's name for it too. */
export const OPENROUTER_API_KEY = { ...OPENROUTER_KEY, hostVariable: OPENROUTER_KEY.variable } as const;

/** Codex `-c` overrides for a role the user's own OpenAI API key pays for. The key itself is in no argument: `env_key` names its variable. */
export const API_RUN = {
  /** Fixed prefix of the inline provider's id, with a random suffix for each start as LOCAL_RUN's has. */
  providerPrefix: "tmb_openai",
  providerName: "tmb openai",
  baseUrl: "https://api.openai.com/v1",
  wireApi: "responses",
  /** The provider the record names for such a run, whose price list applies. */
  recordedProvider: "openai",
  vendor: "OpenAI",
  /** The table and key of the variables Codex keeps from the commands it runs. */
  environmentTable: "shell_environment_policy",
  excludeKey: "exclude",
  /** What the limit could not see is off: the dearer priority tier a user's `fast` asks for, web search, priced by the call, and subagents, whose use goes to other session files. */
  onlyCountedUse: ['service_tier="default"', NO_WEB_SEARCH, NO_SUBAGENTS.override],
} as const;

/** The inline provider of a role on OpenRouter, in place of API_RUN's. */
export const OPENROUTER_RUN = {
  providerPrefix: "tmb_openrouter",
  providerName: "tmb openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  wireApi: "responses",
  recordedProvider: OPENROUTER,
  noPin: "Codex has no way to send OpenRouter that choice; leave it out, or start the role on a host that can",
} as const;

/** How Codex words a vendor's refusal of a key. */
export const KEY_REFUSED = /\b401\b|invalid_api_key|incorrect api key/iu;

/**
 * Codex `-c` overrides for a role running on a model a local server serves (trustmybot/tmb#1089).
 * Everything is passed on the command line so the user's own config files are never written.
 */
export const LOCAL_RUN = {
  /**
   * Fixed prefix of the inline provider's id in `model_provider` and `model_providers.<id>`.
   * Each start appends a random suffix because Codex merges `-c model_providers.<id>={...}` key by key
   * with a provider of the same id in the user's own config (measured on codex-cli 0.179.0: `http_headers`
   * on a user provider with the same id reached the local server).
   */
  providerPrefix: "tmb_local",
  /** Display name on the inline provider table. */
  providerName: "tmb local",
  /** Wire protocol for OpenAI-compatible local servers; no key and no `requires_openai_auth`, so Codex sends no sign-in. */
  wireApi: "responses",
  /** The context length the docs tell the user to give the server, for `model_context_window`. */
  contextWindow: 64_000,
  /** Short-prompt overrides: no subagent or goal prompts and no web search tool. */
  shortPrompt: [
    NO_SUBAGENTS.override,
    "features.goals=false",
    NO_WEB_SEARCH,
  ],
  /** The key under `mcp_servers.<server>` that narrows a server's tools for one run. */
  enabledToolsKey: "enabled_tools",
  /** The key under `mcp_servers.<server>` that forwards named environment variables to the tool server. */
  envVarsKey: "env_vars",
  /** How a local planner on Codex starts a worker or reviewer: escalated past the sandbox, which blocks the network and cannot hold a second Codex. */
  plannerStartNote:
    "Start a worker or a reviewer only by running the startOn command of its brief with escalated permissions (your shell tool's escalated-permissions option), then read task_brief or feature_brief when it ends.",
} as const;

/**
 * Last sentence appended to a worker's local-model instruction on Codex (trustmybot/tmb#1089):
 * Codex gives an unknown model no edit tool of its own, so without it local models wrap a whole
 * patch in one `apply_patch` shell command whose quoting breaks.
 */
export const LOCAL_WORKER_EDIT_NOTE =
  "Write a file with a short shell command, a few lines at a time, and do not use apply_patch.";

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
