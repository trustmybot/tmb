// The Codex adapter: one class over small collaborators, each owning one of the host's files or
// formats. Its names, paths and keys are in host.ts. It wires tmb's tool server and hooks, and writes
// tmb's subagent roles to .codex/agents and its skills to .agents/skills.
import { existsSync, readdirSync, rmdirSync } from "node:fs";
import path from "node:path";
import { type ActivityTarget, type ProjectSkillHost, projectSubagentRoles, registerHostModels, SKILLS, type SubagentRole, type TeamFilesHost } from "../../engine/index.ts";
import { detectProgram, keepHostOutOfGit, keptRecordLine, listed, releaseHostFromGit, setUpRecord, shown, SkillFiles, TmbMark } from "../common/index.ts";
import type { HookReply, HookRun, HostAdapter, HostDetection, HostFileConflict, HostGitTargets, HostLimits, SessionListenerHooks } from "../host-adapter.ts";
import { lastActivityOf } from "./activity.ts";
import { CodexConfigFile } from "./config-toml.ts";
import { readCreated, recordCreated } from "./created-marker.ts";
import { CODEX_EVENTS, CodexHookTranslator, sessionIdOfMeta } from "./hook.ts";
import { CodexHooksFile, type HookName } from "./hooks-json.ts";
import { CHECKSUM_LINE_PREFIX, CODEX_MODELS, FILES, posixPath, HOST_COMMAND, HOST_ID, HOST_NAME, LISTENER_LEASE_MS, MARKERS, RECONNECT_TOOL_SERVER, spawnNameOf } from "./host.ts";
import { CodexRoleFiles } from "./role-files.ts";
import { sandboxWritableRootsToml } from "./sandbox.ts";

// A role's model on this host is one Codex knows: a pair naming another is refused where it is read or written.
registerHostModels(HOST_ID, { knownModels: CODEX_MODELS });

/** tmb's mark on Codex's skill files: a YAML comment right after the frontmatter's `---`, then the checksum line. */
export const SKILL_FILE_MARK = new TmbMark({ opening: ["---"], current: MARKERS.current, earlier: MARKERS.earlier, checksumPrefix: CHECKSUM_LINE_PREFIX });

/** What the adapter is made of; each part is passed in, so a test can hand in its own. */
export type CodexParts = {
  readonly toolServer: CodexConfigFile;
  readonly hooksFile: CodexHooksFile;
  readonly hooks: CodexHookTranslator;
  readonly roleFiles: CodexRoleFiles;
  readonly skillFiles: SkillFiles;
};

/** The parts as tmb ships them. */
export function defaultParts(): CodexParts {
  return {
    toolServer: new CodexConfigFile(),
    hooksFile: new CodexHooksFile(),
    hooks: new CodexHookTranslator(),
    roleFiles: new CodexRoleFiles(),
    skillFiles: new SkillFiles({ skillsDir: FILES.skillsDir, skillFile: FILES.skillFile, mark: SKILL_FILE_MARK }),
  };
}

/** The session listener's hooks, typed against tmb's Codex hook names. */
const SESSION_LISTENER = {
  start: ["session-start"],
  // The Human's prompt and a tool call each show the session is still in use.
  renew: ["user-prompt-submit", "pre-tool-use"],
  stop: ["session-end"],
  leaseMs: LISTENER_LEASE_MS,
} as const satisfies { start: readonly HookName[]; renew: readonly HookName[]; stop: readonly HookName[]; leaseMs: number };

const hooksNamed = (events: readonly string[]) => `the ${listed(events)} hook${events.length > 1 ? "s" : ""}`;

export class CodexAdapter implements HostAdapter {
  readonly id = HOST_ID;
  readonly name = HOST_NAME;
  readonly command = HOST_COMMAND;
  readonly reconnectToolServer = RECONNECT_TOOL_SERVER;
  readonly limits: HostLimits = {
    canDenyToolCall: true,
    modelPerRole: true,
    namesAgentOnToolCall: true,
    events: CODEX_EVENTS,
  };

  /** Codex identifies a subagent's start by its `task_name` alone, so a brief gives the exact one. */
  readonly spawnName = spawnNameOf;

  /** A project skill sits where Codex reads tmb's own, .agents/skills/<name>/SKILL.md; tmb's mark is its files' marker. */
  readonly projectSkills: ProjectSkillHost;
  /** The folders under .agents/skills and the agent files in .codex/agents, each agent file with whether tmb's mark opens it. */
  readonly teamFiles: TeamFilesHost;

  constructor(readonly parts: CodexParts = defaultParts()) {
    this.projectSkills = { skillFile: (projectDir, name) => parts.skillFiles.filePath(projectDir, name), isTmbSkill: (file) => parts.skillFiles.isTmbFile(file) };
    this.teamFiles = { skillFolders: (projectDir) => parts.skillFiles.folderNames(projectDir), agentFiles: (projectDir) => parts.roleFiles.agentFiles(projectDir) };
  }

  /** Runs `codex --version`, with no shell, from PATH or from `searchPath` when given. */
  detect(searchPath?: string): HostDetection {
    return detectProgram(HOST_COMMAND, searchPath);
  }

  setup(projectDir: string, tmbCommand: readonly string[], given?: readonly SubagentRole[]): string[] {
    const lines = setUpRecord(projectDir);
    // Read once the record is set up, so a record tmb cannot read is refused as one.
    const roles = given ?? projectSubagentRoles(projectDir, HOST_ID);
    const server = this.parts.toolServer.register(projectDir, tmbCommand);
    const configFile = shown(projectDir, server.file);
    if (!server.changed) lines.push(`${configFile} already registers the tmb tool server; nothing to add.`);
    else lines.push(server.created ? `Created ${configFile} with the tmb tool server.` : `Registered the tmb tool server in ${configFile}.`);

    const hooks = this.parts.hooksFile.install(projectDir, tmbCommand);
    const hooksFile = shown(projectDir, hooks.file);
    if (hooks.hooksAdded.length === 0) lines.push(`${hooksFile} already wires tmb's hooks; nothing to add.`);
    else lines.push(hooks.created ? `Created ${hooksFile} with ${hooksNamed(hooks.hooksAdded)}.` : `Added ${hooksNamed(hooks.hooksAdded)} to ${hooksFile}.`);

    lines.push(...this.parts.roleFiles.setUp(projectDir, roles), ...this.writeSkills(projectDir), ...keepHostOutOfGit(projectDir, HOST_NAME, this.gitTargets(projectDir)));
    return lines;
  }

  /**
   * What tmb keeps out of git: the config and hooks files when tmb made them, always; each agent file
   * and skill folder of tmb's, unless tmb_files is shared; never the .codex or .agents folder, where the Human keeps their own files.
   */
  gitTargets(projectDir: string): HostGitTargets {
    const { roleFiles, skillFiles } = this.parts;
    const made = readCreated(projectDir);
    const machine: string[] = [];
    // A config or hooks file tmb made holds only a machine-specific path; one the Human made stays theirs.
    if (made.config) machine.push(path.join(projectDir, FILES.config));
    if (made.hooks) machine.push(path.join(projectDir, FILES.hooks));
    // A skill's folder, reference files and all, is tmb's while its SKILL.md is.
    const folders = skillFiles.owned(projectDir).filter((file) => path.basename(file) === FILES.skillFile).map((main) => ({ path: path.dirname(main), folder: true }));
    return { machine: machine.map((file) => ({ path: file })), files: [...roleFiles.owned(projectDir).map((file) => ({ path: file })), ...folders] };
  }

  /** Writes the roles to .codex/agents as setup does, and keeps each agent file of tmb's out of git. */
  writeRoles(projectDir: string, roles: readonly SubagentRole[]): string[] {
    return [...this.parts.roleFiles.setUp(projectDir, roles), ...keepHostOutOfGit(projectDir, HOST_NAME, this.gitTargets(projectDir))];
  }

  /** Writes tmb's skills to .agents/skills, and records the .agents folder when it made it. */
  private writeSkills(projectDir: string): string[] {
    const { skillFiles } = this.parts;
    const rootExisted = existsSync(path.join(projectDir, FILES.skillsRoot));
    const lines = skillFiles.setUp(projectDir, SKILLS);
    if (!rootExisted && existsSync(path.join(projectDir, FILES.skillsRoot))) recordCreated(projectDir, { skillsRoot: true });
    return lines;
  }

  /** The agent and skill files of tmb's the Human edited since tmb wrote them, kept as theirs. */
  conflicts(projectDir: string): HostFileConflict[] {
    const { roleFiles, skillFiles } = this.parts;
    return [...roleFiles.conflicts(projectDir, projectSubagentRoles(projectDir, HOST_ID)), ...skillFiles.conflicts(projectDir, SKILLS)];
  }

  /** tmb's agent and skill files, the config file, when it holds tmb's tool server, and the hooks file, when it wires tmb's hooks. */
  ownFiles(projectDir: string): string[] {
    const { roleFiles, skillFiles } = this.parts;
    const files = [...roleFiles.owned(projectDir), ...skillFiles.owned(projectDir)].map((file) => posixPath(path.relative(projectDir, file)));
    if (this.parts.toolServer.registers(projectDir)) files.push(FILES.configPosixPath);
    if (this.parts.hooksFile.wiresTmb(projectDir)) files.push(FILES.hooksPosixPath);
    return files;
  }

  /** What `tmb doctor` finds missing or stale among tmb's agent and skill files, one line each. Reads only. */
  wiringGaps(projectDir: string): string[] {
    const { roleFiles, skillFiles } = this.parts;
    return [...roleFiles.gaps(projectDir, projectSubagentRoles(projectDir, HOST_ID)), ...skillFiles.gaps(projectDir, SKILLS)];
  }

  remove(projectDir: string): string[] {
    const { roleFiles, skillFiles } = this.parts;
    // Read before the files and the marker go: what is tmb's is told by them.
    const kept = this.gitTargets(projectDir);
    const keptOut = [...kept.machine, ...kept.files];
    // Agent and skill files go first, so the config's removal can drop the .codex folder they leave empty.
    const lines = [...roleFiles.tearDown(projectDir), ...skillFiles.tearDown(projectDir)];
    const skillsRoot = path.join(projectDir, FILES.skillsRoot);
    if (readCreated(projectDir).skillsRoot && existsSync(skillsRoot) && readdirSync(skillsRoot).length === 0) {
      rmdirSync(skillsRoot);
      lines.push(`Removed the now-empty ${FILES.skillsRoot}/ tmb created.`);
    }
    // The hooks go first: the config's removal then deletes the folder tmb created, when left empty, and the marker.
    const hooks = this.parts.hooksFile.remove(projectDir);
    const hooksFile = shown(projectDir, hooks.file);
    if (hooks.hooksRemoved.length > 0) {
      lines.push(hooks.fileDeleted ? `Removed ${hooksNamed(hooks.hooksRemoved)} and the now-empty ${hooksFile}.` : `Removed ${hooksNamed(hooks.hooksRemoved)} from ${hooksFile}.`);
    }
    const server = this.parts.toolServer.unregister(projectDir);
    const configFile = shown(projectDir, server.file);
    if (!server.removed) lines.push(`No tmb tool server found in ${configFile}; nothing to remove.`);
    else lines.push(server.fileDeleted ? `Removed the tmb tool server and the now-empty ${configFile}.` : `Removed the tmb tool server from ${configFile}.`);
    if (server.folderDeleted) lines.push(`Removed the now-empty ${FILES.codexDir}/ tmb created.`);
    releaseHostFromGit(projectDir, keptOut);
    lines.push(...keptRecordLine(projectDir));
    return lines;
  }

  /**
   * Codex loads a project's config only in a folder the Human trusted, and runs its hooks only once they reviewed them.
   * Its sandbox keeps `.git` read-only, so the Human grants a worker the folders a commit writes; tmb never writes that grant.
   */
  pendingSteps(projectDir: string): string[] {
    return [
      `Trust this folder in Codex: start \`${HOST_COMMAND}\` in ${projectDir} and trust it when it asks. Codex keeps trust per path, so each worktree is trusted on its own.`,
      `Let Codex workers commit in their worktrees: add these lines to ${FILES.codexDir}/config.toml in ${projectDir}, because Codex keeps \`.git\` read-only and a worktree's commits write under the git common dir. tmb does not write them; loosening the sandbox is your call.\n${sandboxWritableRootsToml(projectDir)}`,
      `Review the project's hooks in Codex and allow tmb's.`,
    ];
  }

  wiredCommand(projectDir: string): string[] | null {
    return this.parts.toolServer.wiredCommand(projectDir);
  }

  /** Codex names the session of each tool call in its `_meta.sessionId`, the same id its hooks give as session_id. */
  toolCallSessionId(meta: unknown): string | null {
    return sessionIdOfMeta(meta);
  }

  answerHook(event: string, stdinText: string, run: HookRun): string | HookReply {
    return this.parts.hooks.answer(event, stdinText, run);
  }

  sessionProject(stdinText: string): string | null {
    return this.parts.hooks.projectOf(stdinText);
  }

  sessionId(stdinText: string): string | null {
    return this.parts.hooks.sessionIdOf(stdinText);
  }

  /** The last write of the thread's rollout. */
  lastActivity(target: ActivityTarget): Date | null {
    return lastActivityOf(target);
  }

  /** SessionStart starts it; UserPromptSubmit and PreToolUse renew it; SessionEnd stops it; a 30-minute lease. */
  readonly sessionListener: SessionListenerHooks = SESSION_LISTENER;
}

export const adapter = new CodexAdapter();
