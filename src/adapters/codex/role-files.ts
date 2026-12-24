// Codex reads subagent definitions from the project's .codex/agents/<name>.toml, and knows an agent by
// the file's `name` key. tmb writes one file per subagent role, named and keyed by the role's name, marks
// it as its own with a TOML comment, and never touches an agent file it did not write, nor one of its own
// the Human edited since. An agent file cannot set the sandbox, the approval policy or the tool servers:
// those come from the parent session, so the role's capabilities are not written.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { CommandPair, HostAgentFile, HostCommand, RoleRun, SubagentRole } from "../../engine/index.ts";
import { MarkedFiles, TmbMark } from "../common/index.ts";
import { tomlString } from "./config-toml.ts";
import { outsideProjectWarning, projectRootOverride } from "./project-hooks.ts";
import { commitRootsOverride } from "./sandbox.ts";
import { UserWideWiring } from "./user-wide.ts";
import { AGENT_KEYS, CHECKSUM_LINE_PREFIX, CODEX_MODELS, FILES, HOST_COMMAND, MARKERS, MODEL_COUNTERPARTS, ROLE_RUN } from "./host.ts";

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

/**
 * `codex exec` as the role in `folder`, telling its run as JSON lines, on the model and effort its agent file names; with no
 * model Codex knows, on the user's own. A role that writes may also commit there, and write where the user's own config lets it.
 * In a worktree under `projectDir`, the project folder tmb resolved for the start, Codex also loads that folder's own config
 * and hooks; in a folder outside it Codex loads neither, and the command carries a warning that says so.
 */
export function roleCommand(role: RoleRun, prompt: string, folder: string, projectDir?: string): HostCommand {
  const { model, effort } = commandPair(role);
  const reads = role.name === ROLE_RUN.reader;
  const roots = reads ? null : commitRootsOverride(folder, new UserWideWiring().config.settings());
  const projectRoot = projectRootOverride(folder, projectDir);
  const warning = projectDir === undefined ? null : outsideProjectWarning(folder, projectDir);
  const argv = [
    HOST_COMMAND,
    ROLE_RUN.subcommand,
    ROLE_RUN.output,
    ...(model === undefined ? [] : [ROLE_RUN.model, model]),
    ...(effort ? [ROLE_RUN.config, `${AGENT_KEYS.effort}=${effort}`] : []),
    ROLE_RUN.config,
    ROLE_RUN.approval,
    ROLE_RUN.sandbox,
    reads ? ROLE_RUN.reads : ROLE_RUN.writes,
    ...(roots === null ? [] : [ROLE_RUN.config, roots]),
    ...(projectRoot === null ? [] : [ROLE_RUN.config, projectRoot]),
    ROLE_RUN.prompt,
  ];
  return { argv, stdin: prompt, ...(warning === null ? {} : { warning }) };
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
