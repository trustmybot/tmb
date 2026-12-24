// agy reads subagent definitions from the project's .agents/agents/<name>.md: YAML frontmatter with
// `name`, `description` and `model`, then the prompt as the body. tmb writes one file per subagent role,
// named and keyed by the role's name, marks it as its own with a YAML comment, and never touches an agent
// file it did not write, nor one of its own the Human edited since. Its `tools` list holds agy's built-in
// tools for the role's capabilities; the pre-tool hook also denies agy's edit tools to a role with no edit right.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { CAPABILITIES, type CommandPair, type HostAgentFile, type HostCommand, projectRootOf, type RoleRun, type SubagentRole } from "../../engine/index.ts";
import { MarkedFiles, TmbMark } from "../common/index.ts";
import { AGENT_KEYS, CAPABILITY_TOOLS, CHECKSUM_LINE_PREFIX, FALLBACK_TOOLS, FILES, HOST_COMMAND, INHERIT_MODEL, MARKERS, MODEL_ALIASES, MODEL_COUNTERPARTS, MODEL_IDS, ROLE_RUN, SANDBOX_NOTE } from "./host.ts";
import { effortOfModel } from "./transcript.ts";

/** tmb's mark on agy's agent files: a YAML comment right after the frontmatter's `---`, then the checksum line. */
export const AGENT_FILE_MARK = new TmbMark({ opening: ["---"], current: MARKERS.current, earlier: MARKERS.earlier, checksumPrefix: CHECKSUM_LINE_PREFIX });

/** The alias a role's model is, or stands for on agy; undefined when it is none. */
function aliasOf(model: string): string | undefined {
  return MODEL_ALIASES.has(model) ? model : MODEL_COUNTERPARTS.get(model);
}

/** The model the role's agent file names: its alias, or the one of its id's family, as the file takes no id; else the session's, `inherit`. */
export function agentModel({ model }: RoleRun): string {
  if (model === undefined) return INHERIT_MODEL;
  const ofFamily = MODEL_IDS.includes(model) ? [...MODEL_ALIASES].find(([, { family }]) => model.startsWith(`${family}-`))?.[0] : undefined;
  return aliasOf(model) ?? ofFamily ?? INHERIT_MODEL;
}

/** The id the role's command names: the role's own, or its alias's family at the role's effort where agy lists that, else at the alias's own; undefined for the session's model. */
function commandModel({ model, effort }: RoleRun): string | undefined {
  if (model === undefined || MODEL_IDS.includes(model)) return model;
  const alias = MODEL_ALIASES.get(aliasOf(model) ?? "");
  if (alias === undefined) return undefined;
  const asked = `${alias.family}-${effort?.trim()}`;
  return MODEL_IDS.includes(asked) ? asked : `${alias.family}-${alias.effort}`;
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

/**
 * `agy --print` as the role, telling its run as JSON lines, on commandPair's model and effort. agy reads agents,
 * skills, hooks and tool servers from its workspace folders alone and never from a folder above, so a run in a
 * worktree takes the project's main folder, which holds tmb's, into its workspace.
 */
export function roleCommand(role: RoleRun, prompt: string, folder: string): HostCommand {
  const { model, effort } = commandPair(role);
  const main = projectRootOf(folder);
  const argv = [
    HOST_COMMAND,
    ROLE_RUN.agent,
    role.name,
    ...(model === undefined ? [] : [ROLE_RUN.model, model]),
    ...(effort === undefined ? [] : [ROLE_RUN.effort, effort]),
    ...(path.resolve(main) === path.resolve(folder) ? [] : [ROLE_RUN.addFolder, main]),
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
