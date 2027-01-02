// The Antigravity adapter: one class over small collaborators, each owning one of the host's files or
// formats. Its names, paths and keys are in host.ts. It wires tmb's tool server in .agents/mcp_config.json
// and its hooks in .agents/hooks.json, and writes tmb's subagent roles to .agents/agents and its skills to .agents/skills.
import { existsSync } from "node:fs";
import path from "node:path";
import { type ModelAdvice, type ProjectSkillHost, projectSubagentRoles, registerCommandPair, registerHostConversations, registerHostModels, registerSkillFile, type SessionReading, SKILLS, type SubagentRole, type TeamFilesHost, type RoleModel, SESSION_MODEL } from "../../engine/index.ts";
import { detectProgram, keepHostOutOfGit, keptRecordLine, modelAdviceOf, ONE_SESSION_CONVERSATIONS, releaseHostFromGit, setUpRecord, shown, SkillFiles, TmbMark } from "../common/index.ts";
import type { AskHuman, HookRun, HostAdapter, HostGitTargets, HostDetection, HostFileConflict, HostLimits, Leftover, SessionListenerHooks } from "../host-adapter.ts";
import { AntigravityAgentRoles } from "./agent-roles.ts";
import { askQuestion, inSession } from "./ask-question.ts";
import { runReadingOf } from "./conversations.ts";
import { readCreated, recordCreated } from "./created-marker.ts";
import { ANTIGRAVITY_EVENTS, AntigravityHookTranslator, NOTHING, sessionIdOfMeta } from "./hook.ts";
import { AntigravityHooksFile, type HookName } from "./hooks-json.ts";
import {
  ANTIGRAVITY_MODELS,
  CHECKSUM_LINE_PREFIX,
  FILES,
  geminiModelFamily,
  posixPath,
  HOST_COMMAND,
  HOST_ID,
  HOST_NAME,
  MODEL_ALIASES,
  INHERIT_MODEL,
  MODEL_FAMILY,
  MODEL_OFFERS,
  LISTENER_LEASE_MS,
  MARKERS,
  RELOAD_TOOLS,
  RESTART_HOST,
  START_WAYS,
} from "./host.ts";
import { agyLeftovers } from "./leftovers.ts";
import { AntigravityMcpConfig } from "./mcp-config.ts";
import { AntigravityRoleFiles, commandPair, modelAlias, modelCatalog, nativeModelPair, roleCommand, agentModel } from "./role-files.ts";
import { AntigravityRunReader } from "./run-stream.ts";
import { effortOfModel, plainPair } from "./transcript.ts";

// None of agy's files says how it is billed, so its runs are recorded as on a subscription, a user's own API key included.
// agy answers for an id its model list leaves out. An agent file has no key for an effort and takes only agy's two words
// for a model, so a role on any other pair starts by command, whose model id carries the effort.
registerHostModels(HOST_ID, { knownModels: ANTIGRAVITY_MODELS, modelAlias, modelCatalog, nativeModelPair, needsCommandForModel: (pair) => pair.model !== SESSION_MODEL && agentModel({ ...pair, name: "", configuredModel: true }) === INHERIT_MODEL, modelVariantEffort: (model) => effortOfModel(model) ?? undefined, takesNoEffort: true, isFullModelId: (model) => !MODEL_ALIASES.has(model), billedAs: "subscription" });
registerCommandPair(HOST_ID, commandPair);
registerHostConversations(HOST_ID, ONE_SESSION_CONVERSATIONS);

function onboardPair(pair: RoleModel): RoleModel {
  if (pair.server !== undefined || !ANTIGRAVITY_MODELS.includes(pair.model)) return pair;
  const model = geminiModelFamily(pair.model);
  const effort = effortOfModel(pair.model);
  return model === undefined || effort === null ? plainPair(pair) : { ...pair, model, effort };
}

/** tmb's mark on agy's skill files: a YAML comment right after the frontmatter's `---`, then the checksum line. */
export const SKILL_FILE_MARK = new TmbMark({ opening: ["---"], current: MARKERS.current, earlier: MARKERS.earlier, checksumPrefix: CHECKSUM_LINE_PREFIX });

/** What the adapter is made of; each part is passed in, so a test can hand in its own. */
export type AntigravityParts = {
  readonly toolServer: AntigravityMcpConfig;
  readonly hooksFile: AntigravityHooksFile;
  readonly hooks: AntigravityHookTranslator;
  readonly roleFiles: AntigravityRoleFiles;
  readonly skillFiles: SkillFiles;
};

/** The parts as tmb ships them. */
export function defaultParts(): AntigravityParts {
  return {
    toolServer: new AntigravityMcpConfig(),
    hooksFile: new AntigravityHooksFile(),
    hooks: new AntigravityHookTranslator(new AntigravityAgentRoles()),
    roleFiles: new AntigravityRoleFiles(),
    skillFiles: new SkillFiles({ skillsDir: FILES.skillsDir, skillFile: FILES.skillFile, mark: SKILL_FILE_MARK }),
  };
}

/** The session listener's hooks, typed against tmb's agy hook names. */
const SESSION_LISTENER = {
  start: ["session-start"],
  // A model call or a tool call shows the session is still in use.
  renew: ["pre-invocation", "pre-tool-use"],
  // agy has no session end event, and its Stop ends a turn, so the lease runs out instead.
  stop: [],
  leaseMs: LISTENER_LEASE_MS,
} as const satisfies { start: readonly HookName[]; renew: readonly HookName[]; stop: readonly HookName[]; leaseMs: number };

export class AntigravityAdapter implements HostAdapter {
  readonly id = HOST_ID;
  readonly name = HOST_NAME;
  readonly modelFamily = MODEL_FAMILY;
  readonly subscriptionVendor = "google";
  readonly command = HOST_COMMAND;
  readonly restartHost = RESTART_HOST;
  readonly reloadTools = RELOAD_TOOLS;
  readonly limits: HostLimits = {
    canDenyToolCall: true,
    modelPerRole: true,
    namesAgentOnToolCall: false,
    events: ANTIGRAVITY_EVENTS,
  };

  /** A project skill sits where agy reads tmb's own, .agents/skills/<name>/SKILL.md; tmb's mark is its files' marker. */
  readonly projectSkills: ProjectSkillHost;
  /** The folders under .agents/skills and the agent files in .agents/agents, each agent file with whether tmb's mark opens it. */
  readonly teamFiles: TeamFilesHost;

  constructor(readonly parts: AntigravityParts = defaultParts()) {
    this.projectSkills = { skillFile: (projectDir, name) => parts.skillFiles.filePath(projectDir, name), isTmbSkill: (file) => parts.skillFiles.isTmbFile(file) };
    this.teamFiles = { skillFolders: (projectDir) => parts.skillFiles.folderNames(projectDir), agentFiles: (projectDir) => parts.roleFiles.agentFiles(projectDir) };
  }

  readonly askHuman: AskHuman = { ...askQuestion, inSession };
  readonly recommendModels: ModelAdvice = modelAdviceOf(
    MODEL_OFFERS.map((offer) => ({ ...offer, ...onboardPair(offer) })),
    undefined,
    onboardPair,
  );
  readonly roleCommand = roleCommand;
  readonly runReader = () => new AntigravityRunReader();
  readonly readSession = (hostSessionId: string): SessionReading => runReadingOf(hostSessionId);

  /** Runs `agy --version`, with no shell, from PATH or from `searchPath` when given. */
  detect(searchPath?: string): HostDetection {
    return detectProgram(HOST_COMMAND, searchPath);
  }

  setup(projectDir: string, tmbCommand: readonly string[], given?: readonly SubagentRole[]): string[] {
    const lines = setUpRecord(projectDir);
    // Read once the record is set up, so a record tmb cannot read is refused as one.
    const roles = given ?? projectSubagentRoles(projectDir, HOST_ID);
    const rootExisted = existsSync(path.join(projectDir, FILES.agentsRoot));
    const server = this.parts.toolServer.register(projectDir, tmbCommand);
    const configFile = shown(projectDir, server.file);
    if (!server.changed) lines.push(`${configFile} already registers the tmb tool server; nothing to add.`);
    else lines.push(server.created ? `Created ${configFile} with the tmb tool server.` : `Registered the tmb tool server in ${configFile}.`);
    if (!rootExisted && existsSync(path.join(projectDir, FILES.agentsRoot))) recordCreated(projectDir, { folder: true });

    const hooks = this.parts.hooksFile.install(projectDir, tmbCommand);
    const hooksFile = shown(projectDir, hooks.file);
    if (!hooks.changed) lines.push(`${hooksFile} already wires tmb's hooks; nothing to add.`);
    else lines.push(hooks.created ? `Created ${hooksFile} with tmb's hooks.` : `Wrote tmb's hooks to ${hooksFile}.`);

    lines.push(...this.parts.roleFiles.setUp(projectDir, roles), ...this.parts.skillFiles.setUp(projectDir, SKILLS), ...keepHostOutOfGit(projectDir, HOST_NAME, this.gitTargets(projectDir)));
    return lines;
  }

  /**
   * What tmb keeps out of git: the config and hooks files when tmb made them, always; each agent file
   * and skill folder of tmb's, unless tmb_files is shared; never the .agents folder, where the Human keeps their own files.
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

  /** Writes the roles to .agents/agents as setup does, and keeps each agent file of tmb's out of git. */
  writeRoles(projectDir: string, roles: readonly SubagentRole[]): string[] {
    return [...this.parts.roleFiles.setUp(projectDir, roles), ...keepHostOutOfGit(projectDir, HOST_NAME, this.gitTargets(projectDir))];
  }

  /** The agent and skill files of tmb's the Human edited since tmb wrote them, kept as theirs. */
  conflicts(projectDir: string): HostFileConflict[] {
    const { roleFiles, skillFiles } = this.parts;
    return [...roleFiles.conflicts(projectDir, projectSubagentRoles(projectDir, HOST_ID)), ...skillFiles.conflicts(projectDir, SKILLS)];
  }

  managesFile(projectDir: string, file: string): boolean {
    return this.parts.roleFiles.manages(projectDir, file) || this.parts.skillFiles.manages(projectDir, file);
  }

  /** tmb's agent and skill files, the config file when it holds tmb's tool server, and the hooks file when it holds tmb's hooks. */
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
    // Agent and skill files go first, so the config's removal can drop the .agents folder they leave empty.
    const lines = [...roleFiles.tearDown(projectDir), ...skillFiles.tearDown(projectDir)];
    // The hooks go before the config too: its removal settles the folder and the marker.
    const hooks = this.parts.hooksFile.remove(projectDir);
    const hooksFile = shown(projectDir, hooks.file);
    if (hooks.removed) lines.push(hooks.fileDeleted ? `Removed tmb's hooks and the now-empty ${hooksFile}.` : `Removed tmb's hooks from ${hooksFile}.`);
    const server = this.parts.toolServer.unregister(projectDir);
    const configFile = shown(projectDir, server.file);
    if (!server.removed) lines.push(`No tmb tool server found in ${configFile}; nothing to remove.`);
    else lines.push(server.fileDeleted ? `Removed the tmb tool server and the now-empty ${configFile}.` : `Removed the tmb tool server from ${configFile}.`);
    if (server.folderDeleted) lines.push(`Removed the now-empty ${FILES.agentsRoot}/ tmb created.`);
    releaseHostFromGit(projectDir, keptOut);
    lines.push(...keptRecordLine(projectDir));
    return lines;
  }

  readonly startWays = START_WAYS;

  leftovers(): Leftover[] {
    return agyLeftovers();
  }

  wiredCommand(projectDir: string): string[] | null {
    return this.parts.toolServer.wiredCommand(projectDir);
  }

  /** agy names the main agent's conversation in each tool call's `_meta`, the same id its hooks give as rootConversationId. */
  toolCallSessionId(meta: unknown): string | null {
    return sessionIdOfMeta(meta);
  }

  answerHook(event: string, stdinText: string, run: HookRun): string {
    return this.parts.hooks.answer(event, stdinText, run);
  }

  readonly nothingToSay = NOTHING;

  sessionProject(stdinText: string): string | null {
    return this.parts.hooks.projectOf(stdinText);
  }

  sessionId(stdinText: string): string | null {
    return this.parts.hooks.sessionIdOf(stdinText);
  }

  /** SessionStart starts it; PreInvocation and PreToolUse renew it; nothing stops it, so its 30-minute lease runs out. */
  readonly sessionListener: SessionListenerHooks = SESSION_LISTENER;

  /** One Stop ends a subagent's run and the main agent's turn, which ends its session's row. */
  readonly endHooks: readonly HookName[] = ["stop"];
}

export const adapter = new AntigravityAdapter();

registerSkillFile(HOST_ID, undefined, (projectDir) => adapter.parts.skillFiles.formerCreatorFile(projectDir), {
  file: adapter.projectSkills.skillFile,
  keptReferences: (dir, name) => adapter.parts.skillFiles.keptReferences(dir, name),
  reviewFallback: (dir, review) => adapter.parts.skillFiles.reviewFallback(dir, review),
  formerSkillFile: (dir, name, skill) => adapter.parts.skillFiles.formerSkillFile(dir, name, skill),
  hasMark: (text) => SKILL_FILE_MARK.hasMark(text),
});
