// The Claude Code adapter: one class over small collaborators, each owning one of the host's files
// or formats. Its names, paths and caps are in host.ts.
import path from "node:path";
import { type ActivityTarget, type HostCommand, type ModelAdvice, type ModelUsage, type ProjectSkillHost, projectSubagentRoles, registerCommandPair, registerHostModels, registerSkillFile, releaseFromGit, type RoleRun, type SessionReading, type SkillEvaluator, SKILLS, type SubagentRole, type TeamFilesHost, TMB_EVENT_TYPES } from "../../engine/index.ts";
import { detectProgram, keepHostOutOfGit, keptRecordLine, listed, releaseHostFromGit, setUpRecord, shown, LISTENER_LEASE_MS } from "../common/index.ts";
import type { AskHuman, HookReply, HookRun, HostAdapter, HostDetection, HostFileConflict, HostGitTargets, HostLimits, SessionListenerHooks, SessionTextLimit } from "../host-adapter.ts";
import { lastActivityOf, transcriptOf } from "./activity.ts";
import { HOST_CONVERSATION_VARIABLE, registerAppChats } from "./app-chats.ts";
import { askUserQuestion, inSession } from "./ask-user-question.ts";
import { botobEnrollment, botobGroupPosts } from "./botob-chat.ts";
import { HookTranslator } from "./hook.ts";
import { API_KEY, OPENROUTER_API_KEY, FILES, FULL_MODEL_ID_PREFIX, HOOK_TEXT_CAP, HOST_COMMAND, HOST_ID, HOST_NAME, isSettingWord, MODEL_FAMILY, MODELS, RELOAD_TOOLS, RESTART_HOST, SESSION_TEXT_BUDGET, START_WAYS, WRITE_MARKERS } from "./host.ts";
import { claudeCodeModels } from "./models.ts";
import { claudeAlias, commandPair, interactiveCommand, isTmbFile, nativeModelPair, RoleFiles, roleCommand, TMB_MARK } from "./role-files.ts";
import { watchSession } from "./request-watch.ts";
import { ClaudeRunReader } from "./run-stream.ts";
import { sessionNames } from "./session-names.ts";
import { type HookName, SettingsFile } from "./settings.ts";
import { SkillFiles } from "./skill-files.ts";
import { PluginEval } from "./skill-eval.ts";
import { ToolServer } from "./tool-server.ts";
import { routeOfTranscriptFile, sessionTranscriptFile, subagentTranscriptFile, usageOfTranscriptFile } from "./usage.ts";
import { WorktreeLinks } from "./worktree-links.ts";

// A role_models of roles straight to pairs is the shape this host's files had before one table per host; it names no model list, as Claude Code takes a full ID or an alias.
registerHostModels(HOST_ID, { readsOldRoleModels: true, modelAlias: claudeAlias, isSettingWord, nativeModelPair, takesServer: true, takesApiKey: true, efforts: MODELS.efforts, isFullModelId: (model) => model.startsWith(FULL_MODEL_ID_PREFIX) });
registerCommandPair(HOST_ID, commandPair);
registerAppChats();

/** What the adapter is made of; each part is passed in, so a test can hand in its own. */
export type ClaudeCodeParts = {
  readonly toolServer: ToolServer;
  readonly settings: SettingsFile;
  readonly roleFiles: RoleFiles;
  readonly skillFiles: SkillFiles;
  readonly hooks: HookTranslator;
  readonly worktreeLinks: WorktreeLinks;
};

/** The parts as tmb ships them. */
export function defaultParts(): ClaudeCodeParts {
  const settings = new SettingsFile();
  return {
    toolServer: new ToolServer(),
    settings,
    roleFiles: new RoleFiles(),
    skillFiles: new SkillFiles(),
    hooks: new HookTranslator(settings, sessionTranscriptFile, subagentTranscriptFile, routeOfTranscriptFile),
    worktreeLinks: new WorktreeLinks(),
  };
}

export { LISTENER_LEASE_MS };
export { OAUTH_TOKEN_VARIABLE } from "./subscription.ts";

/** The session listener's hooks, typed against Claude Code's own hook names. */
const SESSION_LISTENER = {
  start: ["session-start"],
  // The Human's prompt, a guarded tool call and a subagent's stop each show the session is still in use.
  renew: ["user-prompt-submit", "pre-tool-use", "subagent-stop"],
  stop: ["session-end"],
  leaseMs: LISTENER_LEASE_MS,
} as const satisfies { start: readonly HookName[]; renew: readonly HookName[]; stop: readonly HookName[]; leaseMs: number };

const hooksNamed = (events: readonly string[]) => `the ${listed(events)} hook${events.length > 1 ? "s" : ""}`;

export class ClaudeCodeAdapter implements HostAdapter {
  readonly id = HOST_ID;
  readonly name = HOST_NAME;
  readonly modelFamily = MODEL_FAMILY;
  readonly subscriptionVendor = "anthropic";
  readonly command = HOST_COMMAND;
  readonly startWays = START_WAYS;
  readonly restartHost = RESTART_HOST;
  readonly reloadTools = RELOAD_TOOLS;
  readonly limits: HostLimits = {
    canDenyToolCall: true,
    modelPerRole: true,
    namesAgentOnToolCall: true,
    events: TMB_EVENT_TYPES,
  };
  readonly sessionText: SessionTextLimit = { cap: HOOK_TEXT_CAP, budget: SESSION_TEXT_BUDGET, unit: "characters" };
  readonly writeMarkers: readonly string[] = WRITE_MARKERS;
  readonly askHuman: AskHuman = { ...askUserQuestion, inSession };
  readonly recommendModels: ModelAdvice = claudeCodeModels;

  defaultRoleModel(): ReturnType<SettingsFile["defaultRoleModel"]> {
    return this.parts.settings.defaultRoleModel();
  }

  readonly evaluateSkill: SkillEvaluator;
  /** A project skill sits where Claude Code reads tmb's own, .claude/skills/<name>/SKILL.md; tmb's mark is its files' marker. */
  readonly projectSkills: ProjectSkillHost;
  /** The folders under .claude/skills and the agent files in .claude/agents, each agent file with whether tmb's mark opens it. */
  readonly teamFiles: TeamFilesHost;

  constructor(readonly parts: ClaudeCodeParts = defaultParts()) {
    this.evaluateSkill = new PluginEval(parts.toolServer);
    this.projectSkills = { skillFile: (projectDir, name) => parts.skillFiles.filePath(projectDir, name), isTmbSkill: isTmbFile };
    this.teamFiles = { skillFolders: (projectDir) => parts.skillFiles.folderNames(projectDir), agentFiles: (projectDir) => parts.roleFiles.agentFiles(projectDir) };
  }

  readonly botobEnrollment = botobEnrollment;
  readonly botobGroupPosts = botobGroupPosts;
  readonly sessionIdVariable = "CLAUDE_CODE_SESSION_ID";
  readonly conversationIdVariable = HOST_CONVERSATION_VARIABLE;

  /**
   * Claude Code sets CLAUDE_CODE_SESSION_ID in the stdio servers it starts. It is the id at spawn
   * time: after a /clear the server keeps naming the earlier session.
   */
  toolServerSessionId(env: Readonly<Record<string, string | undefined>>): string | null {
    const id = env[this.sessionIdVariable]?.trim();
    return id === undefined || id === "" ? null : id;
  }

  /** Claude Code sets CLAUDE_PROJECT_DIR for the tool server to the real project; a check runs in a task's worktree. */
  readonly apiKey = API_KEY;
  readonly openRouter = { ...OPENROUTER_API_KEY, requests: watchSession };
  readonly checkHiddenVariables: readonly string[] = ["CLAUDE_PROJECT_DIR"];

  readonly roleCommand = (role: RoleRun, prompt: string, folder: string, projectDir?: string): HostCommand => roleCommand(role, prompt, folder, projectDir, this.parts);
  readonly interactiveCommand = (role: RoleRun, prompt: string, folder: string, projectDir?: string): HostCommand => interactiveCommand(role, prompt, folder, projectDir, this.parts);
  readonly readSession = (hostSessionId: string, since?: string): SessionReading => this.parts.hooks.readingOf(transcriptOf(hostSessionId), since, undefined, true);
  readonly resume: NonNullable<HostAdapter["resume"]> = {
    command: (role, hostSessionId, prompt, folder, projectDir) => roleCommand(role, prompt, folder, projectDir, { ...this.parts, resumes: hostSessionId }),
    holds: (hostSessionId) => transcriptOf(hostSessionId) !== undefined,
    readSession: this.readSession,
  };
  readonly runReader = (continues?: boolean) => new ClaudeRunReader(continues);

  /** Runs `claude --version`, with no shell except `cmd.exe` for a Windows batch file, from PATH or from `searchPath` when given. */
  detect(searchPath?: string): HostDetection {
    return detectProgram(HOST_COMMAND, searchPath);
  }

  sessionProject(stdinText: string): string | null {
    return this.parts.hooks.projectOf(stdinText);
  }

  sessionId(stdinText: string): string | null {
    return this.parts.hooks.sessionIdOf(stdinText);
  }

  /** SessionStart starts it; UserPromptSubmit, PreToolUse and SubagentStop renew it; SessionEnd stops it; a 30-minute lease. */
  readonly sessionListener: SessionListenerHooks = SESSION_LISTENER;

  /** They end a subagent's run, the run a session claimed, and the session. */
  readonly endHooks: readonly HookName[] = ["subagent-stop", "stop", "session-end"];

  sessionTitle(stdinText: string): string | null {
    // Claude Code passes `session_title` at a session start when the Human named the session (`--name` or `/rename`).
    try {
      const title = (JSON.parse(stdinText) as { session_title?: unknown }).session_title;
      return typeof title === "string" && title.trim() !== "" ? title.trim() : null;
    } catch {
      return null;
    }
  }

  sessionNames(): ReadonlyMap<string, string> {
    return sessionNames();
  }

  setup(projectDir: string, tmbCommand: readonly string[], given?: readonly SubagentRole[]): string[] {
    const { toolServer, settings, roleFiles, skillFiles } = this.parts;
    const lines = setUpRecord(projectDir);
    // Read once the record is set up, so a record tmb cannot read is refused as one.
    const roles = given ?? projectSubagentRoles(projectDir, HOST_ID);

    const server = toolServer.register(projectDir, tmbCommand);
    const listing = toolServer.listing(projectDir);
    const isPrivate = listing !== "listed";
    const serverFile = isPrivate ? server.file : shown(projectDir, server.file);
    if (!server.changed) lines.push(`${serverFile} already registers the tmb tool server; nothing to add.`);
    else lines.push(server.created ? `Created ${serverFile} with the tmb tool server.` : `Registered the tmb tool server in ${serverFile}${isPrivate ? ", for this repo and you alone" : ""}.`);
    if (server.oldEntry === "kept, as git holds it") lines.push(`${FILES.mcpJson} in git has a tmb tool server of its own, so it was left as it is; Claude Code uses the private one first, and there is nothing to change.`);
    else if (server.oldEntry !== "none") lines.push(server.oldEntry === "file deleted" ? `Removed the earlier tmb tool server and the now-empty ${FILES.mcpJson}.` : `Removed the earlier tmb tool server from ${FILES.mcpJson}.`);
    // A .mcp.json that is no longer tmb's must show to git again, for a file the Human writes there later.
    if (isPrivate && !toolServer.tmbMade(projectDir)) releaseFromGit(projectDir, [{ path: toolServer.path(projectDir) }]);

    const installed = settings.install(projectDir, tmbCommand, listing);
    const file = shown(projectDir, installed.settingsFile);
    if (installed.serverDisabled) lines.push(`Took the tmb tool server off the enabled ${FILES.mcpJson} servers in ${file}: the private one needs no such line.`);
    if (!isPrivate) lines.push(installed.serverEnabled ? `Enabled the tmb tool server in ${file}.` : `${file} already enables the tmb tool server; nothing to add.`);
    lines.push(
      installed.hooksAdded.length > 0 ? `Added ${hooksNamed(installed.hooksAdded)} to ${file}.` : `${file} already has tmb's hooks; nothing to add.`,
    );
    if (installed.hooksRemoved.length > 0) lines.push(`Removed tmb's hooks this version no longer wires under ${listed(installed.hooksRemoved)} from ${file}.`);

    lines.push(...roleFiles.setUp(projectDir, roles), ...skillFiles.setUp(projectDir, SKILLS), ...keepHostOutOfGit(projectDir, HOST_NAME, this.gitTargets(projectDir)));
    return lines;
  }

  conflicts(projectDir: string): HostFileConflict[] {
    const { roleFiles, skillFiles } = this.parts;
    return [...roleFiles.conflicts(projectDir, projectSubagentRoles(projectDir, HOST_ID)), ...skillFiles.conflicts(projectDir, SKILLS)];
  }

  managesFile(projectDir: string, file: string): boolean {
    return this.parts.roleFiles.manages(projectDir, file) || this.parts.skillFiles.manages(projectDir, file);
  }

  /**
   * What tmb keeps out of git: the .mcp.json when tmb made it and the settings file when it wires
   * tmb's hooks, always; each agent file and skill folder of tmb's, unless tmb_files is shared; never
   * the .claude folder, where the Human keeps their own files.
   */
  gitTargets(projectDir: string): HostGitTargets {
    const { toolServer, settings, roleFiles, skillFiles } = this.parts;
    const skillFolders = skillFiles.owned(projectDir).filter((file) => path.basename(file) === FILES.skillFile).map((main) => ({ path: path.dirname(main), folder: true }));
    const machine: string[] = [];
    if (toolServer.tmbMade(projectDir)) machine.push(toolServer.path(projectDir));
    if (settings.wiresTmb(projectDir)) machine.push(settings.path(projectDir));
    return { machine: machine.map((file) => ({ path: file })), files: [...roleFiles.owned(projectDir).map((file) => ({ path: file })), ...skillFolders] };
  }

  /** tmb's agent and skill files, its .mcp.json when tmb made it, and the settings file when it wires tmb's hooks. */
  ownFiles(projectDir: string): string[] {
    const { toolServer, settings, roleFiles, skillFiles } = this.parts;
    const files = [...roleFiles.owned(projectDir), ...skillFiles.owned(projectDir)];
    if (toolServer.tmbMade(projectDir)) files.push(toolServer.path(projectDir));
    if (settings.wiresTmb(projectDir)) files.push(settings.path(projectDir));
    return files.map((file) => path.relative(projectDir, file).split(path.sep).join("/"));
  }

  writeRoles(projectDir: string, roles: readonly SubagentRole[]): string[] {
    return [...this.parts.roleFiles.setUp(projectDir, roles), ...keepHostOutOfGit(projectDir, HOST_NAME, this.gitTargets(projectDir))];
  }

  remove(projectDir: string): string[] {
    const { toolServer, settings, roleFiles, skillFiles } = this.parts;
    const lines: string[] = [];
    // Read before the files go: what is tmb's is told by the files themselves.
    const kept = this.gitTargets(projectDir);
    const keptOut = [...kept.machine, ...kept.files];

    const server = toolServer.unregister(projectDir);
    const mcpFile = shown(projectDir, server.file);
    if (server.privateFile !== null) lines.push(`Removed the tmb tool server from ${server.privateFile}.`);
    else if (!server.removed) lines.push(`No tmb tool server found in ${mcpFile}; nothing to remove.`);
    if (server.removed) lines.push(server.fileDeleted ? `Removed the tmb tool server and the now-empty ${mcpFile}.` : `Removed the tmb tool server from ${mcpFile}.`);

    // Role and skill files go first, so the settings file's removal can drop a folder they leave empty.
    lines.push(...roleFiles.tearDown(projectDir), ...skillFiles.tearDown(projectDir), ...this.parts.worktreeLinks.set(projectDir, []));

    const removed = settings.remove(projectDir);
    const file = shown(projectDir, removed.settingsFile);
    if (removed.hooksRemoved.length === 0 && !removed.serverDisabled) {
      lines.push(`No tmb hook or enabled tmb tool server found in ${file}; nothing to remove.`);
    } else {
      const hooks = removed.hooksRemoved.length > 0 && hooksNamed(removed.hooksRemoved);
      const what = listed([hooks, removed.serverDisabled && "the tmb tool server's enabled entry"].filter((part): part is string => !!part));
      lines.push(removed.fileDeleted ? `Removed ${what}, then the now-empty ${file}.` : `Removed ${what} from ${file}.`);
    }

    releaseHostFromGit(projectDir, keptOut);
    lines.push(...keptRecordLine(projectDir));
    return lines;
  }

  shareFolders(projectDir: string, folders: readonly string[]): string[] {
    return this.parts.worktreeLinks.set(projectDir, folders);
  }

  wiredCommand(projectDir: string): string[] | null {
    return this.parts.toolServer.wiredCommand(projectDir);
  }

  wiringGaps(projectDir: string, tmbCommand: readonly string[], sharedFolders: readonly string[] = []): string[] {
    const { toolServer, settings, roleFiles, skillFiles, worktreeLinks } = this.parts;
    return [
      ...toolServer.gaps(projectDir, tmbCommand),
      ...settings.gaps(projectDir, tmbCommand, toolServer.listing(projectDir)),
      ...worktreeLinks.gaps(projectDir, sharedFolders),
      ...roleFiles.gaps(projectDir, projectSubagentRoles(projectDir, HOST_ID)),
      ...skillFiles.gaps(projectDir, SKILLS),
    ];
  }

  answerHook(event: string, stdinText: string, run: HookRun): string | HookReply {
    return this.parts.hooks.answer(event, stdinText, run);
  }

  readUsage(transcriptFile: string | undefined): ModelUsage[] | null {
    return usageOfTranscriptFile(transcriptFile);
  }

  /** The last write of the subagent's own transcript, or of any of the session's. */
  lastActivity(target: ActivityTarget): Date | null {
    return lastActivityOf(target);
  }
}

export const adapter = new ClaudeCodeAdapter();

/** The shipped adapter's own parts, for code that works on one of Claude Code's files alone. */
export const { toolServer, settings: settingsFile, roleFiles, skillFiles } = adapter.parts;


registerSkillFile(HOST_ID, undefined, (projectDir) => adapter.parts.skillFiles.formerCreatorFile(projectDir), {
  file: adapter.projectSkills.skillFile,
  keptReferences: (dir, name) => adapter.parts.skillFiles.keptReferences(dir, name),
  reviewFallback: (dir, review) => adapter.parts.skillFiles.reviewFallback(dir, review),
  formerSkillFile: (dir, name, skill) => adapter.parts.skillFiles.formerSkillFile(dir, name, skill),
  hasMark: (text) => TMB_MARK.hasMark(text),
});
