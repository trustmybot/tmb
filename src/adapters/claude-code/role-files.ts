// Claude Code reads subagent definitions from the project's .claude/agents/<name>.md. tmb
// writes one file per subagent role, marks it as its own, and never touches an agent file
// it did not write, nor one of its own the Human edited since.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CAPABILITIES, type Capability, inGitWorkTree, SESSION_MODEL, type SubagentRole } from "../../engine/index.ts";
import { checksumState, MarkedFiles, withChecksum } from "../common/index.ts";
import { CACHE_TTLS, CHECKSUM_LINE_PREFIX, FILES, MARKERS, MODELS } from "./host.ts";

const ROLE_FILE_EXTENSION = ".md";

/**
 * Claude Code's own tools for each capability. A role is denied the tools of the capabilities
 * it lacks and keeps every other tool, so a project's own tools and any new tool of the host
 * reach it. Claude Code enforces the denial itself.
 */
export const CAPABILITY_TOOLS: Readonly<Record<Capability, readonly string[]>> = {
  "read-files": ["Read", "Glob", "Grep"],
  "edit-files": ["Edit", "Write", "NotebookEdit"],
  "run-commands": ["Bash"],
};

/** The agent file's deny list: the host tools of every capability the role lacks. */
export function roleDeniedTools(role: SubagentRole): string[] {
  return CAPABILITIES.filter((capability) => !role.capabilities.includes(capability)).flatMap((capability) => CAPABILITY_TOOLS[capability]);
}

/** The checksum line's place in a file of tmb's: right after the frontmatter's opening line and the marker. */
const CHECKSUM_AT = 2;

function normalisedText(file: string): string {
  return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

/** Whether tmb wrote the file: its frontmatter opens with tmb's marker or an earlier one, with or without a checksum after it. Role files and skill files share it. */
export function isTmbFile(file: string): boolean {
  const text = normalisedText(file);
  return [MARKERS.current, ...MARKERS.earlier].some((marker) => text.startsWith(`---\n${marker}\n`));
}

/** A file's text as tmb writes it, `---` and the marker first: its checksum line inserted right after the marker. */
export function withTmbChecksum(text: string): string {
  return withChecksum(text, CHECKSUM_LINE_PREFIX, CHECKSUM_AT);
}

/**
 * Whether a file of tmb's was edited since tmb wrote it: it carries a checksum line its text does not match,
 * or it opens with this build's marker, which tmb always writes with a checksum line, and has none.
 * A file under an earlier build's marker with no checksum line was written before checksums, and counts as
 * unchanged, so an update replaces it once. Role files and skill files share it.
 */
export function isEditedTmbFile(file: string): boolean {
  const text = normalisedText(file);
  const state = checksumState(text, CHECKSUM_LINE_PREFIX);
  if (state === "none") return text.startsWith(`---\n${MARKERS.current}\n`);
  return state === "differs";
}

/**
 * Where Claude Code can make a subagent's worktree: it cuts one only from a git work tree, so a
 * workspace folder that holds repos and is none gets no worktree from it (trustmybot/tmb#463).
 */
export type RoleFileOptions = { readonly hostWorktree: boolean };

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
  const denied = roleDeniedTools(role);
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

/** tmb's agent files in the project's .claude/agents. */
export class RoleFiles extends MarkedFiles<SubagentRole> {
  constructor() {
    super("role");
  }

  dir(projectDir: string): string {
    return path.join(projectDir, FILES.agentsDir);
  }

  filePath(projectDir: string, roleName: string): string {
    return path.join(this.dir(projectDir), `${roleName}${ROLE_FILE_EXTENSION}`);
  }

  /** Whether Claude Code can make a role's worktree in the project, as its agent files are written for. */
  options(projectDir: string): RoleFileOptions {
    return { hostWorktree: inGitWorkTree(projectDir) };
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
