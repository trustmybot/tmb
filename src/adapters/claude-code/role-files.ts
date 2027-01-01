// Claude Code reads subagent definitions from the project's .claude/agents/<name>.md. tmb
// writes one file per subagent role, marks it as its own, and never touches an agent file
// it did not write, nor one of its own the Human edited since.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { CAPABILITIES, type Capability, type CommandPair, defaultPermissions, HandlerError, type HostAgentFile, type HostCommand, type ModelSource, inGitWorkTree, localRoleInstruction, localRoleTools, localSessionOf, OPERATIONS, resolveRoleModel, type RoleRun, servedCodeGraphToolNames, SESSION_MODEL, startOnCommandPrefix, type SubagentRole, toolsByToolCall, toolsOutOfReach } from "../../engine/index.ts";
import { isObject, type JsonObject, MarkedFiles, TmbMark } from "../common/index.ts";
import { ANTHROPIC_API_ORIGIN, API_RUN, OPENROUTER_RUN, CACHE_TTLS, CHECKSUM_LINE_PREFIX, FILES, HOST_COMMAND, HOST_ID, LOCAL_RUN, MARKERS, MODELS, pluginToolName, ROLE_RUN, SERVER_KEY, SKILL_EVAL } from "./host.ts";
import { SettingsFile } from "./settings.ts";
import { ToolServer } from "./tool-server.ts";

const ROLE_FILE_EXTENSION = ".md";

/**
 * Claude Code's own tools for each capability. A role is denied the tools of the capabilities
 * it lacks and tmb's tools it may not call, and keeps every other tool, so a project's own tools
 * and any new tool of the host reach it. Claude Code enforces the denial itself.
 */
export const CAPABILITY_TOOLS: Readonly<Record<Capability, readonly string[]>> = {
  "read-files": ["Read", "Glob", "Grep"],
  "edit-files": ["Edit", "Write", "NotebookEdit"],
  "run-commands": ["Bash"],
};

/**
 * How tmb's tool server is installed where Claude Code reads the agent file, which sets the names
 * Claude Code gives tmb's tools: the project's own server, private or from .mcp.json, a plugin's, or not known.
 */
export type ToolServerInstall = { readonly kind: "project" } | { readonly kind: "plugin"; readonly plugin: string } | { readonly kind: "unknown" };

/**
 * One tmb tool as Claude Code names it for the install. Not known, both forms: the project
 * server's, and the plugin form of the one plugin tmb is served by, skill_eval's.
 */
export function tmbToolNames(tool: string, install: ToolServerInstall): string[] {
  const project = `${SKILL_EVAL.projectToolPrefix}${tool}`;
  if (install.kind === "project") return [project];
  if (install.kind === "plugin") return [pluginToolName(install.plugin, SERVER_KEY, tool)];
  return [project, pluginToolName(SKILL_EVAL.pluginName, SERVER_KEY, tool)];
}

/**
 * The agent file's deny list: the host tools of every capability the role lacks, then tmb's tools
 * the role may never call, by the permissions it holds (its defaults when the role carries none), so
 * Claude Code leaves them out of the subagent's tool list. tmb's call-time gate still decides
 * every call, a tool whose permission depends on its input included.
 */
export function roleDeniedTools(role: SubagentRole, install: ToolServerInstall = { kind: "unknown" }): string[] {
  const hostTools = CAPABILITIES.filter((capability) => !role.capabilities.includes(capability)).flatMap((capability) => CAPABILITY_TOOLS[capability]);
  const permissions = new Set(role.permissions ?? defaultPermissions(role.name));
  const tmbTools = toolsOutOfReach(permissions).flatMap((tool) => tmbToolNames(tool, install));
  return [...hostTools, ...tmbTools];
}

/** tmb's mark on Claude Code's files: the marker opens the frontmatter, right after its `---`, and the checksum line follows it. Role files and skill files share it. */
export const TMB_MARK = new TmbMark({ opening: ["---"], current: MARKERS.current, earlier: MARKERS.earlier, checksumPrefix: CHECKSUM_LINE_PREFIX });

/** Whether tmb wrote the file: its frontmatter opens with tmb's marker or an earlier one, with or without a checksum after it. Role files and skill files share it. */
export function isTmbFile(file: string): boolean {
  return TMB_MARK.isOurs(file);
}

/** A file's text as tmb writes it, `---` and the marker first: its checksum line inserted right after the marker. */
export function withTmbChecksum(text: string): string {
  return TMB_MARK.withChecksum(text);
}

/**
 * Whether a file of tmb's was edited since tmb wrote it: it carries a checksum line its text does not match,
 * or it opens with this build's marker, which tmb always writes with a checksum line, and has none.
 * A file under an earlier build's marker with no checksum line was written before checksums, and counts as
 * unchanged, so an update replaces it once. Role files and skill files share it.
 */
export function isEditedTmbFile(file: string): boolean {
  return TMB_MARK.isEdited(file);
}

/**
 * Where Claude Code can make a subagent's worktree: it cuts one only from a git work tree, so a
 * workspace folder that holds repos and is none gets no worktree from it (trustmybot/tmb#463).
 */
export type RoleFileOptions = {
  readonly hostWorktree: boolean;
  /** How tmb's tool server is installed, for the names of the tmb tools denied; absent, not known. */
  readonly toolServer?: ToolServerInstall;
};

/**
 * What of the role the agent file leaves out because Claude Code does not take it, one line each.
 * Claude Code reads every field of a role's header (code.claude.com/docs/en/sub-agents); a cache time
 * it does not offer is the one value it cannot take.
 */
export function roleFileLimits(role: SubagentRole): string[] {
  if (role.cacheTtl === undefined || CACHE_TTLS.includes(role.cacheTtl)) return [];
  return [`The ${role.name} role's cache time ${role.cacheTtl} is not written: Claude Code takes ${CACHE_TTLS.join(" or ")}, so it keeps its own.`];
}

/**
 * The role as a Claude Code agent file. Values are JSON strings, which YAML reads as quoted
 * scalars; the deny list is one comma-separated string, the form Claude Code documents, and
 * a role that lacks no capability has none. Skills are a JSON list, which YAML reads as a list,
 * and the cache time sits in the `experimental` map, as Claude Code documents. A role on the
 * session's model gets `inherit` and no effort, so it runs on the session's model and effort.
 */
export function roleFileText(role: SubagentRole, options: RoleFileOptions = { hostWorktree: true }): string {
  const lines = ["---", MARKERS.current, `name: ${JSON.stringify(role.name)}`, `description: ${JSON.stringify(role.description)}`];
  const denied = roleDeniedTools(role, options.toolServer);
  if (denied.length > 0) lines.push(`disallowedTools: ${JSON.stringify(denied.join(", "))}`);
  // Claude Code makes the worktree the role's working folder and keeps its edits there; tmb adopts it as the task's.
  // Where it cannot make one, the start would fail, so the role starts without and works in the worktree tmb cut.
  if (role.ownWorktree && options.hostWorktree) lines.push(`isolation: "worktree"`);
  const onSession = role.model === SESSION_MODEL;
  if (role.model) lines.push(`model: ${JSON.stringify(onSession ? MODELS.inherit : role.model)}`);
  if (role.effort && !onSession) lines.push(`effort: ${JSON.stringify(role.effort)}`);
  if (role.skills !== undefined && role.skills.length > 0) lines.push(`skills: ${JSON.stringify(role.skills)}`);
  if (role.maxTurns !== undefined) lines.push(`maxTurns: ${role.maxTurns}`);
  if (role.cacheTtl !== undefined && CACHE_TTLS.includes(role.cacheTtl)) lines.push("experimental:", `  cacheTtl: ${JSON.stringify(role.cacheTtl)}`);
  lines.push("---", "", role.prompt.trimEnd(), "");
  return withTmbChecksum(lines.join("\n"));
}

/** The model and effort the role's command names; the session's pair, neither. */
export function commandPair(role: RoleRun): CommandPair {
  if (role.model === SESSION_MODEL) return {};
  return { ...(role.model ? { model: role.model } : {}), ...(role.effort ? { effort: role.effort } : {}) };
}

function sameFolder(a: string, b: string): boolean {
  if (path.resolve(a) === path.resolve(b)) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function toolServerEntry(toolServer: ToolServer, projectDir: string): JsonObject | null {
  try {
    return toolServer.entry(projectDir);
  } catch {
    return null;
  }
}

/** The folder, hooks and tool server of a workspace for a role that runs outside it, with `inline` in the same `--settings`, as Claude Code takes one. */
function workspaceContextFlags(projectDir: string, settings: SettingsFile, toolServer: ToolServer, inline: JsonObject): string[] {
  const hooks = settings.tmbHooks(projectDir);
  const flags: string[] = [ROLE_RUN.addFolder, projectDir, ...settingsFlags({ ...(hooks === null ? {} : { hooks }), ...inline })];
  const entry = toolServerEntry(toolServer, projectDir);
  if (entry !== null) flags.push(ROLE_RUN.mcpConfig, JSON.stringify({ mcpServers: { [SERVER_KEY]: entry } }));
  return flags;
}

function settingsFlags(inline: JsonObject): string[] {
  return Object.keys(inline).length === 0 ? [] : [ROLE_RUN.settings, JSON.stringify(inline)];
}

/** Inline settings that turn off the settings files' own ways to sign in: the key helpers, and `names` of their `env`. */
function signInsBlanked(names: readonly string[], env: Readonly<Record<string, string>>): JsonObject {
  return { apiKeyHelper: "", customHeadersHelper: "", env: { ...Object.fromEntries(names.map((name) => [name, ""])), ...env } };
}

/**
 * Claude Code's own built-in tools for a role running on a local model: a short list keeps a small
 * model fast and focused (Read; Edit and Write; Bash).
 */
const LOCAL_CAPABILITY_TOOLS: Readonly<Record<Capability, readonly string[]>> = {
  "read-files": ["Read"],
  "edit-files": ["Edit", "Write"],
  "run-commands": ["Bash"],
};

function localBuiltInTools(capabilities: readonly Capability[] = []): string[] {
  return CAPABILITIES.filter((capability) => capabilities.includes(capability)).flatMap((capability) => LOCAL_CAPABILITY_TOOLS[capability]);
}

function localDisallowedTmbTools(role: RoleRun): string[] {
  const allTools = [...Object.keys(OPERATIONS), ...servedCodeGraphToolNames()];
  const permissions = new Set(role.permissions ?? defaultPermissions(role.name));
  const outOfReach = new Set(toolsOutOfReach(permissions));
  const needed = localRoleTools(role.name, true);
  const keep = needed === undefined ? null : new Set(needed);
  return allTools
    .filter((tool) => outOfReach.has(tool) || (keep !== null && !keep.has(tool)))
    .flatMap((tool) => tmbToolNames(tool, { kind: "project" }));
}

const localModelEnvironment = (server: string): Record<string, string> => ({
  ANTHROPIC_BASE_URL: server,
  ANTHROPIC_AUTH_TOKEN: LOCAL_RUN.authToken,
  ANTHROPIC_API_KEY: "",
  CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(LOCAL_RUN.autoCompactWindow),
  CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: String(LOCAL_RUN.autoCompactPct),
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(LOCAL_RUN.maxOutputTokens),
});

function inheritedLocalOverrides(env: NodeJS.ProcessEnv): Record<string, undefined> | undefined {
  const session = localSessionOf(env);
  if (session === undefined || env.ANTHROPIC_BASE_URL !== session.server || env.ANTHROPIC_AUTH_TOKEN !== LOCAL_RUN.authToken) return undefined;
  const planner: Record<string, string> = { ...localModelEnvironment(session.server), [LOCAL_RUN.simpleSystemPromptVar]: "1" };
  const inherited = Object.keys(planner).filter((name) => env[name] === planner[name]);
  const blanked = LOCAL_RUN.unsetEnv.filter((name) => env[name] === "");
  return Object.fromEntries([...inherited, ...blanked].map((name) => [name, undefined]));
}

/** Shared environment, inline settings, MCP entry, disallowed tools and instruction for a Claude Code run on a local model server. */
function localSetup(
  role: RoleRun & { readonly server: string },
  workspaceOutside: boolean,
  projectDir: string | undefined,
  settings: SettingsFile,
  toolServer: ToolServer,
  extraEnv: Readonly<Record<string, string>> = {},
) {
  const localEnv = { ...localModelEnvironment(role.server), ...extraEnv };
  const env: Record<string, string | undefined> = {
    ...Object.fromEntries(LOCAL_RUN.unsetEnv.map((name) => [name, undefined])),
    ...localEnv,
  };
  const hooks = workspaceOutside && projectDir !== undefined ? settings.tmbHooks(projectDir) : null;
  const inlineSettings: Record<string, unknown> = {
    ...(hooks === null ? {} : { hooks }),
    ...(role.model === undefined ? {} : { modelOverrides: { [LOCAL_RUN.model]: role.model } }),
    ...signInsBlanked(LOCAL_RUN.unsetEnv, localEnv),
  };
  const entry = projectDir === undefined ? null : toolServerEntry(toolServer, projectDir);
  const disallowed = localDisallowedTmbTools(role);
  const instruction = localRoleInstruction(
    role.name,
    (tool) => tmbToolNames(tool, { kind: "project" })[0]!,
    role.name === "planner" ? LOCAL_RUN.plannerStartNote : undefined,
    true,
    role.name === "planner" ? toolsByToolCall(projectDir) : [],
  );
  return { env, inlineSettings, entry, disallowed, instruction };
}

const turnLimitFlags = ({ maxTurns }: RoleRun): string[] => (maxTurns === undefined ? [] : [ROLE_RUN.maxTurns, String(maxTurns)]);
const resumeFlags = (hostSessionId: string | undefined): string[] => (hostSessionId === undefined ? [] : [ROLE_RUN.resume, hostSessionId]);

function localRoleCommand(
  role: RoleRun & { readonly server: string },
  prompt: string,
  workspaceOutside: boolean,
  projectDir: string | undefined,
  settings: SettingsFile,
  toolServer: ToolServer,
  resumes?: string,
): HostCommand {
  const { env, inlineSettings, entry, disallowed, instruction } = localSetup(role, workspaceOutside, projectDir, settings, toolServer);
  const builtInTools = localBuiltInTools(role.capabilities);
  const localPrompt = resumes === undefined ? `${prompt}\n\n${instruction}` : prompt;

  // List flags (--add-dir, --mcp-config, --tools, --disallowedTools, --allowedTools) take every
  // word after them, so each is separated by a non-list flag and --allowedTools stays last.
  const argv = [
    HOST_COMMAND,
    ROLE_RUN.print,
    localPrompt,
    ...resumeFlags(resumes),
    ROLE_RUN.agent,
    role.name,
    ROLE_RUN.model,
    LOCAL_RUN.model,
    ...(role.effort === undefined ? [] : [ROLE_RUN.effort, role.effort]),
    ...turnLimitFlags(role),
    ...(workspaceOutside && projectDir !== undefined ? [ROLE_RUN.addFolder, projectDir] : []),
    ROLE_RUN.settings,
    JSON.stringify(inlineSettings),
    ...(entry === null ? [] : [ROLE_RUN.mcpConfig, JSON.stringify({ mcpServers: { [SERVER_KEY]: entry } })]),
    ROLE_RUN.strictMcpConfig,
    ROLE_RUN.tools,
    builtInTools.join(","),
    ROLE_RUN.disableSlashCommands,
    ...(disallowed.length === 0 ? [] : [ROLE_RUN.disallowedTools, disallowed.join(",")]),
    ...ROLE_RUN.output,
    ...ROLE_RUN.permissions,
  ];
  return { argv, env, unsetEnvPrefixes: LOCAL_RUN.unsetEnvPrefixes };
}

/**
 * Interactive `claude` for a local planner session (trustmybot/tmb#1117): shares the local server
 * environment, credential scrubbing, `modelOverrides` and strict MCP wiring of `localRoleCommand`,
 * adds `CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT=1` and `--append-system-prompt`, keeps `Skill` beside
 * `Read,Edit,Write,Bash`, starts in `manual` permission mode with `--allowedTools` pre-allowing
 * tmb's own tools and the session's `role start` command, and leaves out `-p`, `--agent`, output
 * format and `--disable-slash-commands`.
 */
export function interactiveCommand(
  role: RoleRun,
  prompt: string,
  _folder?: string,
  projectDir?: string,
  parts: { settings?: SettingsFile; toolServer?: ToolServer } = {},
): HostCommand {
  if (role.server === undefined) throw new Error("interactiveCommand requires a local server");
  const toolServer = parts.toolServer ?? new ToolServer();
  const { env, inlineSettings, entry, disallowed, instruction } = localSetup(
    role as RoleRun & { readonly server: string },
    false,
    projectDir,
    parts.settings ?? new SettingsFile(),
    toolServer,
    { [LOCAL_RUN.simpleSystemPromptVar]: "1" },
  );
  const wired = projectDir === undefined ? null : toolServer.wiredCommand(projectDir);
  const allowedTools = [...LOCAL_RUN.plannerAllowedTools, `Bash(${startOnCommandPrefix(wired ?? undefined)} *)`];
  // List flags (--mcp-config, --tools, --disallowedTools, --allowedTools) are separated by non-list
  // flags, with --allowedTools last before `-- <prompt>` so the prompt is never read as an option or
  // an allowed tool. Claude Code 2.1.353 still matches a single-word operand after `--` against its
  // subcommands (e.g. `mcp`), so a one-word prompt carries a trailing newline.
  const trimmed = prompt.trim();
  const openingPrompt = trimmed === "" ? [] : ["--", /\s/.test(trimmed) ? prompt : `${trimmed}\n`];
  const argv = [
    HOST_COMMAND,
    ROLE_RUN.model,
    LOCAL_RUN.model,
    ...(role.effort === undefined ? [] : [ROLE_RUN.effort, role.effort]),
    ROLE_RUN.settings,
    JSON.stringify(inlineSettings),
    ...(entry === null ? [] : [ROLE_RUN.mcpConfig, JSON.stringify({ mcpServers: { [SERVER_KEY]: entry } })]),
    ROLE_RUN.strictMcpConfig,
    ROLE_RUN.tools,
    LOCAL_RUN.plannerBuiltInTools.join(","),
    ROLE_RUN.appendSystemPrompt,
    instruction,
    ...(disallowed.length === 0 ? [] : [ROLE_RUN.disallowedTools, disallowed.join(",")]),
    ROLE_RUN.permissionMode,
    LOCAL_RUN.plannerPermissionMode,
    ROLE_RUN.allowedTools,
    ...allowedTools,
    ...openingPrompt,
  ];
  return { argv, env, unsetEnvPrefixes: LOCAL_RUN.unsetEnvPrefixes };
}

/** The environment of a run on OpenRouter, but for its key. */
function openRouterEnvironment({ model, servedBy, quantization }: RoleRun): Record<string, string> {
  const pin = { ...(servedBy === undefined ? {} : { only: [servedBy] }), ...(quantization === undefined ? {} : { quantizations: [quantization] }) };
  return {
    ...API_RUN.env,
    ANTHROPIC_BASE_URL: OPENROUTER_RUN.baseUrl,
    ANTHROPIC_API_KEY: "",
    ...Object.fromEntries(OPENROUTER_RUN.modelEnv.map((name) => [name, model!])),
    ...(Object.keys(pin).length === 0 ? {} : { [OPENROUTER_RUN.extraBodyVar]: JSON.stringify({ provider: pin }) }),
  };
}

/**
 * `claude -p` as the role, telling its run as JSON lines, on its model and effort; the session's pair
 * names neither, so Claude Code picks its own. In a workspace folder in no git work tree, a role running
 * in another folder (such as a repo's worktree) gets the project folder's agents and skills via `--add-dir`,
 * tmb's own hooks via `--settings`, and tmb's tool server via `--mcp-config`. When `role.server` is set,
 * the command points Claude Code at that local server with a short tool list, scrubbed credentials, and
 * the role's local instruction after a blank line on the prompt. When `role.billing` is set, the run is paid by
 * the API key its starter puts in the process's environment, up to `role.maxUsd`, and takes no other sign-in. When `role.provider` is set that key is OpenRouter's, which serves every model
 * of the run, and no limit goes on the command, as Claude Code's own estimate of the cost there is far off.
 * The role's turn limit goes on the command, since Claude Code does not hold an agent file's `maxTurns` for `--agent`.
 * A pair checked against the role's range loses the variables that would put another in its place.
 * With `parts.resumes`, `prompt` is the next turn of that session, which holds the local instruction already.
 */
export function roleCommand(
  role: RoleRun,
  prompt: string,
  folder?: string,
  projectDir?: string,
  parts: { settings?: SettingsFile; toolServer?: ToolServer; resumes?: string } = {},
): HostCommand {
  const workspaceOutside = projectDir !== undefined && folder !== undefined && !sameFolder(folder, projectDir) && !inGitWorkTree(projectDir);
  if (role.server !== undefined) {
    return localRoleCommand(
      role as RoleRun & { readonly server: string },
      prompt,
      workspaceOutside,
      projectDir,
      parts.settings ?? new SettingsFile(),
      parts.toolServer ?? new ToolServer(),
      parts.resumes,
    );
  }
  if (role.configuredModel && !role.resolvedModel && role.model !== undefined && role.model !== SESSION_MODEL) {
    const selection = resolveRoleModel(HOST_ID, { model: role.model, ...(role.effort === undefined ? {} : { effort: role.effort }) }, {
      projectDir: projectDir ?? folder ?? process.cwd(),
      ...(folder === undefined ? {} : { folder }),
      ...(role.billing === undefined ? {} : { billing: role.billing }),
    });
    if ("error" in selection) throw new HandlerError("refused", selection.error);
    role = { ...role, ...selection.pair, resolvedModel: true };
  }
  const { model, effort } = commandPair(role);
  const onApi = role.billing !== undefined;
  const rangeEnv = role.inRange ? Object.fromEntries(MODELS.overridingEnv.map((name) => [name, undefined])) : {};
  const onOpenRouter = role.provider !== undefined;
  const apiEnv = onOpenRouter ? openRouterEnvironment(role) : API_RUN.env;
  const inline = onApi ? signInsBlanked([...LOCAL_RUN.unsetEnv, ...(onOpenRouter ? OPENROUTER_RUN : API_RUN).blankedEnv], apiEnv) : {};
  const contextFlags = workspaceOutside
    ? workspaceContextFlags(projectDir, parts.settings ?? new SettingsFile(), parts.toolServer ?? new ToolServer(), inline)
    : settingsFlags(inline);
  const argv = [
    HOST_COMMAND,
    ROLE_RUN.print,
    prompt,
    ...resumeFlags(parts.resumes),
    ROLE_RUN.agent,
    role.name,
    ...(model === undefined ? [] : [ROLE_RUN.model, model]),
    ...(effort === undefined ? [] : [ROLE_RUN.effort, effort]),
    ...(role.maxUsd === undefined || onOpenRouter ? [] : [ROLE_RUN.maxBudget, String(role.maxUsd)]),
    ...turnLimitFlags(role),
    ...contextFlags,
    ...ROLE_RUN.output,
    ...ROLE_RUN.permissions,
    ...(onApi ? [API_RUN.editRule] : []),
  ];
  if (!onApi) {
    const env = { ...inheritedLocalOverrides(process.env), ...rangeEnv };
    return Object.keys(env).length === 0 ? { argv } : { argv, env };
  }
  return { argv, env: { ...Object.fromEntries(LOCAL_RUN.unsetEnv.map((name) => [name, undefined])), ...rangeEnv, ...apiEnv }, unsetEnvPrefixes: LOCAL_RUN.unsetEnvPrefixes };
}

/** tmb's agent files in the project's .claude/agents. */
export class RoleFiles extends MarkedFiles<SubagentRole> {
  constructor(private readonly toolServer: ToolServer = new ToolServer()) {
    super("role");
  }

  dir(projectDir: string): string {
    return path.join(projectDir, FILES.agentsDir);
  }

  filePath(projectDir: string, roleName: string): string {
    return path.join(this.dir(projectDir), `${roleName}${ROLE_FILE_EXTENSION}`);
  }

  /** Every agent file in .claude/agents, whoever wrote it, sorted: the role its name gives, its path, and whether tmb's mark opens it. */
  agentFiles(projectDir: string): HostAgentFile[] {
    const dir = this.dir(projectDir);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(ROLE_FILE_EXTENSION))
      .map((entry) => entry.name)
      .sort()
      .map((name) => {
        const file = path.join(dir, name);
        return { name: name.slice(0, -ROLE_FILE_EXTENSION.length), file, tmb: isTmbFile(file) };
      });
  }

  /** Whether Claude Code can make a role's worktree in the project, and how tmb's server is installed there, as its agent files are written for. */
  options(projectDir: string): RoleFileOptions {
    return { hostWorktree: inGitWorkTree(projectDir), toolServer: this.install(projectDir) };
  }

  /**
   * The project server when tmb's is registered for the project; otherwise not known, as before
   * init registers it, or when a file it may be in cannot be read, so both forms are denied.
   */
  install(projectDir: string): ToolServerInstall {
    try {
      return this.toolServer.entry(projectDir) === null ? { kind: "unknown" } : { kind: "project" };
    } catch {
      return { kind: "unknown" };
    }
  }

  /** Writes the roles as setup does, then says what of each role Claude Code could not take. */
  override setUp(projectDir: string, roles: readonly SubagentRole[]): string[] {
    return [...super.setUp(projectDir, roles), ...roles.flatMap(roleFileLimits)];
  }

  protected override textOf(projectDir: string): (role: SubagentRole) => string {
    const options = this.options(projectDir);
    return (role) => roleFileText(role, options);
  }

  protected override isOurs(file: string): boolean {
    return isTmbFile(file);
  }

  protected override isEdited(file: string): boolean {
    return isEditedTmbFile(file);
  }

  protected override ownedFiles(projectDir: string, only: (file: string) => boolean): string[] {
    const dir = this.dir(projectDir);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((entry) => entry.isFile() && entry.name.endsWith(ROLE_FILE_EXTENSION))
      .map((entry) => path.join(dir, entry.name))
      .filter((file) => only(file) && isTmbFile(file));
  }
}

export function nativeModelPair({ projectDir, folder }: ModelSource, role: string): CommandPair | undefined {
  const files = new RoleFiles();
  const own = folder === undefined ? undefined : files.filePath(folder, role);
  const file = own !== undefined && existsSync(own) ? own : files.filePath(projectDir, role);
  try {
    const text = readFileSync(file, "utf8");
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text)?.[1];
    if (frontmatter === undefined) return undefined;
    const data: unknown = Bun.YAML.parse(frontmatter);
    if (!isObject(data) || data.name !== role) return undefined;
    return { ...(typeof data.model === "string" && data.model !== MODELS.inherit ? { model: data.model } : {}), ...(typeof data.effort === "string" ? { effort: data.effort } : {}) };
  } catch {
    return undefined;
  }
}

/** Whether a base address leads to another server than Anthropic's own API, which the Claude desktop app names to every command it runs. */
function isGateway(address: string | undefined): boolean {
  if (address === undefined || address.trim() === "") return false;
  const url = URL.parse(address.trim());
  return url === null || url.origin !== ANTHROPIC_API_ORIGIN;
}

/** The model an alias stands for: the ID the user's settings map it to, else the alias itself, which Claude Code resolves; behind another provider only Claude Code can tell to what. */
export function claudeAlias(model: string, source: ModelSource): { model: string; unverified?: true } | undefined {
  if (!MODELS.aliases.some((alias) => alias === model)) return undefined;
  if (source.billing === "api") return { model };
  const settings = new SettingsFile().modelEnvironment(source);
  const env = { ...process.env, ...inheritedLocalOverrides(process.env) };
  const variable = (name: string): string | undefined => settings[name] ?? env[name];
  const selected = variable(`ANTHROPIC_DEFAULT_${model.toUpperCase()}_MODEL`)?.trim();
  if (selected && selected !== model) return { model: selected };
  const elsewhere = ["ANTHROPIC_BASE_URL", "CLAUDE_CODE_API_BASE_URL"].some((name) => isGateway(variable(name))) ||
    ["BEDROCK", "VERTEX", "FOUNDRY", "GATEWAY", "ANTHROPIC_AWS", "ANTHROPIC_GOOGLE_CLOUD"].some((provider) => variable(`CLAUDE_CODE_USE_${provider}`) === "1");
  return elsewhere ? { model, unverified: true } : { model };
}
