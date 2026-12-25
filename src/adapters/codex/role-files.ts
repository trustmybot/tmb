// Codex reads subagent definitions from the project's .codex/agents/<name>.toml, and knows an agent by
// the file's `name` key. tmb writes one file per subagent role, named and keyed by the role's name, marks
// it as its own with a TOML comment, and never touches an agent file it did not write, nor one of its own
// the Human edited since. An agent file cannot set the sandbox, the approval policy or the tool servers:
// those come from the parent session, so the role's capabilities are not written.
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { type CommandPair, type HostAgentFile, type HostCommand, LOCAL_ROLE_TOOLS, LOCAL_SESSION_VARIABLES, localRoleInstruction, ROLE_START_VARIABLES, type RoleRun, type SubagentRole } from "../../engine/index.ts";
import { isObject, type JsonObject, MarkedFiles, TmbMark } from "../common/index.ts";
import { CodexConfigFile, type ConfigTable, tomlString } from "./config-toml.ts";
import { foldersRead, outsideProjectWarning, projectRootOverride } from "./project-hooks.ts";
import { commitRootsOverride } from "./sandbox.ts";
import { resolved, UserWideWiring } from "./user-wide.ts";
import { AGENT_KEYS, CHECKSUM_LINE_PREFIX, CODEX_MODELS, FILES, HOST_COMMAND, LOCAL_RUN, LOCAL_WORKER_EDIT_NOTE, MARKERS, MODEL_COUNTERPARTS, PROJECT_TRUST, ROLE_RUN, SERVER_KEY, SERVERS_TABLE, toolName } from "./host.ts";

/** tmb's mark on Codex's agent files: the marker is the file's first line, a TOML comment, and the checksum line follows it. */
export const AGENT_FILE_MARK = new TmbMark({ opening: [], current: MARKERS.current, earlier: MARKERS.earlier, checksumPrefix: CHECKSUM_LINE_PREFIX });

/** The model the role's agent file names: the role's when it is one of `codexModels`, else its Codex counterpart; undefined, the session's word included, runs it on the parent session's model. */
export function agentModel(role: RoleRun, codexModels: readonly string[] = CODEX_MODELS): string | undefined {
  if (role.model === undefined) return undefined;
  return codexModels.includes(role.model) ? role.model : MODEL_COUNTERPARTS.get(role.model);
}

/**
 * A TOML multi-line basic string: the text between `"""` lines, with backslashes, quotes and control
 * characters but the newline and the tab escaped, so no `"""` in the text ends it early.
 */
function tomlMultiline(text: string): string {
  const escaped = text.replace(/[\\"\u0000-\u0008\u000b-\u001f\u007f]/g, (char) => {
    if (char === "\\") return "\\\\";
    if (char === '"') return '\\"';
    return `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
  });
  return `"""\n${escaped}"""`;
}

/**
 * The role as a Codex agent file: the marker and the checksum, then `name`, `description`, the model and
 * its effort only when agentModel gives one, then `developer_instructions`, the role's prompt.
 */
export function agentFileText(role: SubagentRole, codexModels: readonly string[] = CODEX_MODELS): string {
  const lines = [...AGENT_FILE_MARK.head, `${AGENT_KEYS.name} = ${tomlString(role.name)}`, `${AGENT_KEYS.description} = ${tomlString(role.description)}`];
  const model = agentModel(role, codexModels);
  if (model !== undefined) {
    lines.push(`${AGENT_KEYS.model} = ${tomlString(model)}`);
    if (role.effort !== undefined && role.effort.trim() !== "") lines.push(`${AGENT_KEYS.effort} = ${tomlString(role.effort)}`);
  }
  lines.push(`${AGENT_KEYS.instructions} = ${tomlMultiline(`${role.prompt.trimEnd()}\n`)}`, "");
  return AGENT_FILE_MARK.withChecksum(lines.join("\n"));
}

/** The model and effort the role's command names; with no model Codex knows, neither. */
export function commandPair(role: RoleRun): CommandPair {
  const model = agentModel(role);
  const effort = role.effort?.trim();
  return model === undefined ? {} : { model, ...(effort ? { effort } : {}) };
}

/** Whether a config file Codex will read for this run registers tmb's tool server: the user's own, or a project's that Codex loads here. */
function tmbServerLoaded(userConfig: ConfigTable, folder: string, projectDir: string | undefined, projectRoot: string | null): boolean {
  if (userConfig.registers()) return true;
  const projectConfig = new CodexConfigFile();
  if (projectRoot !== null && projectDir !== undefined && projectConfig.registers(projectDir)) return true;
  return foldersRead(folder).some((dir) => projectConfig.registers(dir));
}

/** The `env_vars` strings already listed on `mcp_servers.tmb` in a config Codex reads for this run, in load order. */
function tmbServerEnvVars(userConfig: ConfigTable, folder: string, projectDir: string | undefined, projectRoot: string | null): string[] {
  const projectConfig = new CodexConfigFile();
  const configs: JsonObject[] = [userConfig.settings()];
  if (projectRoot !== null && projectDir !== undefined) configs.push(projectConfig.settings(projectDir));
  for (const dir of foldersRead(folder)) configs.push(projectConfig.settings(dir));
  const vars: string[] = [];
  for (const config of configs) {
    const servers = config[SERVERS_TABLE];
    if (!isObject(servers)) continue;
    const entry = servers[SERVER_KEY];
    if (!isObject(entry) || !Array.isArray(entry[LOCAL_RUN.envVarsKey])) continue;
    for (const name of entry[LOCAL_RUN.envVarsKey] as unknown[]) {
      if (typeof name === "string" && name !== "") vars.push(name);
    }
  }
  return vars;
}

/** `-c` overrides that point Codex at a local server with a short prompt and no sign-in. */
function localOverrides(
  role: RoleRun & { readonly server: string },
  userConfig: ConfigTable,
  folder: string,
  projectDir: string | undefined,
  projectRoot: string | null,
  envVars: readonly string[] = [],
): string[] {
  const base = role.server.replace(/\/+$/, "");
  const providerId = `${LOCAL_RUN.providerPrefix}_${randomBytes(8).toString("hex")}`;
  const provider = `{name=${tomlString(LOCAL_RUN.providerName)},base_url=${tomlString(`${base}/v1`)},wire_api=${tomlString(LOCAL_RUN.wireApi)}}`;
  const overrides: string[] = [
    `model_provider=${tomlString(providerId)}`,
    `model_providers.${providerId}=${provider}`,
    ...LOCAL_RUN.shortPrompt,
    `model_context_window=${LOCAL_RUN.contextWindow}`,
  ];
  const loaded = tmbServerLoaded(userConfig, folder, projectDir, projectRoot);
  const tools = LOCAL_ROLE_TOOLS[role.name];
  if (tools !== undefined && loaded) {
    overrides.push(`${SERVERS_TABLE}.${SERVER_KEY}.${LOCAL_RUN.enabledToolsKey}=[${tools.map(tomlString).join(",")}]`);
  }
  if (envVars.length > 0 && loaded) {
    const merged = [...new Set([...tmbServerEnvVars(userConfig, folder, projectDir, projectRoot), ...envVars])];
    overrides.push(`${SERVERS_TABLE}.${SERVER_KEY}.${LOCAL_RUN.envVarsKey}=[${merged.map(tomlString).join(",")}]`);
  }
  return overrides.flatMap((override) => [ROLE_RUN.config, override]);
}

/** Whether Codex's user config trusts `dir` (or its nearest ancestor listed under `[projects]`) to load `.codex/config.toml`. */
function isProjectTrusted(userSettings: JsonObject, dir: string): boolean {
  const projects = userSettings[PROJECT_TRUST.table];
  if (!isObject(projects)) return false;
  const levels = new Map<string, string>();
  for (const [key, entry] of Object.entries(projects)) {
    if (isObject(entry) && typeof entry[PROJECT_TRUST.levelKey] === "string") {
      levels.set(resolved(key), entry[PROJECT_TRUST.levelKey] as string);
    }
  }
  for (let current = resolved(dir); ; current = path.dirname(current)) {
    const level = levels.get(current);
    if (level !== undefined) return level === PROJECT_TRUST.trusted;
    if (path.dirname(current) === current) return false;
  }
}

/** The `developer_instructions` Codex would load for `folder`: a trusted project's own when it has one, else the user's. */
function effectiveDeveloperInstructions(
  userSettings: JsonObject,
  folder: string,
  projectDir: string | undefined,
  projectRoot: string | null,
): string | undefined {
  const userInstruction = userSettings[AGENT_KEYS.instructions];
  let effective: string | undefined = typeof userInstruction === "string" ? userInstruction : undefined;
  const projectConfig = new CodexConfigFile();
  const configs: JsonObject[] = [];
  if (projectRoot !== null && projectDir !== undefined && isProjectTrusted(userSettings, projectDir)) {
    configs.push(projectConfig.settings(projectDir));
  }
  if (isProjectTrusted(userSettings, folder)) {
    for (const dir of [...foldersRead(folder)].reverse()) configs.push(projectConfig.settings(dir));
  }
  for (const config of configs) {
    const value = config[AGENT_KEYS.instructions];
    if (typeof value === "string") effective = value;
  }
  return effective;
}

/** `-c developer_instructions=<TOML string>`, joined after the value Codex would use for this folder when it has one. */
function developerInstructionsOverride(
  userSettings: JsonObject,
  folder: string,
  projectDir: string | undefined,
  projectRoot: string | null,
  instruction: string,
): string {
  const existing = effectiveDeveloperInstructions(userSettings, folder, projectDir, projectRoot);
  const combined = typeof existing === "string" && existing.trim() !== "" ? `${existing.trimEnd()}\n\n${instruction}` : instruction;
  return `${AGENT_KEYS.instructions}=${tomlString(combined)}`;
}

/**
 * Interactive `codex` for a local planner session (trustmybot/tmb#1117): shares `localOverrides` and the
 * project-root override with `roleCommand`, forwards `TMB_LOCAL_*` to `mcp_servers.tmb` via `env_vars` when
 * tmb's server is registered, passes the planner's local instruction in `developer_instructions` (after a
 * trusted project's own when it has one, else the user's), uses `workspace-write` with the same writable git
 * folders as a worker and `approval_policy="on-request"`, and always places the opening prompt last after `--`.
 */
export function interactiveCommand(role: RoleRun, prompt: string, folder: string, projectDir?: string): HostCommand {
  if (role.server === undefined) throw new Error("interactiveCommand requires a local server");
  const model = role.model;
  const effort = role.effort?.trim() || undefined;
  const userConfig = new UserWideWiring().config;
  const userSettings = userConfig.settings();
  const roots = commitRootsOverride(folder, userSettings);
  const projectRoot = projectRootOverride(folder, projectDir);
  const warning = projectDir === undefined ? null : outsideProjectWarning(folder, projectDir);
  const instruction = localRoleInstruction(role.name, toolName, LOCAL_RUN.plannerStartNote);
  const promptArgs = prompt.trim() === "" ? [] : ["--", prompt];
  const argv = [
    HOST_COMMAND,
    ...(model === undefined ? [] : [ROLE_RUN.model, model]),
    ...(effort ? [ROLE_RUN.config, `${AGENT_KEYS.effort}=${effort}`] : []),
    ...localOverrides(role as RoleRun & { readonly server: string }, userConfig, folder, projectDir, projectRoot, LOCAL_SESSION_VARIABLES),
    ROLE_RUN.config,
    developerInstructionsOverride(userSettings, folder, projectDir, projectRoot, instruction),
    ROLE_RUN.config,
    ROLE_RUN.interactiveApproval,
    ROLE_RUN.sandbox,
    ROLE_RUN.writes,
    ...(roots === null ? [] : [ROLE_RUN.config, roots]),
    ...(projectRoot === null ? [] : [ROLE_RUN.config, projectRoot]),
    ...promptArgs,
  ];
  return { argv, ...(warning === null ? {} : { warning }) };
}

/** The prompt on stdin for a role on a local server: the given prompt, a blank line, then its role's instruction. */
function localPrompt(roleName: string, prompt: string): string {
  const base = localRoleInstruction(roleName, toolName);
  const instruction = roleName === "worker" ? `${base} ${LOCAL_WORKER_EDIT_NOTE}` : base;
  return `${prompt}\n\n${instruction}`;
}

/**
 * `codex exec` as the role in `folder`, telling its run as JSON lines, on the model and effort its agent file names; with no
 * model Codex knows, on the user's own. When `role.server` is set, `-c` overrides point Codex at that local server on the
 * server's model with a short prompt and no sign-in, without writing any config file, and the role's local instruction
 * follows the prompt after a blank line on stdin. A role that writes may also commit
 * there, and write where the user's own config lets it. In a worktree under `projectDir`, the project folder tmb resolved
 * for the start, Codex also loads that folder's own config and hooks; in a folder outside it Codex loads neither, and the
 * command carries a warning that says so.
 */
export function roleCommand(role: RoleRun, prompt: string, folder: string, projectDir?: string): HostCommand {
  const local = role.server !== undefined;
  const { model, effort } = local
    ? { model: role.model, effort: role.effort?.trim() || undefined }
    : commandPair(role);
  const reads = role.name === ROLE_RUN.reader;
  const userConfig = new UserWideWiring().config;
  const roots = reads ? null : commitRootsOverride(folder, userConfig.settings());
  const projectRoot = projectRootOverride(folder, projectDir);
  const warning = projectDir === undefined ? null : outsideProjectWarning(folder, projectDir);
  const argv = [
    HOST_COMMAND,
    ROLE_RUN.subcommand,
    ROLE_RUN.output,
    ...(model === undefined ? [] : [ROLE_RUN.model, model]),
    ...(effort ? [ROLE_RUN.config, `${AGENT_KEYS.effort}=${effort}`] : []),
    ...(local ? localOverrides(role as RoleRun & { readonly server: string }, userConfig, folder, projectDir, projectRoot, ROLE_START_VARIABLES) : []),
    ROLE_RUN.config,
    ROLE_RUN.approval,
    ROLE_RUN.sandbox,
    reads ? ROLE_RUN.reads : ROLE_RUN.writes,
    ...(roots === null ? [] : [ROLE_RUN.config, roots]),
    ...(projectRoot === null ? [] : [ROLE_RUN.config, projectRoot]),
    ROLE_RUN.prompt,
  ];
  return { argv, stdin: local ? localPrompt(role.name, prompt) : prompt, ...(warning === null ? {} : { warning }) };
}

/** tmb's agent files in the project's .codex/agents. */
export class CodexRoleFiles extends MarkedFiles<SubagentRole> {
  /** `codexModels` are the models a role may name, as CODEX_MODELS by default. */
  constructor(private readonly codexModels: readonly string[] = CODEX_MODELS) {
    super("role");
  }

  dir(projectDir: string): string {
    return path.join(projectDir, FILES.agentsDir);
  }

  filePath(projectDir: string, roleName: string): string {
    return path.join(this.dir(projectDir), `${roleName}${FILES.agentFileExtension}`);
  }

  /** Every agent file in .codex/agents, whoever wrote it, sorted: the role its file name gives, its path, and whether tmb's mark opens it. */
  agentFiles(projectDir: string): HostAgentFile[] {
    return this.agentFileNames(projectDir).map((name) => {
      const file = path.join(this.dir(projectDir), name);
      return { name: name.slice(0, -FILES.agentFileExtension.length), file, tmb: AGENT_FILE_MARK.isOurs(file) };
    });
  }

  protected override textOf(): (role: SubagentRole) => string {
    return (role) => agentFileText(role, this.codexModels);
  }

  protected override isOurs(file: string): boolean {
    return AGENT_FILE_MARK.isOurs(file);
  }

  protected override isEdited(file: string): boolean {
    return AGENT_FILE_MARK.isEdited(file);
  }

  protected override ownedFiles(projectDir: string, only: (file: string) => boolean): string[] {
    return this.agentFileNames(projectDir)
      .map((name) => path.join(this.dir(projectDir), name))
      .filter((file) => only(file) && AGENT_FILE_MARK.isOurs(file));
  }

  private agentFileNames(projectDir: string): string[] {
    const dir = this.dir(projectDir);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(FILES.agentFileExtension))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  }
}
