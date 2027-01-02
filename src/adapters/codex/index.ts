// The Codex adapter: one class over small collaborators, each owning one of the host's files or
// formats. Its names, paths and keys are in host.ts. It wires tmb's tool server and hooks in the user's
// Codex folder, once for all projects, and writes tmb's subagent roles to the project's .codex/agents and its skills to .agents/skills.
import { existsSync, readdirSync, rmdirSync } from "node:fs";
import path from "node:path";
import { type ActivityTarget, type ModelAdvice, type ProjectSkillHost, projectSubagentRoles, registerCommandPair, registerHostConversations, registerHostModels, registerSkillFile, releaseFromGit, type SessionReading, SKILLS, type SubagentRole, type TeamFilesHost, configuredRoleModel, SESSION_MODEL } from "../../engine/index.ts";
import { detectProgram, keepHostOutOfGit, keptRecordLine, listed, modelAdviceOf, ONE_SESSION_CONVERSATIONS, releaseHostFromGit, setUpRecord, shown, SkillFiles, TmbMark } from "../common/index.ts";
import type { ApiKeyRule, AskHuman, BotobGroupPosts, HookReply, HookRun, HostAdapter, HostDetection, HostFileConflict, HostGitTargets, HostLimits, HostStart, Leftover, MachineWiring, SessionListenerHooks, SessionTextLimit, SkippedHooks } from "../host-adapter.ts";
import { lastActivityOf, rolloutOf } from "./activity.ts";
import { requestUserInput } from "./ask-user.ts";
import { isCurrentUserRollout } from "./botob-rollout.ts";
import { CodexConfigFile } from "./config-toml.ts";
import { clearCreated, forgetWiringFiles, readCreated, recordCreated } from "./created-marker.ts";
import { CODEX_EVENTS, CodexHookTranslator, isSubagentMeta, sessionIdOfMeta, sessionStartInputOf } from "./hook.ts";
import { CODEX_POSTS_HOOK, CodexHooksFile, type HookName, type HooksJson } from "./hooks-json.ts";
import { HOOKS_LIST_TIMEOUT_MS, START_HOOKS_LIST_TIMEOUT_MS, tmbHookStates, untrustedEvents } from "./hooks-trust.ts";
import { API_KEY, API_RUN, CHECKSUM_LINE_PREFIX, CODEX_MODELS, FILES, CODEX_POSTS_MAX_BYTES, HOOK_TEXT_CAP_BYTES, posixPath, HOST_COMMAND, HOST_ID, HOST_NAME, KEY_REFUSED, MODEL_FAMILY, MODEL_OFFERS, LISTENER_LEASE_MS, MARKERS, RELOAD_TOOLS, RESTART_HOST, SESSION_TEXT_BUDGET_BYTES, spawnNameOf, START_NOTES, startWaysOf, trustHooks, turnOnHooks, USER_FOLDER, codexModelFamily, OPENROUTER_API_KEY, OPENROUTER_RUN } from "./host.ts";
import { codexModelCatalog, codexModelProvider } from "./model-catalog.ts";
import { appFolders, codexProgram, typedCommand } from "./program.ts";
import { projectHooksAct } from "./project-hooks.ts";
import { CodexRoleFiles, commandPair, interactiveCommand, nativeModelPair, roleCommand } from "./role-files.ts";
import { CodexRunReader } from "./run-stream.ts";
import { sessionReadingOf, watchThread } from "./rollout.ts";
import { codexLeftovers } from "./sandbox.ts";
import { sessionNames } from "./session-names.ts";
import { hooksNamed, missingHooksLine, UserWideWiring } from "./user-wide.ts";

// `agentFileWins`: Codex sets the model and effort that the spawn_agent call names, then puts the role's own over them
// (openai/codex at rust-v0.179.0: prepare_agent_spawn_config in codex-rs/core/src/agent/child_config.rs, lines 70-94, and
// build_next_config in codex-rs/core/src/agent/role.rs, lines 184-192).
registerHostModels(HOST_ID, { knownModels: CODEX_MODELS, modelCatalog: codexModelCatalog, modelProvider: codexModelProvider, nativeModelPair, agentFileWins: true, needsCommandForModel: ({ model }) => model !== SESSION_MODEL && !CODEX_MODELS.includes(model), takesServer: true, takesApiKey: true, noOpenRouterPin: OPENROUTER_RUN.noPin });
registerCommandPair(HOST_ID, commandPair);
registerHostConversations(HOST_ID, ONE_SESSION_CONVERSATIONS);
// Codex looks for skills from the folder it runs in up to its git root, which for a worktree is the worktree itself.

/** tmb's mark on Codex's skill files: a YAML comment right after the frontmatter's `---`, then the checksum line. */
export const SKILL_FILE_MARK = new TmbMark({ opening: ["---"], current: MARKERS.current, earlier: MARKERS.earlier, checksumPrefix: CHECKSUM_LINE_PREFIX });

/** What the adapter is made of; each part is passed in, so a test can hand in its own. */
export type CodexParts = {
  readonly userWide: UserWideWiring;
  /** The project's own config and hooks files, where an earlier build kept the wiring. */
  readonly toolServer: CodexConfigFile;
  readonly hooksFile: CodexHooksFile;
  readonly hooks: CodexHookTranslator;
  readonly roleFiles: CodexRoleFiles;
  readonly skillFiles: SkillFiles;
  /** The folders that may hold the ChatGPT desktop app, read at each lookup. */
  readonly appFolders: () => readonly string[];
};

/** The parts as tmb ships them. */
export function defaultParts(): CodexParts {
  const configs = { userWide: new UserWideWiring(), toolServer: new CodexConfigFile() };
  return {
    ...configs,
    hooksFile: new CodexHooksFile(),
    hooks: new CodexHookTranslator((projectDir) => codexLeftovers(projectDir, configs)),
    roleFiles: new CodexRoleFiles(),
    skillFiles: new SkillFiles({ skillsDir: FILES.skillsDir, skillFile: FILES.skillFile, mark: SKILL_FILE_MARK }),
    appFolders,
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

export class CodexAdapter implements HostAdapter {
  readonly id = HOST_ID;
  readonly name = HOST_NAME;
  readonly modelFamily = MODEL_FAMILY;
  readonly subscriptionVendor = "openai";
  readonly command = HOST_COMMAND;
  readonly restartHost = RESTART_HOST;
  readonly reloadTools = RELOAD_TOOLS;
  /** Codex's rollout names the surface, so no variable does. */
  readonly limits: HostLimits = {
    canDenyToolCall: true,
    modelPerRole: true,
    namesAgentOnToolCall: true,
    events: CODEX_EVENTS,
  };
  readonly sessionText: SessionTextLimit = { cap: HOOK_TEXT_CAP_BYTES, budget: SESSION_TEXT_BUDGET_BYTES, unit: "bytes" };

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

  /** No variable that Codex sets for the commands it runs is known, so no command knows that it runs in a session. */
  readonly askHuman: AskHuman = { ...requestUserInput, inSession: () => false };
  readonly recommendModels: ModelAdvice = modelAdviceOf(MODEL_OFFERS.map((offer) => ({ ...offer, model: codexModelFamily(offer.model) ?? offer.model, fullId: offer.model })));

  defaultRoleModel(): ReturnType<typeof configuredRoleModel> {
    const { model, model_reasoning_effort } = this.parts.userWide.config.settings();
    return configuredRoleModel(model, model_reasoning_effort);
  }

  readonly roleCommand = roleCommand;
  readonly apiKey: ApiKeyRule = {
    ...API_KEY,
    refusesKey: (error) => KEY_REFUSED.test(error),
    spending: { provider: API_RUN.recordedProvider, vendor: API_RUN.vendor, watch: watchThread },
  };
  readonly openRouter: NonNullable<HostAdapter["openRouter"]> = { ...OPENROUTER_API_KEY, refusesKey: (error) => KEY_REFUSED.test(error), requests: watchThread };
  readonly interactiveCommand = interactiveCommand;
  /** The instruction shares the session start's byte budget with the role and the state. */
  readonly namesInToolCall = true;
  readonly readSession = (hostSessionId: string, since?: string): SessionReading => sessionReadingOf(rolloutOf(hostSessionId), since, true);
  readonly resume: NonNullable<HostAdapter["resume"]> = {
    command: (role, hostSessionId, prompt, folder, projectDir) => roleCommand(role, prompt, folder, projectDir, hostSessionId),
    holds: (hostSessionId) => rolloutOf(hostSessionId) !== null,
    readSession: this.readSession,
  };
  readonly runReader = (continues?: boolean) => new CodexRunReader(continues);

  /** Codex's program: from `searchPath` alone when given, else from PATH or the ChatGPT desktop app. */
  private program(searchPath?: string): string | null {
    return searchPath === undefined ? codexProgram(process.env.PATH ?? "", this.parts.appFolders()) : codexProgram(searchPath, []);
  }

  /** Runs `codex --version`, with no shell. */
  detect(searchPath?: string): HostDetection {
    const program = this.program(searchPath);
    return program === null ? { installed: false } : detectProgram(program);
  }

  /** What the user types to open Codex's command line. */
  private typedCommand(): string {
    return typedCommand(process.env.PATH ?? "", this.parts.appFolders());
  }

  /** Asks Codex whether it runs tmb's session start hook, which it does once the user trusted it; the desktop app never asks them to. */
  async hooksNotRun(projectDir: string): Promise<string | null> {
    const { userWide, toolServer } = this.parts;
    // A server no config here starts comes from a Codex folder this process does not see, whose hooks Codex would not list.
    if (!userWide.config.registers() && !toolServer.registers(projectDir)) return null;
    const program = this.program();
    if (program === null) return null;
    const start = (await tmbHookStates(program, projectDir))?.find(({ name }) => name === "session-start");
    if (start === undefined || start.runs) return null;
    return (start.trusted ? turnOnHooks : trustHooks)(this.typedCommand());
  }

  private isWired(projectDir: string): boolean {
    return this.wiredInProject(projectDir) || this.parts.userWide.wires(projectDir);
  }

  /** The hooks file whose hooks of tmb's act in the project: its own while that wires any, for which the shared ones stay silent, else the user's. */
  private actingHooks(projectDir: string): HooksJson {
    const { userWide, hooksFile } = this.parts;
    const own = hooksFile.hooks(projectDir);
    return !userWide.isInside(projectDir) && own.wiresUnshared() && projectHooksAct(projectDir) ? own : userWide.hooks;
  }

  groupPostsGap(projectDir: string): string | null {
    if (!this.isWired(projectDir)) return null;
    try {
      const hooks = this.actingHooks(projectDir);
      return hooks.missingNames().includes(CODEX_POSTS_HOOK) ? missingHooksLine(hooks) : null;
    } catch {
      return null;
    }
  }

  /** The hooks of tmb's that the acting file lacks, which nobody can trust; none when that cannot be read. */
  private unwiredHooks(projectDir: string): readonly HookName[] {
    try {
      return this.actingHooks(projectDir).missingNames();
    } catch {
      return [];
    }
  }

  async skippedHooks(projectDir: string, atStart = false): Promise<SkippedHooks[]> {
    if (!this.isWired(projectDir)) return [];
    const program = this.program();
    const unwired = this.unwiredHooks(projectDir);
    const timeoutMs = atStart ? START_HOOKS_LIST_TIMEOUT_MS : HOOKS_LIST_TIMEOUT_MS;
    const states = ((program === null ? null : await tmbHookStates(program, projectDir, timeoutMs)) ?? []).filter(({ name }) => !unwired.includes(name));
    const untrusted = untrustedEvents(states);
    const groupPosts = states.some(({ name, trusted }) => name === CODEX_POSTS_HOOK && !trusted);
    const turnedOff = states.filter(({ name, trusted, runs }) => name === CODEX_POSTS_HOOK && trusted && !runs).map(({ event }) => event);
    return [
      ...(untrusted.length === 0 ? [] : [{ why: "untrusted", events: untrusted, groupPosts, fix: trustHooks(this.typedCommand()) } as const]),
      ...(turnedOff.length === 0 ? [] : [{ why: "turned_off", events: turnedOff, groupPosts: true, fix: turnOnHooks(this.typedCommand()) } as const]),
    ];
  }

  sessionStartInput(meta: unknown, folder: string): string {
    return sessionStartInputOf(meta, folder);
  }

  isSubagentCall(meta: unknown): boolean {
    return isSubagentMeta(meta);
  }

  /**
   * Wires the project through tmb's one entry in the user's Codex folder, and takes the wiring an earlier
   * build left out of the project's own files: Codex runs the hooks of every file, and the shared ones
   * stay silent while the project has its own.
   */
  setup(projectDir: string, tmbCommand: readonly string[], given?: readonly SubagentRole[]): string[] {
    const { userWide, toolServer, hooksFile } = this.parts;
    // Every file is read before the first write, so one tmb cannot read leaves all of them as they are.
    userWide.check();
    toolServer.check(projectDir);
    hooksFile.check(projectDir);
    const lines = setUpRecord(projectDir);
    // Read once the record is set up, so a record tmb cannot read is refused as one.
    const roles = given ?? projectSubagentRoles(projectDir, HOST_ID);
    lines.push(...userWide.register(projectDir, tmbCommand), ...this.moveOutOfProject(projectDir), ...this.writeProjectFiles(projectDir, roles));
    return lines;
  }

  /**
   * As setup, but moves nothing: wiring in the project's own files stays there. Codex runs no hook the
   * Human has not reviewed, so hooks moved with no one watching would leave tmb's gates off, unsaid. For the same reason it
   * leaves the user-wide entry alone when another program is named there.
   */
  refresh(projectDir: string, tmbCommand: readonly string[]): string[] {
    const { userWide, toolServer, hooksFile } = this.parts;
    const lines = setUpRecord(projectDir);
    const roles = projectSubagentRoles(projectDir, HOST_ID);
    if (this.wiredInProject(projectDir)) {
      toolServer.check(projectDir);
      hooksFile.check(projectDir);
      const server = toolServer.register(projectDir, tmbCommand);
      const configFile = shown(projectDir, server.file);
      if (!server.changed) lines.push(`${configFile} already registers the tmb tool server; nothing to add.`);
      else lines.push(server.created ? `Created ${configFile} with the tmb tool server.` : `Registered the tmb tool server in ${configFile}.`);
      const hooks = hooksFile.install(projectDir, tmbCommand);
      const file = shown(projectDir, hooks.file);
      if (hooks.hooksAdded.length === 0) lines.push(`${file} already wires tmb's hooks; nothing to add.`);
      else lines.push(hooks.created ? `Created ${file} with ${hooksNamed(hooks.hooksAdded)}.` : `Added ${hooksNamed(hooks.hooksAdded)} to ${file}.`);
    } else if (userWide.lists(projectDir) && userWide.wires(projectDir)) {
      if (userWide.runsAnother(tmbCommand)) lines.push(`Codex's entry in ${userWide.folder()}, which projects share, runs another tmb program, and only init changes that; nothing to change.`);
      else lines.push(...userWide.register(projectDir, tmbCommand));
    }
    lines.push(...this.writeProjectFiles(projectDir, roles));
    return lines;
  }

  /** Whether the project's own .codex files hold any of tmb's wiring; never when that folder is the user's Codex folder too. */
  private wiredInProject(projectDir: string): boolean {
    const { userWide, toolServer, hooksFile } = this.parts;
    return !userWide.isInside(projectDir) && (toolServer.registers(projectDir) || hooksFile.wiresTmb(projectDir));
  }

  /** A project not on the user-wide entry, or on one that lacks a hook of tmb's or runs two programs, or with wiring in its own files too, is set up again by a plain init. */
  needsSetup(projectDir: string): boolean {
    return !this.parts.userWide.wiresFully(projectDir) || this.wiredInProject(projectDir);
  }

  /** Takes tmb's table and hooks out of the project's own files, which then show to git again unless tmb deleted them. */
  private moveOutOfProject(projectDir: string): string[] {
    const { userWide, toolServer, hooksFile } = this.parts;
    const lines: string[] = [];
    if (!userWide.isInside(projectDir)) {
      const committed: string[] = [];
      const hooks = hooksFile.takeOut(projectDir);
      const hooksShown = shown(projectDir, hooks.file);
      if (hooks.hooksRemoved.length > 0) lines.push(hooks.fileDeleted ? `Removed tmb's earlier hooks and the now-empty ${hooksShown}.` : `Removed tmb's earlier hooks from ${hooksShown}.`);
      if (hooks.heldByGit) committed.push(hooksShown);
      const server = toolServer.takeOut(projectDir);
      const configShown = shown(projectDir, server.file);
      if (server.removed) lines.push(server.fileDeleted ? `Removed the earlier tmb tool server and the now-empty ${configShown}.` : `Removed the earlier tmb tool server from ${configShown}.`);
      if (server.heldByGit) committed.push(configShown);
      if (committed.length > 0) lines.push(`git holds tmb's wiring in ${listed(committed)}, so its removal shows in git status; commit it, or a new checkout brings it back.`);
    }
    const made = readCreated(projectDir);
    if (made.config || made.hooks) {
      forgetWiringFiles(projectDir);
      releaseFromGit(projectDir, [FILES.config, FILES.hooks].map((file) => ({ path: path.join(projectDir, file) })));
    }
    return lines;
  }

  /** Writes tmb's roles and skills into the project, records the .codex folder when that made it, and keeps them out of git. */
  private writeProjectFiles(projectDir: string, roles: readonly SubagentRole[]): string[] {
    const folder = path.join(projectDir, FILES.codexDir);
    const existed = existsSync(folder);
    const lines = this.parts.roleFiles.setUp(projectDir, roles);
    if (!existed && existsSync(folder)) recordCreated(projectDir, { folder: true });
    lines.push(...this.writeSkills(projectDir), ...keepHostOutOfGit(projectDir, HOST_NAME, this.gitTargets(projectDir)));
    return lines;
  }

  /**
   * What tmb keeps out of git: the project's own config and hooks files while they are an earlier build's of tmb's, always; each agent file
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

  managesFile(projectDir: string, file: string): boolean {
    return this.parts.roleFiles.manages(projectDir, file) || this.parts.skillFiles.manages(projectDir, file);
  }

  /** tmb's agent and skill files, and the project's own config and hooks files while an earlier build's wiring is in them. */
  ownFiles(projectDir: string): string[] {
    const { userWide, roleFiles, skillFiles } = this.parts;
    const files = [...roleFiles.owned(projectDir), ...skillFiles.owned(projectDir)].map((file) => posixPath(path.relative(projectDir, file)));
    if (userWide.isInside(projectDir)) return files;
    if (this.parts.toolServer.registers(projectDir)) files.push(FILES.configPosixPath);
    if (this.parts.hooksFile.wiresTmb(projectDir)) files.push(FILES.hooksPosixPath);
    return files;
  }

  /** What `tmb doctor` finds missing or stale among tmb's agent and skill files and in its user-wide entry, one line each. Reads only. */
  wiringGaps(projectDir: string): string[] {
    const { userWide, roleFiles, skillFiles } = this.parts;
    // The user's file holds hooks not marked as shared when an earlier build wired the home folder as a project; those do not stay silent.
    const twice = !userWide.isInside(projectDir) && this.parts.hooksFile.wiresTmb(projectDir) && projectHooksAct(projectDir) && userWide.hooks.wiresUnshared();
    return [
      ...userWide.gaps(projectDir),
      ...(twice ? [`both ${FILES.hooks} and ${userWide.hooks.file} wire tmb's hooks, so Codex runs each of them twice here`] : []),
      ...roleFiles.gaps(projectDir, projectSubagentRoles(projectDir, HOST_ID)),
      ...skillFiles.gaps(projectDir, SKILLS),
    ];
  }

  remove(projectDir: string): string[] {
    const { userWide, roleFiles, skillFiles, toolServer, hooksFile } = this.parts;
    // A user's file tmb cannot read stops the removal before anything of the project's goes.
    if (userWide.lists(projectDir)) userWide.check();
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
    const released = userWide.release(projectDir);
    lines.push(...released);
    if (userWide.isInside(projectDir)) clearCreated(projectDir);
    else {
      // The hooks go first: the config's removal then deletes the folder tmb created, when left empty, and the marker.
      const hooks = hooksFile.remove(projectDir);
      const file = shown(projectDir, hooks.file);
      if (hooks.hooksRemoved.length > 0) lines.push(hooks.fileDeleted ? `Removed ${hooksNamed(hooks.hooksRemoved)} and the now-empty ${file}.` : `Removed ${hooksNamed(hooks.hooksRemoved)} from ${file}.`);
      const server = toolServer.unregister(projectDir);
      const configFile = shown(projectDir, server.file);
      if (server.removed) lines.push(server.fileDeleted ? `Removed the tmb tool server and the now-empty ${configFile}.` : `Removed the tmb tool server from ${configFile}.`);
      else if (released.length === 0) lines.push(`No tmb tool server found in ${configFile}; nothing to remove.`);
      if (server.folderDeleted) lines.push(`Removed the now-empty ${FILES.codexDir}/ tmb created.`);
    }
    releaseHostFromGit(projectDir, keptOut);
    lines.push(...keptRecordLine(projectDir));
    return lines;
  }

  machineWiring(): MachineWiring | null {
    return this.parts.userWide.machineWiring();
  }

  removeMachineWiring(): string[] {
    return this.parts.userWide.takeOut();
  }

  /** Asks Codex whether the user trusted all of tmb's hooks: until then its command line, which asks for that, comes first. */
  async startNow(projectDir: string): Promise<HostStart> {
    const program = this.program();
    const states = program === null ? null : await tmbHookStates(program, projectDir);
    const untrusted = states === null ? undefined : untrustedEvents(states);
    const ways = startWaysOf(this.typedCommand(), untrusted?.length === 0);
    if (untrusted === undefined) return { ways, said: "Codex did not say whether tmb's hooks are trusted." };
    return { ways, said: untrusted.length === 0 ? "Codex says that tmb's hooks are trusted." : `Codex says that these hooks of tmb's are not trusted: ${listed(untrusted)}.` };
  }

  readonly startNotes = START_NOTES;

  leftovers(projectDir: string): Leftover[] {
    return codexLeftovers(projectDir, this.parts);
  }

  /** The command of the project's own files; null when they wire none, or are the user's. */
  private ownCommand(projectDir: string): string[] | null {
    const { userWide, toolServer } = this.parts;
    return userWide.isInside(projectDir) ? null : toolServer.wiredCommand(projectDir);
  }

  /** The command of the project's own files, else of the user-wide entry when its list names the project. */
  wiredCommand(projectDir: string): string[] | null {
    return this.ownCommand(projectDir) ?? this.parts.userWide.wiredCommand(projectDir);
  }

  sharesWiring(projectDir: string): boolean {
    return this.ownCommand(projectDir) === null && this.parts.userWide.wires(projectDir);
  }

  /** Codex names the session of each tool call in its `_meta.sessionId`, the same id its hooks give as session_id. */
  toolCallSessionId(meta: unknown): string | null {
    return sessionIdOfMeta(meta);
  }

  answerHook(event: string, stdinText: string, run: HookRun): string | HookReply {
    return this.parts.hooks.answer(event, stdinText, run);
  }

  sharedHookStaysSilent(stdinText: string): boolean {
    return this.parts.hooks.projectHooksAct(stdinText);
  }

  sessionProject(stdinText: string): string | null {
    return this.parts.hooks.projectOf(stdinText);
  }

  sessionId(stdinText: string): string | null {
    return this.parts.hooks.sessionIdOf(stdinText);
  }

  botobHookEvidence(event: string, stdinText: string) {
    return this.parts.hooks.botobHookEvidence(event, stdinText);
  }

  readonly provesBotobSession = isCurrentUserRollout;
  readonly botobGroupPosts: BotobGroupPosts = { hook: CODEX_POSTS_HOOK, maxBytes: CODEX_POSTS_MAX_BYTES, givesMessages: true };

  userFolder(env: Readonly<Record<string, string | undefined>>, home: string): string | null {
    const folder = env[USER_FOLDER.variable] ?? path.join(home, USER_FOLDER.name);
    return path.isAbsolute(folder) ? folder : null;
  }

  sessionNames(): ReadonlyMap<string, string> {
    return sessionNames();
  }

  /** The last write of the thread's rollout. */
  lastActivity(target: ActivityTarget): Date | null {
    return lastActivityOf(target);
  }

  /** SessionStart starts it; UserPromptSubmit and PreToolUse renew it; SessionEnd stops it; a 30-minute lease. */
  readonly sessionListener: SessionListenerHooks = SESSION_LISTENER;

  /** They end a subagent's run, the run a session claimed, and the session. */
  readonly endHooks: readonly HookName[] = ["subagent-stop", "stop", "session-end"];
}

export const adapter = new CodexAdapter();

registerSkillFile(HOST_ID, (projectDir, name) => adapter.parts.skillFiles.filePath(projectDir, name), (projectDir) => adapter.parts.skillFiles.formerCreatorFile(projectDir), {
  file: adapter.projectSkills.skillFile,
  keptReferences: (dir, name) => adapter.parts.skillFiles.keptReferences(dir, name),
  reviewFallback: (dir, review) => adapter.parts.skillFiles.reviewFallback(dir, review),
  formerSkillFile: (dir, name, skill) => adapter.parts.skillFiles.formerSkillFile(dir, name, skill),
  hasMark: (text) => SKILL_FILE_MARK.hasMark(text),
});
