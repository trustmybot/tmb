// Codex reads subagent definitions from the project's .codex/agents/<name>.toml, and knows an agent by
// the file's `name` key. tmb writes one file per subagent role, named and keyed by the role's name, marks
// it as its own with a TOML comment, and never touches an agent file it did not write, nor one of its own
// the Human edited since. An agent file cannot set the sandbox, the approval policy or the tool servers:
// those come from the parent session, so the role's capabilities are not written.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { type HostAgentFile, SESSION_MODEL, type SubagentRole } from "../../engine/index.ts";
import { isClaudeCodeModel } from "../claude-code/index.ts";
import { MarkedFiles, TmbMark } from "../common/index.ts";
import { tomlString } from "./config-toml.ts";
import { AGENT_KEYS, CHECKSUM_LINE_PREFIX, FILES, MARKERS } from "./host.ts";

/** tmb's mark on Codex's agent files: the marker is the file's first line, a TOML comment, and the checksum line follows it. */
export const AGENT_FILE_MARK = new TmbMark({ opening: [], current: MARKERS.current, earlier: MARKERS.earlier, checksumPrefix: CHECKSUM_LINE_PREFIX });

/**
 * Whether the role names a model Codex runs: one set, other than the session's, which runs the role on the
 * parent session's model, and other than a Claude model, such as the alias tmb's shipped roles name.
 */
export function namesCodexModel(role: SubagentRole): role is SubagentRole & { model: string } {
  return role.model !== undefined && role.model.trim() !== "" && role.model !== SESSION_MODEL && !isClaudeCodeModel(role.model);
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
 * its effort only when the role names a Codex model, then `developer_instructions`, the role's prompt.
 */
export function agentFileText(role: SubagentRole): string {
  const lines = [...AGENT_FILE_MARK.head, `${AGENT_KEYS.name} = ${tomlString(role.name)}`, `${AGENT_KEYS.description} = ${tomlString(role.description)}`];
  if (namesCodexModel(role)) {
    lines.push(`${AGENT_KEYS.model} = ${tomlString(role.model)}`);
    if (role.effort !== undefined && role.effort.trim() !== "") lines.push(`${AGENT_KEYS.effort} = ${tomlString(role.effort)}`);
  }
  lines.push(`${AGENT_KEYS.instructions} = ${tomlMultiline(`${role.prompt.trimEnd()}\n`)}`, "");
  return AGENT_FILE_MARK.withChecksum(lines.join("\n"));
}

/** tmb's agent files in the project's .codex/agents. */
export class CodexRoleFiles extends MarkedFiles<SubagentRole> {
  constructor() {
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
