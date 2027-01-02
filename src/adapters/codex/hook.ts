// Codex's hooks in, the engine's events out; the engine's answers back as Codex reads a hook: plain
// text on stdout for the model, and for a deny or a held turn exit code 2 with the reason on stderr.
import { costUnderModel, type Decision, decide, type EndedAgentReader, handleEvent, LOCAL_PROVIDER, localRoleInstruction, MAIN_AGENT, openProjectStore, PLANNER_ROLE, projectRootOf, projectSubagentRoles, requestsUnderModel, type SpawnNameKind, startableSpawns, type TmbEvent, type TmbEventType } from "../../engine/index.ts";
import type { BotobHookEvidence, HookReply, HookRun, Leftover } from "../host-adapter.ts";
import { calledTool, isObject, type JsonObject, leftoversTexts, RUN_TOOL_NAMES, TASK_CLOSE_TOOL_NAME, TASK_NAMING_TOOL_NAMES, TOOL_CALL_TOOL } from "../common/index.ts";
import { rolloutOf } from "./activity.ts";
import { CODEX_POSTS_HOOK, type HookName } from "./hooks-json.ts";
import { projectHooksAct } from "./project-hooks.ts";
import { agentModel, nativeModelPair } from "./role-files.ts";
import { openCardsOf, readRollout, RunRollout, sessionReadingOf, spawnOfRollout, turnTimesOf } from "./rollout.ts";
import { ASK_USER_NOTE, ASK_WAIT_MS, DEFAULT_SUBAGENT, DENY_EXIT_CODE, EDIT_TOOL, HOLD_LIMIT, holdReason, HOST_ID, LOCAL_RUN, MODEL_FAMILY, SESSION_TEXT_BUDGET_BYTES, SPAWN_AGENT_TOOLS, SPAWN_DENY_NOTE, SPAWN_FIELDS, spawnNameOf, START_SUBAGENT_NOTE, legacySpawnTarget, toolName } from "./host.ts";
import { sessionNames } from "./session-names.ts";

const TASK_CLOSE_TOOL = toolName(TASK_CLOSE_TOOL_NAME);
const TASK_NAMING_TOOLS: readonly string[] = TASK_NAMING_TOOL_NAMES.map(toolName);
const RUN_TOOLS: readonly string[] = RUN_TOOL_NAMES.map(toolName);
const TRACKED_TOOLS = new Set([EDIT_TOOL, TOOL_CALL_TOOL, ...SPAWN_AGENT_TOOLS, ...TASK_NAMING_TOOLS, ...RUN_TOOLS]);

/**
 * The tmb events Codex's hooks raise: the session start, a subagent's start and stop, and the calls of
 * tmb's tools a worker names its task with and those that need a run open. Codex gives no failed-spawn event. Its next attempt uses a fresh name from the brief.
 * A follow-up turn of a subagent that stopped raises its stop but no start, and its call raises nothing: the stop's turn times tell the engine, or the follow-up's own call when that names another task. The main agent's prompt, which may claim a run for its session, comes with its turn.
 */
export const CODEX_EVENTS: readonly TmbEventType[] = ["session-start", "before-agent-start", "after-agent-stop", "worker-in-folder", "agent-tool-call", "main-agent-prompt"];

/** What the engine takes of a stop from the subagent's rollout. */
type StopReading = ReturnType<NonNullable<TmbEvent["readPart"]>>;

/** Reads what the engine takes of a stop from the subagent's rollout at `rollout`, under the model of a local session. */
const stopReadingOf = (rollout: string | undefined, local: HookRun["localSession"], read = new RunRollout(rollout)) => (since?: string, until?: string): StopReading => {
  const { usage, requests: own, effort, provider, billing, tools } = read.read(since, until);
  const { requests = [], missingRequests } = read.runRequests(own, since, until);
  return {
    cost: usage !== null && local !== undefined ? costUnderModel(usage, local.model) : usage,
    requests: local === undefined ? requests : requestsUnderModel(requests, local.model),
    ...(missingRequests === undefined ? {} : { missingRequests }),
    usageSource: usage === null ? undefined : "transcript",
    effort: local?.effort ?? effort ?? undefined,
    provider: (local !== undefined ? LOCAL_PROVIDER : provider) ?? undefined,
    detectedBilling: (local !== undefined ? null : billing) ?? undefined,
    toolCalls: tools?.toolCalls,
    tools: tools?.tools,
  };
};

/** Reads a subagent whose run ended with no stop, as Codex raises none for one it interrupts, once the last turn of its rollout is over. */
const endedAgentsOf = ({ localSession }: HookRun): EndedAgentReader => (hostAgentId) => {
  const rollout = rolloutOf(hostAgentId) ?? undefined;
  return turnTimesOf(rollout, undefined)?.endedAt === undefined ? null : stopReadingOf(rollout, localSession);
};

function stringField(object: JsonObject, key: string): string | undefined {
  const value = object[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** How many valid spawn names a denied spawn's reason lists. */
const LISTED_SPAWN_NAMES = 5;

/** The valid `task_name`s a denied spawn may use now, each with its title, or the line saying there are none. */
function validSpawnNames(projectDir: string, hostSessionId: string | undefined): string {
  const candidates = startableSpawns(projectDir, LISTED_SPAWN_NAMES, spawnNameOf, HOST_ID, hostSessionId);
  if (candidates.length === 0) return "No task or feature branch has a launch name available now.";
  return `Valid task_name now: ${candidates.map((candidate) => `\`${candidate.name}\` (${candidate.title})`).join("; ")}.`;
}

const spawnKind = (role: string): SpawnNameKind | null => role === "worker" ? "task" : role === "reviewer" ? "feature" : null;

function rolloutSpawnTarget(projectDir: string, kind: SpawnNameKind, name: string | undefined) {
  if (name === undefined) return null;
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return null;
  const { store } = opened;
  try {
    return legacySpawnTarget(store, kind, name);
  } finally {
    store.close();
  }
}

function rolloutSpawn(transcript: string | undefined, agentId: string | undefined) {
  const { agentPath, parentThreadId, threadId } = spawnOfRollout(transcript);
  const conflicts = threadId !== null && threadId !== agentId;
  return { conflicts, name: agentPath?.split("/").at(-1), parentHostSessionId: parentThreadId ?? undefined };
}

const folderOf = (input: JsonObject): string => stringField(input, "cwd") ?? process.cwd();

/** The project the session runs in: Codex sets no variable that names it, so from the input's cwd tmb looks up to the folder holding its record. */
function projectDirOf(input: JsonObject): string {
  return projectRootOf(folderOf(input));
}

/** Codex's own id for the session a hook came from; the tool server reads the same id from each call's `_meta`. */
function hostSessionIdOf(input: JsonObject): string | undefined {
  return stringField(input, "session_id");
}

/** Inside a subagent Codex names its agent file's `name`, which is tmb's role name; the main agent takes the host's role in the record. */
function roleOf(input: JsonObject): string {
  return stringField(input, "agent_type") ?? MAIN_AGENT;
}

/** Codex's own id for the subagent a hook came from, its thread id; none for the main agent's hooks. */
function hostAgentIdOf(input: JsonObject): string | undefined {
  return stringField(input, "agent_id");
}

const isMainAgents = (input: JsonObject): boolean => hostAgentIdOf(input) === undefined && roleOf(input) === MAIN_AGENT;

/** The title Codex shows now for the main agent's session; none for a subagent's hook, which names its parent's session. */
function sessionTitleOf(input: JsonObject): string | undefined {
  const session = hostSessionIdOf(input);
  return session !== undefined && isMainAgents(input) ? sessionNames().get(session) : undefined;
}

/**
 * Whether the hook is of a session the Codex app started for itself: a main session of which Codex says
 * it keeps no transcript (`transcript_path` null; codex-rs/core/src/session/mod.rs, `hook_transcript_path`,
 * at rust-v0.180.0). A role's session, a local model's and an unattended run have none for another reason,
 * and an older Codex sends no such field.
 */
function isAppsOwnSession(input: JsonObject, run: HookRun): boolean {
  return isMainAgents(input) && input.transcript_path === null && run.start === undefined && run.localSession === undefined && !run.unattended;
}

/** An event of the agent the hook came from, or of `role` for a start; a subagent's own hook names it, so its stop and resumed calls find the same run. */
function eventOf(input: JsonObject, type: TmbEventType, action: string, role: string = roleOf(input)): TmbEvent {
  const hostSessionId = hostSessionIdOf(input);
  const hostAgentId = role === roleOf(input) ? hostAgentIdOf(input) : undefined;
  return {
    type,
    projectDir: projectDirOf(input),
    host: HOST_ID,
    role,
    action,
    ...(hostSessionId === undefined ? {} : { hostSessionId }),
    ...(hostAgentId === undefined ? {} : { hostAgentId }),
  };
}

/**
 * Why a subagent's role may not use Codex's file-edit tool, or null when it may: a role of the project's
 * whose tools have no edit right. An agent file cannot limit Codex's tools, so the pre-tool hook does.
 * Throws when the record cannot be read.
 */
function editRefusal(projectDir: string, role: string): string | null {
  const subagent = projectSubagentRoles(projectDir, HOST_ID).find((each) => each.name === role);
  if (subagent === undefined || subagent.capabilities.includes("edit-files")) return null;
  return `The ${role} role may not edit files: its tools are ${subagent.capabilities.join(", ") || "none"}, with no edit-files. Report the change instead of making it.`;
}

/** The model the agent file of `role` names in the project, or the one tmb writes into it when it cannot be read; undefined when it names none, the role is not tmb's, or its settings cannot be read, as that must not refuse a start. */
function agentFileModel(projectDir: string, role: string): string | undefined {
  try {
    const subagent = projectSubagentRoles(projectDir, HOST_ID).find((each) => each.name === role);
    if (subagent === undefined) return undefined;
    const file = nativeModelPair({ projectDir }, role);
    return file === undefined ? agentModel(subagent) : file.model;
  } catch {
    return undefined;
  }
}

/** The engine's deny as Codex's: exit code 2 with the reason on stderr, which Codex gives the model. An allow says nothing. */
function denyReply(answer: Decision): string | HookReply {
  if (answer.decision === "allow") return "";
  return { stdout: "", stderr: answer.reason ?? "tmb denied the call", exitCode: DENY_EXIT_CODE };
}

/** The most of its wait any question card of the turn that ends has left, in milliseconds; null when none holds the turn. */
function cardWaitLeft(input: JsonObject): number | null {
  const now = Date.now();
  const left = openCardsOf(stringField(input, "transcript_path"), stringField(input, "turn_id"), input.stop_hook_active === true)
    .filter(({ holds }) => holds < HOLD_LIMIT)
    .map(({ waitingSince }) => waitingSince + ASK_WAIT_MS - now)
    .filter((ms) => ms > 0 && ms <= ASK_WAIT_MS);
  return left.length === 0 ? null : Math.max(...left);
}

/** Translates each Codex hook tmb wires; one instance per adapter. */
export class CodexHookTranslator {
  private lastInput?: { text: string; input: JsonObject };

  private parsed(stdinText: string): JsonObject {
    if (this.lastInput?.text === stdinText) return this.lastInput.input;
    const value: unknown = stdinText.trim() === "" ? {} : JSON.parse(stdinText);
    const input = isObject(value) ? value : {};
    this.lastInput = { text: stdinText, input };
    return input;
  }

  /** `leftovers` finds what Codex still needs from the user in a project, for the planner's session start. */
  constructor(private readonly leftovers: (projectDir: string) => readonly Leftover[]) {}

  private readonly answers: Readonly<Record<HookName, (input: JsonObject, run: HookRun) => string | HookReply>> = {
    "session-start": (input, run) => this.sessionStart(input, run),
    "user-prompt-submit": (input, run) => this.userPromptSubmit(input, run),
    "pre-tool-use": (input, run) => this.preToolUse(input, run),
    "subagent-start": (input) => this.subagentStart(input),
    "subagent-stop": (input, run) => this.subagentStop(input, run),
    stop: (input, run) => this.stop(input, run),
    "session-end": (input, run) => this.sessionEnd(input, run),
    // The command line answers it, as BoToB writes its text.
    [CODEX_POSTS_HOOK]: () => "",
  };

  private plannerGuidance(run: HookRun): { opening?: string; hostNote?: string } {
    return run.localSession === undefined
      ? { hostNote: run.unattended ? START_SUBAGENT_NOTE : `${START_SUBAGENT_NOTE}\n\n${ASK_USER_NOTE}` }
      : { opening: localRoleInstruction(PLANNER_ROLE, toolName, LOCAL_RUN.plannerStartNote, true) };
  }

  /**
   * The role and the project's state in one text, opening the record's session under Codex's
   * session_id. Codex gives SessionStart's stdout to the model as plain text, up to 2,500 tokens
   * counted as UTF-8 bytes / 4 rounded up (10,000 bytes; codex-rs/hooks/src/output_spill.rs at
   * rust-v0.179.0), keeping the two ends and cutting the middle over it. tmb fits the text to its
   * byte budget below that cap so Codex never cuts it, keeping the opening, head, role and host
   * note whole and shortening the state's lists with a note naming the tools for the rest.
   */
  private sessionStart(input: JsonObject, run: HookRun): string {
    const projectDir = projectDirOf(input);
    const refreshed = run.refresh?.(projectDir) ?? null;
    const local = run.localSession !== undefined;
    const answer = handleEvent({
      type: "session-start",
      projectDir,
      unattended: run.unattended,
      host: HOST_ID,
      feedback: run.feedback,
      refreshed,
      doctor: run.doctor,
      botob: run.botob,
      activity: run.activity,
      connections: run.connections,
      texts: {
        withRole: true,
        budget: SESSION_TEXT_BUDGET_BYTES,
        budgetUnit: "bytes",
        ...this.plannerGuidance(run),
        hostFamily: MODEL_FAMILY,
        model: stringField(input, "model"),
        // A local planner's command lists the commit folders as writable itself, and it starts no Codex subagent.
        leftovers: () => leftoversTexts(projectDir, run.unattended, local ? undefined : this.leftovers),
      },
      hostSessionId: hostSessionIdOf(input),
      sessionTitle: sessionTitleOf(input),
      folder: folderOf(input),
      folderIsFallback: stringField(input, "cwd") === undefined,
      start: run.start,
      localSession: run.localSession,
    });
    return answer.context;
  }

  /**
   * A subagent's start, a subagent's edit, or a call of one of tmb's tools a worker names its task with
   * or that needs a run open; any other tool, shell commands included, raises nothing: tmb relies on
   * Codex's own sandbox for those. Every deny the engine gives reaches Codex, such as a record tmb cannot
   * read, as the gates fail closed; the tool's own handler would refuse such a call too.
   */
  private preToolUse(input: JsonObject, run: HookRun): string | HookReply {
    const named = stringField(input, "tool_name");
    if (named === undefined || !TRACKED_TOOLS.has(named) || isAppsOwnSession(input, run)) return "";
    const { tool, input: toolInput } = calledTool(named, isObject(input.tool_input) ? input.tool_input : {});
    if (SPAWN_AGENT_TOOLS.includes(tool)) return this.spawn(input, toolInput, run);
    if (tool === EDIT_TOOL) return this.edit(input);
    if (TASK_NAMING_TOOLS.includes(tool)) return this.taskNaming(input, tool, toolInput);
    if (RUN_TOOLS.includes(tool)) return this.runToolCall(input, tool);
    return "";
  }

  /**
   * The main agent's start of a subagent: the gate judges it under the agent it names, Codex's default
   * agent when it names none, from the start line its `task_name` stands for, as Codex encrypts its
   * message. The model it asks for is the one the call names, else the one its agent file does. An allowed start of a tmb role opens its run; a denied one says how to set `task_name`.
   */
  private spawn(input: JsonObject, toolInput: JsonObject, run: HookRun): string | HookReply {
    const role = stringField(toolInput, SPAWN_FIELDS.role) ?? DEFAULT_SUBAGENT;
    const local = run.localSession;
    const projectDir = projectDirOf(input);
    const requestedModel = local !== undefined ? local.model : stringField(toolInput, SPAWN_FIELDS.model);
    const configuredModel = requestedModel === undefined ? agentFileModel(projectDir, role) : undefined;
    const effort = local?.effort;
    const kind = spawnKind(role);
    const action = kind === null ? stringField(toolInput, SPAWN_FIELDS.prompt) ?? "" : "";
    const answer = decide({
      ...eventOf(input, "before-agent-start", action, role),
      folder: folderOf(input),
      ...(local === undefined ? {} : { fromLocalSession: true as const }),
      runner: role,
      ...(kind === null ? {} : { spawnRequest: { kind, name: stringField(toolInput, SPAWN_FIELDS.name) ?? null, namer: spawnNameOf } }),
      ...(requestedModel === undefined ? {} : { requestedModel }),
      ...(configuredModel === undefined ? {} : { agentFileModel: configuredModel }),
      ...(effort === undefined ? {} : { effort }),
    });
    return denyReply(answer.decision === "deny" ? { ...answer, reason: `${answer.reason} ${SPAWN_DENY_NOTE} ${validSpawnNames(projectDir, hostSessionIdOf(input))}` } : answer);
  }

  /** A subagent's edit, denied when its role's tools have no edit right; the main agent's edits are not judged. */
  private edit(input: JsonObject): string | HookReply {
    const role = stringField(input, "agent_type");
    if (role === undefined) return "";
    let refusal: string | null;
    try {
      refusal = editRefusal(projectDirOf(input), role);
    } catch (error) {
      refusal = `tmb cannot read the ${role} role's tools, so it allows no edit: ${error instanceof Error ? error.message : String(error)}`;
    }
    return refusal === null ? "" : denyReply({ decision: "deny", reason: refusal });
  }

  /**
   * A tmb tool a worker names its task with: from the main agent or a worker, the engine adopts the
   * input's cwd as the task's worktree; any other subagent's call is one that may need its run open.
   */
  private taskNaming(input: JsonObject, tool: string, toolInput: JsonObject): string | HookReply {
    const subagent = stringField(input, "agent_type");
    if (subagent !== undefined && subagent !== "worker") return this.runToolCall(input, tool);
    const folder = stringField(input, "cwd");
    const task = stringField(toolInput, "id");
    if (folder === undefined || task === undefined) return "";
    const closing = tool === TASK_CLOSE_TOOL;
    return denyReply(decide({ ...eventOf(input, "worker-in-folder", folder), task: task.toUpperCase(), ...(closing ? { closing } : {}) }));
  }

  /** A tmb tool that needs a run open: a subagent Codex resumed after its stop ended the run gets that run reopened. */
  private runToolCall(input: JsonObject, tool: string): string | HookReply {
    return denyReply(decide(eventOf(input, "agent-tool-call", tool)));
  }

  /**
   * A subagent's first turn, fresh or forked. Its run was opened by the gate at its spawn, the only
   * hook that carries its message; this start names the subagent, so a run its earlier stop ended is
   * reopened, and a fresh one is bound to its run: Codex's stop names no task, so with several runs of
   * its role open only that binding tells its stop which run to end. Codex takes no answer.
   */
  private subagentStart(input: JsonObject): string {
    const role = stringField(input, "agent_type");
    const agentId = hostAgentIdOf(input);
    if (role === undefined || agentId === undefined) return "";
    const kind = spawnKind(role);
    const { conflicts, name, parentHostSessionId } = rolloutSpawn(stringField(input, "transcript_path"), agentId);
    const spawn = kind === null ? undefined : rolloutSpawnTarget(projectDirOf(input), kind, name);
    if (conflicts) return "";
    decide({ ...eventOf(input, "agent-tool-call", "SubagentStart"), started: true, parentHostSessionId, ...(spawn === undefined ? {} : { spawn, spawnLabel: name }) });
    return "";
  }

  /**
   * A subagent's turn ended: the engine ends its run and records the subagent on it, so a later resume
   * reopens it. The subagent's rollout, named by agent_transcript_path, gives its resolved model, effort, provider, billing,
   * token use and tool calls; with none readable the run has no cost and guesses no model. It holds the whole thread, so the engine
   * can read it from a later run's start on and up to the turn's end, and it says when the turn began and ended, which tells a follow-up turn. Codex takes no answer.
   */
  private subagentStop(input: JsonObject, run: HookRun): string {
    const role = stringField(input, "agent_type");
    // A stop that names no agent cannot be matched to a run; read as the main agent's, it would end the host's own.
    if (role === undefined) return "";
    const transcript = stringField(input, "agent_transcript_path");
    const reading = stopReadingOf(transcript, run.localSession);
    const turn = turnTimesOf(transcript, stringField(input, "turn_id"));
    const kind = spawnKind(role);
    const { conflicts, name, parentHostSessionId } = rolloutSpawn(transcript, hostAgentIdOf(input));
    const spawn = kind === null ? undefined : rolloutSpawnTarget(projectDirOf(input), kind, name);
    if (conflicts) return "";
    decide({
      ...eventOf(input, "after-agent-stop", role),
      parentHostSessionId,
      ...(spawn === undefined ? {} : { spawn, spawnLabel: name }),
      ...reading(),
      readPart: reading,
      ...(turn === null ? {} : { turn }),
    });
    return "";
  }

  /** Before the main agent's turn: what changed outside its chat since it was last told, as plain text fitted to Codex's byte budget; nothing when nothing is new. A session's first prompt that opens with a start line answers with the role it claimed. */
  private userPromptSubmit(input: JsonObject, run: HookRun): string {
    const main = isMainAgents(input);
    const session = hostSessionIdOf(input);
    const { usage: cost, requests, provider, billing } = readRollout(main && session !== undefined ? stringField(input, "transcript_path") : null);
    return handleEvent({
      type: "planner-turn",
      projectDir: projectDirOf(input),
      host: HOST_ID,
      budget: SESSION_TEXT_BUDGET_BYTES,
      budgetUnit: "bytes",
      ...(main ? { hostSessionId: session, cost, requests, provider, billing, folder: folderOf(input), prompt: stringField(input, "prompt"), requestedModel: stringField(input, "model"), start: run.start, localSession: run.localSession, activity: run.activity, connections: run.connections, sessionTitle: sessionTitleOf(input), updateNotice: run.updateNotice, plannerGuidance: this.plannerGuidance(run), endedAgents: endedAgentsOf(run) } : {}),
    }).context;
  }

  /**
   * The end of the main agent's turn, which ends the run its session claimed. Codex closes a question card with the turn, so
   * while one waits for the user the end is denied, and Codex goes on in the same turn with the reason. A held turn has not
   * ended, so it raises no event. No one answers in an unattended run or one tmb started for a role: neither is held.
   */
  private stop(input: JsonObject, run: HookRun): string | HookReply {
    if (hostAgentIdOf(input) !== undefined || roleOf(input) !== MAIN_AGENT) return "";
    const waitLeft = run.unattended || run.start !== undefined ? null : cardWaitLeft(input);
    if (waitLeft !== null) return denyReply({ decision: "deny", reason: holdReason(waitLeft) });
    handleEvent({ type: "main-agent-stop", projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: hostSessionIdOf(input), endedAgents: endedAgentsOf(run), read: (since, ofRun) => sessionReadingOf(stringField(input, "transcript_path"), since, ofRun) });
    return "";
  }

  /** Codex takes no answer to a session's end; the session's row ends with the main rollout's token use, read from transcript_path, or none when it is unreadable. */
  private sessionEnd(input: JsonObject, run: HookRun): string {
    if (hostAgentIdOf(input) !== undefined || roleOf(input) !== MAIN_AGENT) return "";
    handleEvent({ type: "session-end", projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: hostSessionIdOf(input), start: run.start, localSession: run.localSession, endedAgents: endedAgentsOf(run), read: (since, ofRun) => sessionReadingOf(stringField(input, "transcript_path"), since, ofRun) });
    return "";
  }

  /** The project a hook's input names; null when the input is no JSON. */
  projectOf(stdinText: string): string | null {
    try {
      return projectDirOf(this.parsed(stdinText));
    } catch {
      return null;
    }
  }

  /** Whether the hooks in the project's own Codex files act for this input in this process's session, so the shared ones must not; false when the input is no JSON. */
  projectHooksAct(stdinText: string): boolean {
    try {
      const input = this.parsed(stdinText);
      return projectHooksAct(folderOf(input), process.env, hostSessionIdOf(input));
    } catch {
      return false;
    }
  }

  botobHookEvidence(event: string, stdinText: string): BotobHookEvidence | null {
    const name = event === "session-start" ? "SessionStart" : event === "user-prompt-submit" || event === CODEX_POSTS_HOOK ? "UserPromptSubmit" : null;
    if (name === null) return null;
    try {
      const input = this.parsed(stdinText);
      if (input.hook_event_name !== name || input.agent_id != null || input.agent_type != null && input.agent_type !== MAIN_AGENT) return null;
      const hostSessionId = hostSessionIdOf(input);
      const cwd = stringField(input, "cwd");
      const rollout = stringField(input, "transcript_path");
      return hostSessionId && cwd && rollout ? { event: name, hostSessionId, cwd, rollout } : null;
    } catch {
      return null;
    }
  }

  /** Codex's own id for the session a hook's input comes from; null when it names none or is no JSON. */
  sessionIdOf(stdinText: string): string | null {
    try {
      return hostSessionIdOf(this.parsed(stdinText)) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Turns Codex's hook input into the engine's event and the engine's answer into Codex's: the stdout
   * text, empty when there is nothing to say, or a deny reply. A session the app started for itself is no
   * planner's: it gets nothing and raises no event. Throws on an unknown hook or bad input.
   */
  answer(event: string, stdinText: string, run: HookRun): string | HookReply {
    const answer = Object.hasOwn(this.answers, event) ? this.answers[event as HookName] : undefined;
    if (!answer) throw new Error(`unknown hook event '${event}'`);
    const input = this.parsed(stdinText);
    return event !== "pre-tool-use" && isAppsOwnSession(input, run) ? "" : answer(input, run);
  }
}

/** The object a tool call's `_meta` holds on its turn (seen from codex-cli 0.180.0). */
const TURN_METADATA = "x-codex-turn-metadata";

/**
 * Whether a subagent made the tool call with this `_meta`. Its `sessionId` is the main session's, so the turn's
 * `thread_source` tells, else a `threadId` other than it. A call that names no session tells nothing.
 */
export function isSubagentMeta(meta: unknown): boolean {
  if (!isObject(meta)) return false;
  const turn = meta[TURN_METADATA];
  const source = isObject(turn) ? stringField(turn, "thread_source") : undefined;
  if (source !== undefined) return source === "subagent";
  const [thread, session] = [stringField(meta, "threadId"), sessionIdOfMeta(meta)];
  return thread !== undefined && session !== null && thread !== session;
}

/** What Codex gives tmb's session start hook on stdin for the session that made the tool call with this `_meta`, in `folder`. */
export function sessionStartInputOf(meta: unknown, folder: string): string {
  const session = sessionIdOfMeta(meta);
  const turn = isObject(meta) ? meta[TURN_METADATA] : undefined;
  const model = isObject(turn) ? stringField(turn, "model") : undefined;
  return JSON.stringify({ ...(session === null ? {} : { session_id: session }), cwd: folder, ...(model === undefined ? {} : { model }) });
}

/** Codex's own id for the session that made a tool call, from the call's `_meta.sessionId`; null when it names none. */
export function sessionIdOfMeta(meta: unknown): string | null {
  if (!isObject(meta)) return null;
  const id = meta.sessionId;
  return typeof id === "string" && id.trim() !== "" ? id.trim() : null;
}
