// Codex reads subagent definitions from the project's .codex/agents/<name>.toml, and knows an agent by
// the file's `name` key. tmb writes one file per subagent role, named and keyed by the role's name, marks
// it as its own with a TOML comment, and never touches an agent file it did not write, nor one of its own
// the Human edited since. An agent file cannot set the sandbox, the approval policy or the tool servers:
// those come from the parent session, so the role's capabilities are not written.
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { type CommandPair, HandlerError, type HostAgentFile, type HostCommand, type ModelSource, resolveRoleModel, SESSION_MODEL, LOCAL_SESSION_VARIABLES, localRoleInstruction, localRoleTools, ROLE_START_VARIABLES, type RoleRun, type SubagentRole } from "../../engine/index.ts";
import { isObject, type JsonObject, MarkedFiles, TmbMark } from "../common/index.ts";
import { rolloutOf } from "./activity.ts";
import { CodexConfigFile, type ConfigTable, tomlString } from "./config-toml.ts";
import { foldersRead, outsideProjectWarning, projectRootOverride } from "./project-hooks.ts";
import { isInlineProviderId, readRollout } from "./rollout.ts";
import { commitRootsOverride } from "./sandbox.ts";
import { UserWideWiring } from "./user-wide.ts";
import { AGENT_KEYS, API_KEY, API_RUN, OPENROUTER_API_KEY, OPENROUTER_RUN, CHECKSUM_LINE_PREFIX, CODEX_MODELS, FILES, HOST_COMMAND, HOST_ID, LOCAL_RUN, LOCAL_WORKER_EDIT_NOTE, MARKERS, MODEL_COUNTERPARTS, NO_SUBAGENTS, ROLE_RUN, SERVER_KEY, SERVERS_TABLE, toolName } from "./host.ts";

/** tmb's mark on Codex's agent files: the marker is the file's first line, a TOML comment, and the checksum line follows it. */
export const AGENT_FILE_MARK = new TmbMark({ opening: [], current: MARKERS.current, earlier: MARKERS.earlier, checksumPrefix: CHECKSUM_LINE_PREFIX });

/** The model the role's agent file names: the role's when it is one of `codexModels`, else its Codex counterpart; undefined, the session's word included, runs it on the parent session's model. */
export function agentModel(role: RoleRun, codexModels: readonly string[] = CODEX_MODELS): string | undefined {
  if (role.model === undefined || role.model === SESSION_MODEL) return undefined;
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
  const model = role.resolvedModel ? role.model : agentModel(role, codexModels);
  if (model !== undefined) {
    lines.push(`${AGENT_KEYS.model} = ${tomlString(model)}`);
    if (role.effort !== undefined && role.effort.trim() !== "") lines.push(`${AGENT_KEYS.effort} = ${tomlString(role.effort)}`);
  }
  lines.push(`${AGENT_KEYS.instructions} = ${tomlMultiline(`${role.prompt.trimEnd()}\n`)}`, "");
  return AGENT_FILE_MARK.withChecksum(lines.join("\n"));
}

/** The model and effort the role's command names; with no model Codex knows, neither. */
export function commandPair(role: RoleRun): CommandPair {
  const model = role.model === SESSION_MODEL ? undefined : role.resolvedModel ? role.model : agentModel(role);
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

/** The configs Codex reads for this run, in load order: the user's own, then each project's. */
function configsRead(userConfig: ConfigTable, folder: string, projectDir: string | undefined, projectRoot: string | null): JsonObject[] {
  const projectConfig = new CodexConfigFile();
  return [
    userConfig.settings(),
    ...(projectRoot !== null && projectDir !== undefined ? [projectConfig.settings(projectDir)] : []),
    ...foldersRead(folder).map((dir) => projectConfig.settings(dir)),
  ];
}

/** A flat table of a parsed config as a TOML inline table. */
const inlineTable = (table: JsonObject): string => `{${Object.entries(table).map(([key, value]) => `${tomlString(key)}=${typeof value === "string" ? tomlString(value) : String(value)}`).join(",")}}`;

/** The `env_vars` already listed on `mcp_servers.tmb` in `configs`, each as TOML by the variable's name: Codex takes a name, or a table with the name and where its value comes from. */
function tmbServerEnvVars(configs: readonly JsonObject[]): Map<string, string> {
  const vars = new Map<string, string>();
  for (const config of configs) {
    const servers = config[SERVERS_TABLE];
    if (!isObject(servers)) continue;
    const entry = servers[SERVER_KEY];
    if (!isObject(entry) || !Array.isArray(entry[LOCAL_RUN.envVarsKey])) continue;
    for (const listed of entry[LOCAL_RUN.envVarsKey] as unknown[]) {
      if (typeof listed === "string" && listed !== "") vars.set(listed, tomlString(listed));
      else if (isObject(listed) && typeof listed.name === "string" && listed.name !== "") vars.set(listed.name, inlineTable(listed));
    }
  }
  return vars;
}

/** The override that has Codex pass `names` to tmb's tool server, beside what `configs` pass it already: Codex gives a server few variables of its own. */
function serverEnvVars(configs: readonly JsonObject[], names: readonly string[]): string {
  const vars = tmbServerEnvVars(configs);
  for (const name of names) vars.set(name, tomlString(name));
  return `${SERVERS_TABLE}.${SERVER_KEY}.${LOCAL_RUN.envVarsKey}=[${[...vars.values()].join(",")}]`;
}

/** The inline provider's id, of `prefix`: the one a resumed thread's rollout names, so that Codex finds it whichever of the two it reads, else a new one. */
function inlineProviderId(prefix: string, resumes: string | undefined): string {
  const held = resumes === undefined ? null : readRollout(rolloutOf(resumes)).providerId;
  return held !== null && isInlineProviderId(prefix, held) ? held : `${prefix}_${randomBytes(8).toString("hex")}`;
}

/** The inline provider that takes the user's API key, and the variable Codex reads the key from. */
type PaidProvider = { readonly providerPrefix: string; readonly providerName: string; readonly baseUrl: string; readonly wireApi: string; readonly keyVariable: string };

const paidProviderOf = ({ provider }: RoleRun): PaidProvider =>
  provider === undefined ? { ...API_RUN, keyVariable: API_KEY.hostVariable } : { ...OPENROUTER_RUN, keyVariable: OPENROUTER_API_KEY.hostVariable };

/**
 * `-c` overrides that make the user's own API key pay `payee`, from the variable that holds it, with that variable kept from the
 * commands Codex runs beside what `configs` keep from them already, as the override takes the place of their list.
 */
function paidOverrides(providerId: string, payee: PaidProvider, configs: readonly JsonObject[]): string[] {
  const excluded = configs.flatMap((config) => {
    const policy = config[API_RUN.environmentTable];
    const names = isObject(policy) ? policy[API_RUN.excludeKey] : undefined;
    return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [];
  });
  const provider = `{name=${tomlString(payee.providerName)},base_url=${tomlString(payee.baseUrl)},wire_api=${tomlString(payee.wireApi)},env_key=${tomlString(payee.keyVariable)}}`;
  return [
    `model_provider=${tomlString(providerId)}`,
    `model_providers.${providerId}=${provider}`,
    `${API_RUN.environmentTable}.${API_RUN.excludeKey}=[${[...new Set([...excluded, payee.keyVariable])].map(tomlString).join(",")}]`,
    ...API_RUN.onlyCountedUse,
  ].flatMap((override) => [ROLE_RUN.config, override]);
}

/** `-c` overrides that point Codex at a local server with a short prompt and no sign-in. */
function localOverrides(
  role: RoleRun & { readonly server: string },
  userConfig: ConfigTable,
  folder: string,
  projectDir: string | undefined,
  projectRoot: string | null,
  envVars: readonly string[] = [],
  resumes?: string,
): string[] {
  const base = role.server.replace(/\/+$/, "");
  const providerId = inlineProviderId(LOCAL_RUN.providerPrefix, resumes);
  const provider = `{name=${tomlString(LOCAL_RUN.providerName)},base_url=${tomlString(`${base}/v1`)},wire_api=${tomlString(LOCAL_RUN.wireApi)}}`;
  const overrides: string[] = [
    `model_provider=${tomlString(providerId)}`,
    `model_providers.${providerId}=${provider}`,
    ...LOCAL_RUN.shortPrompt,
    `model_context_window=${LOCAL_RUN.contextWindow}`,
  ];
  const loaded = tmbServerLoaded(userConfig, folder, projectDir, projectRoot);
  const tools = localRoleTools(role.name, true);
  if (tools !== undefined && loaded) {
    overrides.push(`${SERVERS_TABLE}.${SERVER_KEY}.${LOCAL_RUN.enabledToolsKey}=[${tools.map(tomlString).join(",")}]`);
  }
  if (envVars.length > 0 && loaded) overrides.push(serverEnvVars(configsRead(userConfig, folder, projectDir, projectRoot), envVars));
  return overrides.flatMap((override) => [ROLE_RUN.config, override]);
}

/**
 * Interactive `codex` for a local planner session (trustmybot/tmb#1117): shares `localOverrides` and the
 * project-root override with `roleCommand`, forwards `TMB_LOCAL_*` to `mcp_servers.tmb` via `env_vars` when
 * tmb's server is registered, sets no `developer_instructions` (the planner's local instruction comes from
 * tmb's SessionStart hook, so Codex reads the user's and project's own values by its own trust rule), uses
 * `workspace-write` with the same writable git folders as a worker and `approval_policy="on-request"`, and
 * always places the opening prompt last after `--`.
 */
export function interactiveCommand(role: RoleRun, prompt: string, folder: string, projectDir?: string): HostCommand {
  if (role.server === undefined) throw new Error("interactiveCommand requires a local server");
  const model = role.model;
  const effort = role.effort?.trim() || undefined;
  const userConfig = new UserWideWiring().config;
  const roots = commitRootsOverride(folder, userConfig.settings());
  const projectRoot = projectRootOverride(folder, projectDir);
  const warning = projectDir === undefined ? null : outsideProjectWarning(folder, projectDir);
  const promptArgs = prompt.trim() === "" ? [] : ["--", prompt];
  const argv = [
    HOST_COMMAND,
    ...(model === undefined ? [] : [ROLE_RUN.model, model]),
    ...(effort ? [ROLE_RUN.config, `${AGENT_KEYS.effort}=${effort}`] : []),
    ROLE_RUN.config,
    NO_SUBAGENTS.interactiveOverride,
    ...localOverrides(role as RoleRun & { readonly server: string }, userConfig, folder, projectDir, projectRoot, LOCAL_SESSION_VARIABLES),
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
  const base = localRoleInstruction(roleName, toolName, undefined, true);
  const instruction = roleName === "worker" ? `${base} ${LOCAL_WORKER_EDIT_NOTE}` : base;
  return `${prompt}\n\n${instruction}`;
}

/**
 * `codex exec` as the role in `folder`, telling its run as JSON lines, on the model and effort its agent file names; with no
 * model Codex knows, on the user's own. When `role.server` is set, `-c` overrides point Codex at that local server on the
 * server's model with a short prompt and no sign-in, without writing any config file, and the role's local instruction
 * follows the prompt after a blank line on stdin. When `role.billing` is set, the overrides make the user's own API key pay, OpenRouter's when `role.provider` is set, with
 * everything off that its limit could not count, and `paidProvider` names the provider the thread must then be on. A role that writes may also commit
 * there, and write where the user's own config lets it. In a worktree under `projectDir`, the project folder tmb resolved
 * for the start, Codex also loads that folder's own config and hooks; in a folder outside it Codex loads neither, and the
 * command carries a warning that says so. With `resumes`, `prompt` is the next turn of that thread, which holds the local
 * instruction already.
 */
export function roleCommand(role: RoleRun, prompt: string, folder: string, projectDir?: string, resumes?: string): HostCommand {
  const local = role.server !== undefined;
  if (!local && role.configuredModel && !role.resolvedModel && role.model !== undefined && role.model !== SESSION_MODEL) {
    const resolved = resolveRoleModel(HOST_ID, { model: role.model, ...(role.effort === undefined ? {} : { effort: role.effort }) }, { projectDir: projectDir ?? folder, folder, ...(role.billing === undefined ? {} : { billing: role.billing }) });
    if ("error" in resolved) throw new HandlerError("refused", resolved.error);
    role = { ...role, ...resolved.pair, resolvedModel: true };
  }
  const { model, effort } = local
    ? { model: role.model, effort: role.effort?.trim() || undefined }
    : commandPair(role);
  const reads = role.name === ROLE_RUN.reader;
  const userConfig = new UserWideWiring().config;
  const roots = reads ? null : commitRootsOverride(folder, userConfig.settings());
  const projectRoot = projectRootOverride(folder, projectDir);
  const warning = projectDir === undefined ? null : outsideProjectWarning(folder, projectDir);
  const payee = paidProviderOf(role);
  const paidProvider = local || role.billing === undefined ? undefined : inlineProviderId(payee.providerPrefix, resumes);
  const argv = [
    HOST_COMMAND,
    ROLE_RUN.subcommand,
    ...((local || paidProvider !== undefined) && resumes === undefined ? [NO_SUBAGENTS.execFlag] : []),
    ROLE_RUN.output,
    ...(model === undefined ? [] : [ROLE_RUN.model, model]),
    ...(effort ? [ROLE_RUN.config, `${AGENT_KEYS.effort}=${effort}`] : []),
    ...(local ? localOverrides(role as RoleRun & { readonly server: string }, userConfig, folder, projectDir, projectRoot, ROLE_START_VARIABLES, resumes) : []),
    // So the tool server knows the session is no planner's, also where Codex runs none of tmb's hooks.
    ...(!local && tmbServerLoaded(userConfig, folder, projectDir, projectRoot) ? [ROLE_RUN.config, serverEnvVars(configsRead(userConfig, folder, projectDir, projectRoot), ROLE_START_VARIABLES)] : []),
    ...(paidProvider === undefined ? [] : paidOverrides(paidProvider, payee, configsRead(userConfig, folder, projectDir, projectRoot))),
    ROLE_RUN.config,
    ROLE_RUN.approval,
    ROLE_RUN.sandbox,
    reads ? ROLE_RUN.reads : ROLE_RUN.writes,
    ...(roots === null ? [] : [ROLE_RUN.config, roots]),
    ...(projectRoot === null ? [] : [ROLE_RUN.config, projectRoot]),
    ...(resumes === undefined ? [] : [ROLE_RUN.resume, resumes]),
    ROLE_RUN.prompt,
  ];
  return { argv, stdin: local && resumes === undefined ? localPrompt(role.name, prompt) : prompt, ...(warning === null ? {} : { warning }), ...(paidProvider === undefined ? {} : { paidProvider }) };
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

  protected override textOf(projectDir: string): (role: SubagentRole) => string {
    return (role) => {
      if (!role.configuredModel || role.model === undefined || role.model === SESSION_MODEL) {
        return agentFileText(role, this.codexModels);
      }
      const resolved = resolveRoleModel(HOST_ID, { model: role.model, ...(role.effort === undefined ? {} : { effort: role.effort }) }, { projectDir });
      if ("error" in resolved) return agentFileText(role, this.codexModels);
      return agentFileText({ ...role, ...resolved.pair, resolvedModel: true }, this.codexModels);
    };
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

export function nativeModelPair({ projectDir, folder }: ModelSource, role: string): CommandPair | undefined {
  const files = new CodexRoleFiles();
  const own = folder === undefined ? undefined : files.filePath(folder, role);
  const file = own !== undefined && existsSync(own) ? own : files.filePath(projectDir, role);
  try {
    const data = Bun.TOML.parse(readFileSync(file, "utf8"));
    if (!isObject(data) || data[AGENT_KEYS.name] !== role) return undefined;
    const model = data[AGENT_KEYS.model];
    const effort = data[AGENT_KEYS.effort];
    return { ...(typeof model === "string" ? { model } : {}), ...(typeof effort === "string" ? { effort } : {}) };
  } catch {
    return undefined;
  }
}
