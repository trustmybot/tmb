// agy reads subagent definitions from the project's .agents/agents/<name>.md: YAML frontmatter with
// `name`, `description` and `model`, then the prompt as the body. tmb writes one file per subagent role,
// named and keyed by the role's name, marks it as its own with a YAML comment, and never touches an agent
// file it did not write, nor one of its own the Human edited since. Its `tools` list holds agy's built-in
// tools for the role's capabilities; the pre-tool hook also denies agy's edit tools to a role with no edit right.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CAPABILITIES, type CatalogModel, type CommandPair, HandlerError, type HostAgentFile, type HostCommand, type ModelCatalog, type ModelSource, resolveRoleModel, SESSION_MODEL, projectRootOf, type RoleRun, type SubagentRole } from "../../engine/index.ts";
import { isObject, MarkedFiles, programCall, TmbMark } from "../common/index.ts";
import { AGENT_KEYS, ALLOW_RULE, CAPABILITY_TOOLS, CHECKSUM_LINE_PREFIX, COMMAND_RULE, FALLBACK_TOOLS, FILES, HOST_COMMAND, HOST_ID, INHERIT_MODEL, MARKERS, MODEL_ALIASES, MODEL_COUNTERPARTS, MODEL_IDS, ROLE_RUN, SANDBOX_NOTE } from "./host.ts";
import { effortOfModel } from "./transcript.ts";

/** tmb's mark on agy's agent files: a YAML comment right after the frontmatter's `---`, then the checksum line. */
export const AGENT_FILE_MARK = new TmbMark({ opening: ["---"], current: MARKERS.current, earlier: MARKERS.earlier, checksumPrefix: CHECKSUM_LINE_PREFIX });

/** The model the role's agent file names: its alias, its counterpart's, or the one of its id's family, a counterpart's family included, as the file takes no id; else the session's, `inherit`. */
export function agentModel({ model, configuredModel, effort }: RoleRun): string {
  if (configuredModel && model !== undefined && model !== SESSION_MODEL) {
    const wanted = modelAlias(model, undefined, effort)?.model ?? model;
    return [...MODEL_ALIASES].find(([, alias]) => `${alias.family}-${alias.effort}` === wanted)?.[0] ?? INHERIT_MODEL;
  }
  if (model === undefined) return INHERIT_MODEL;
  if (MODEL_ALIASES.has(model)) return model;
  const counterpart = MODEL_COUNTERPARTS.get(model);
  if (counterpart !== undefined) return counterpart.alias;
  if (!MODEL_IDS.includes(model)) return INHERIT_MODEL;
  const families = [...[...MODEL_ALIASES].map(([alias, { family }]) => ({ family, alias })), ...MODEL_COUNTERPARTS.values()];
  return families.find(({ family }) => model.startsWith(`${family}-`))?.alias ?? INHERIT_MODEL;
}

/** The id the role's command names: the role's own, or the family of its alias or counterpart at the role's effort where agy lists that, else at that one's own; undefined for the session's model. */
function commandModel({ model, effort, resolvedModel }: RoleRun): string | undefined {
  if (model === undefined || model === SESSION_MODEL) return undefined;
  if (resolvedModel || MODEL_IDS.includes(model)) return model;
  const named = MODEL_ALIASES.get(model) ?? MODEL_COUNTERPARTS.get(model);
  if (named === undefined) return undefined;
  const asked = `${named.family}-${effort?.trim()}`;
  return MODEL_IDS.includes(asked) ? asked : `${named.family}-${named.effort}`;
}

/** agy's built-in tools for the role's capabilities, in CAPABILITY_TOOLS's order; FALLBACK_TOOLS when none maps. */
export function agentTools(role: SubagentRole): string[] {
  const tools = [...new Set(CAPABILITIES.filter((capability) => role.capabilities.includes(capability)).flatMap((capability) => CAPABILITY_TOOLS[capability]))];
  return tools.length > 0 ? tools : [...FALLBACK_TOOLS];
}

// JSON's double-quoted strings are YAML double-quoted strings.
const yamlString = (text: string): string => JSON.stringify(text);

/** The role as an agy agent file: the marker and the checksum, then `name`, `description`, `model`, `subagent`, `mainAgent` and `tools`, then the role's prompt as the body, followed by the agy sandbox note when the role runs commands. */
export function agentFileText(role: SubagentRole): string {
  const lines = [
    ...AGENT_FILE_MARK.head,
    `${AGENT_KEYS.name}: ${yamlString(role.name)}`,
    `${AGENT_KEYS.description}: ${yamlString(role.description)}`,
    `${AGENT_KEYS.model}: ${agentModel(role)}`,
    `${AGENT_KEYS.subagent}: true`,
    `${AGENT_KEYS.mainAgent}: true`,
    `${AGENT_KEYS.tools}: [${agentTools(role).join(", ")}]`,
    "---",
    role.prompt.trimEnd(),
    ...(role.capabilities.includes("run-commands") ? ["", SANDBOX_NOTE] : []),
    "",
  ];
  return AGENT_FILE_MARK.withChecksum(lines.join("\n"));
}

/** The model and effort the role's command names, the effort being the one in the model's id, as agy refuses any other with it; a role on the session's model, neither. */
export function commandPair(role: RoleRun): CommandPair {
  const model = commandModel(role);
  if (model === undefined) return {};
  const effort = effortOfModel(model);
  return { model, ...(effort === null ? {} : { effort }) };
}

/** A role as its command is built from: hostStartPlan passes the whole role, and one that names no capabilities may run no command. */
type CommandRole = RoleRun & Partial<Pick<SubagentRole, "capabilities">>;

/**
 * The settings of one run, inline: a headless run has no one to answer a permission question, and agy ends it with no
 * report at the first call it would ask about. So tmb's tools are allowed, and commands for a role that runs them.
 */
function runSettings({ capabilities = [] }: CommandRole): string {
  return JSON.stringify({ permissions: { allow: [...(capabilities.includes("run-commands") ? [COMMAND_RULE] : []), ALLOW_RULE] } });
}

/**
 * `agy --print` as the role, telling its run as JSON lines, on commandPair's model and effort. agy reads agents,
 * skills, hooks and tool servers from its workspace folders alone and never from a folder above, so a run in a
 * worktree takes the project's main folder, which holds tmb's, into its workspace.
 */
export function roleCommand(role: CommandRole, prompt: string, folder: string): HostCommand {
  const main = projectRootOf(folder);
  if (role.configuredModel && !role.resolvedModel && role.model !== undefined && role.model !== SESSION_MODEL) {
    const selection = resolveRoleModel(HOST_ID, { model: role.model, ...(role.effort === undefined ? {} : { effort: role.effort }) }, { projectDir: main, folder });
    if ("error" in selection) throw new HandlerError("refused", selection.error);
    role = { ...role, ...selection.pair, resolvedModel: true };
  }
  const { model, effort } = commandPair(role);
  const argv = [
    HOST_COMMAND,
    ROLE_RUN.agent,
    role.name,
    ...(model === undefined ? [] : [ROLE_RUN.model, model]),
    ...(effort === undefined ? [] : [ROLE_RUN.effort, effort]),
    ...(path.resolve(main) === path.resolve(folder) ? [] : [ROLE_RUN.addFolder, main]),
    ROLE_RUN.settings,
    runSettings(role),
    ...ROLE_RUN.output,
    ROLE_RUN.print,
    prompt,
  ];
  return { argv };
}

/** tmb's agent files in the project's .agents/agents. */
export class AntigravityRoleFiles extends MarkedFiles<SubagentRole> {
  constructor() {
    super("role");
  }

  dir(projectDir: string): string {
    return path.join(projectDir, FILES.agentsDir);
  }

  filePath(projectDir: string, roleName: string): string {
    return path.join(this.dir(projectDir), `${roleName}${FILES.agentFileExtension}`);
  }

  /** Every agent file in .agents/agents, whoever wrote it, sorted: the role its file name gives, its path, and whether tmb's mark opens it. */
  agentFiles(projectDir: string): HostAgentFile[] {
    return this.agentFileNames(projectDir).map((name) => {
      const file = path.join(this.dir(projectDir), name);
      return { name: name.slice(0, -FILES.agentFileExtension.length), file, tmb: AGENT_FILE_MARK.isOurs(file) };
    });
  }

  protected override textOf(): (role: SubagentRole) => string {
    return agentFileText;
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

const MODEL_DISCOVERY_TIMEOUT_MS = 3_000;
const MODEL_ID = /\bgemini-[a-z0-9]+(?:[.-][a-z0-9]+)*(?![a-z0-9.-])/gu;

const catalogEntry = (id: string): CatalogModel => {
  const effort = effortOfModel(id);
  return { id, ...(effort === null ? {} : { effort }) };
};

/** The ids `agy models` lists here, or the ones tmb knows when it fails, is slow or lists none. */
export function modelCatalog({ projectDir, folder = projectDir }: ModelSource): ModelCatalog {
  const listed = listedModels(folder);
  const provider = "Antigravity";
  return listed.length === 0 ? { provider, models: MODEL_IDS.map(catalogEntry), origin: "shipped" } : { provider, models: listed.map(catalogEntry) };
}

function listedModels(folder: string): string[] {
  const binary = Bun.which(HOST_COMMAND, { PATH: process.env.PATH });
  if (binary === null) return [];
  const call = programCall(binary, ["models"]);
  const result = spawnSync(call.file, call.args, {
    cwd: folder,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: MODEL_DISCOVERY_TIMEOUT_MS,
    ...(call.verbatim ? { windowsVerbatimArguments: true } : {}),
  });
  return result.status === 0 ? [...new Set(result.stdout.match(MODEL_ID))] : [];
}

/** The id an agent file's word stands for, at the effort asked for when agy has the model at it, else at the word's own. */
export function modelAlias(model: string, _source?: ModelSource, effort?: string): { model: string } | undefined {
  const alias = MODEL_ALIASES.get(model);
  if (alias === undefined) return undefined;
  const asked = `${alias.family}-${effort?.trim()}`;
  return { model: MODEL_IDS.includes(asked) ? asked : `${alias.family}-${alias.effort}` };
}

export function nativeModelPair({ projectDir, sessionModel }: ModelSource, role: string): CommandPair | undefined {
  try {
    const file = new AntigravityRoleFiles().filePath(projectDir, role);
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(readFileSync(file, "utf8"))?.[1];
    const data: unknown = frontmatter === undefined ? undefined : Bun.YAML.parse(frontmatter);
    if (!isObject(data) || data.name !== role || typeof data.model !== "string") return undefined;
    if (data.model === INHERIT_MODEL) {
      if (sessionModel === undefined || MODEL_ALIASES.has(sessionModel)) return undefined;
      return { model: sessionModel };
    }
    return MODEL_ALIASES.has(data.model) ? commandPair({ name: role, model: data.model }) : undefined;
  } catch {
    return undefined;
  }
}
