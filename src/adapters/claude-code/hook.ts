// Claude Code's hooks in, the engine's events out; the engine's answers back as Claude Code's hook output.
import { costUnderModel, type Decision, decide, decideClaimed, handleEvent, LOCAL_PROVIDER, MAIN_AGENT, projectRootOf, requestsUnderModel, type SessionReading, sessionWakeFile, subagentMessageRefusal, type TmbEvent, type TmbEventType } from "../../engine/index.ts";
import type { HookReply, HookRun } from "../host-adapter.ts";
import { calledTool, isObject, type JsonObject, leftoversTexts, ownRequests, usageOf, withStartedAgents } from "../common/index.ts";
import { DEFAULT_SUBAGENT, HOOK_TEXT_CAP, HOST_ID, MODEL_FAMILY, MODELS, SESSION_TEXT_BUDGET, WRITE_MARKERS } from "./host.ts";
import { START_ON_ANOTHER_MODEL } from "./models.ts";
import { copiedRequestsOf, startedAgentsOf, type SubagentReading, subagentsOf } from "./subagents.ts";
import type { SessionRoute, SessionTranscript, SubagentTranscript } from "./usage.ts";
import { type HookName, RUN_TOOLS, SESSION_MESSAGE_TOOL, type SettingsFile, TASK_CLOSE_TOOL, TASK_NAMING_TOOLS } from "./settings.ts";

/**
 * Each guarded tool: the tmb event its call raises, the tool input field that names the
 * action and, for a subagent start, the field that names the role of the agent starting.
 */
const TOOL_EVENTS: Readonly<Record<string, { readonly type: TmbEventType; readonly actionField: string; readonly roleField?: string }>> = {
  Agent: { type: "before-agent-start", actionField: "prompt", roleField: "subagent_type" },
  Task: { type: "before-agent-start", actionField: "prompt", roleField: "subagent_type" },
};

/** The reasons of a session's end after which the same process goes on, and its subagents with it: a typed `/clear`, and a switch to another session. */
const REASONS_PROCESS_GOES_ON: readonly unknown[] = ["clear", "resume"];

function stringField(object: JsonObject, key: string): string | undefined {
  const value = object[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * The project the session runs in. Claude Code's project dir comes first because the input's
 * cwd follows the session into subfolders; from there tmb looks up to the folder holding its record.
 */
function projectDirOf(input: JsonObject): string {
  const projectDir = process.env.CLAUDE_PROJECT_DIR;
  const start = projectDir && projectDir.trim() !== "" ? projectDir : (stringField(input, "cwd") ?? process.cwd());
  return projectRootOf(start);
}

/**
 * Inside a subagent Claude Code names its agent type. A session started with `--agent` names that agent's
 * type on its main agent's hooks too, so only an `agent_id`, which those never carry, tells a subagent: the
 * main agent's events say they are its own, and startedAs names the agent, in whose role the engine judges them.
 */
function roleOf(input: JsonObject): string {
  return hostAgentIdOf(input) === undefined ? MAIN_AGENT : (stringField(input, "agent_type") ?? MAIN_AGENT);
}

/** The configured agent a main session was started as with `--agent`, as `tmb role start` starts a role; none inside a subagent, or for a session started as no agent. */
function startedAs(input: JsonObject): { runner?: string } {
  const agent = hostAgentIdOf(input) === undefined ? stringField(input, "agent_type") : undefined;
  return agent === undefined ? {} : { runner: agent };
}

/** Claude Code's own id for the session a hook came from; a subagent's hooks carry its main session's. */
function hostSessionIdOf(input: JsonObject): string | undefined {
  return stringField(input, "session_id");
}

/** Claude Code's own id for the subagent a hook came from; none for the main agent's hooks. */
function hostAgentIdOf(input: JsonObject): string | undefined {
  return stringField(input, "agent_id");
}

function eventOf(input: JsonObject, type: TmbEventType, action: string, role: string = roleOf(input)): TmbEvent {
  const hostSessionId = hostSessionIdOf(input);
  return { type, projectDir: projectDirOf(input), host: HOST_ID, role, action, ...(hostSessionId === undefined ? {} : { hostSessionId }) };
}

/** The event a subagent's own hook raises: it names the subagent, so its stop and its resumed calls find the same run (trustmybot/tmb#736). */
function subagentEventOf(input: JsonObject, type: TmbEventType, action: string, role?: string): TmbEvent {
  const hostAgentId = hostAgentIdOf(input);
  return { ...eventOf(input, type, action, role), ...(hostAgentId === undefined ? {} : { hostAgentId }) };
}

const PLANNER_HOST_NOTE = `For worker and reviewer Agent calls, put the work title in description. Put the brief's routing line first in prompt, then the title and the work to do.\n\n${START_ON_ANOTHER_MODEL}`;

/**
 * The text cut to Claude Code's cap on one hook text, with a line saying so: over the cap Claude Code
 * shows the model only a path and the head, so tmb cuts it itself (trustmybot/tmb#558).
 */
export function withinHookCap(text: string): string {
  if (text.length <= HOOK_TEXT_CAP) return text;
  const note = `\n\n…cut to Claude Code's cap of ${HOOK_TEXT_CAP} characters for one hook text.\n`;
  return `${text.slice(0, HOOK_TEXT_CAP - note.length).trimEnd()}${note}`;
}

/** Claude Code's answer adding one text to the session at `hookEventName`, within its cap, and naming a file for it to watch; empty when there is neither. */
function addedText(context: string, hookEventName = "SessionStart", watched: string | null = null): string {
  if (context === "" && watched === null) return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName, ...(context === "" ? {} : { additionalContext: withinHookCap(context) }), ...(watched === null ? {} : { watchPaths: [watched] }) } });
}

/** Claude Code's PreToolUse deny, with its reason. */
function denial(reason: string | undefined): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
}

/** The engine's deny as Claude Code's; an allow says nothing. */
function denyOutput(answer: Decision): string {
  return answer.decision === "allow" ? "" : denial(answer.reason);
}

/** Reads a main session's transcript once for its prompt: the tokens of the requests the session made, the provider of its model and its billing, each null when it cannot. */
export type SessionTranscriptReader = (transcriptFile: string | undefined, mainSessionId?: string) => SessionTranscript;
/** Reads the provider and the billing a main session's transcript names, each null when it cannot. */
export type RouteReader = (transcriptFile: string | undefined) => SessionRoute;
/** Reads a subagent's transcript, or a main session's, once for its stop: its tokens, effort, provider, billing, tool calls and first prompt, each null when it cannot; only what was written at `since` or later when it is given, and only the tokens of the requests `mainSessionId` made when that is. */
export type StopTranscriptReader = (transcriptFile: string | undefined, since?: string, mainSessionId?: string) => SubagentTranscript;

/** Translates each Claude Code hook tmb wires; one instance per adapter. */
export class HookTranslator {
  private readonly answers: Readonly<Record<HookName, (input: JsonObject, run: HookRun) => string | HookReply>> = {
    "session-start-role": (input, run) => this.sessionStartRole(input, run),
    "session-start": (input, run) => this.sessionStart(input, run),
    "pre-tool-use": (input, run) => this.preToolUse(input, run),
    "post-tool-use-failure": (input) => this.postToolUseFailure(input),
    "subagent-stop": (input, run) => this.subagentStop(input, run),
    "user-prompt-submit": (input, run) => this.userPromptSubmit(input, run),
    stop: (input) => this.stop(input),
    "session-end": (input, run) => this.sessionEnd(input, run),
    wake: (input) => this.wake(input),
    "cwd-changed": (input, run) => this.cwdChanged(input, run),
  };

  constructor(
    private readonly settings: SettingsFile,
    private readonly readSession: SessionTranscriptReader,
    private readonly readStopTranscript: StopTranscriptReader,
    private readonly readRoute: RouteReader,
  ) {}

  /**
   * The project's state, fitted to its budget. Settings an older tmb wired have no role hook yet:
   * the role then comes in this text too, until the refresh below wires it for the next session.
   */
  private sessionStart(input: JsonObject, run: HookRun): string {
    const projectDir = projectDirOf(input);
    const withRole = !this.settings.wiresHook(projectDir, "session-start-role");
    const refreshed = run.refresh?.(projectDir) ?? null;
    const texts = { withRole, budget: SESSION_TEXT_BUDGET, budgetUnit: "characters" as const, splitRoleBudget: HOOK_TEXT_CAP, hostNote: PLANNER_HOST_NOTE, writeMarkers: WRITE_MARKERS, hostFamily: MODEL_FAMILY, model: stringField(input, "model"), leftovers: () => leftoversTexts(projectDir, run.unattended) };
    const answer = handleEvent({ type: "session-start", projectDir, unattended: run.unattended, host: HOST_ID, feedback: run.feedback, refreshed, doctor: run.doctor, activity: run.activity, connections: run.connections, sessionTitle: stringField(input, "session_title"), texts, hostSessionId: hostSessionIdOf(input), folder: stringField(input, "cwd"), start: run.start, localSession: run.localSession, cleared: input.source === "clear" });
    return addedText(answer.context, "SessionStart", this.wakeFileOf(input, run));
  }

  private wakeFileOf(input: JsonObject, run: HookRun): string | null {
    return sessionWakeFile({ projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: hostSessionIdOf(input), folder: stringField(input, "cwd"), start: run.start });
  }

  /** The main session's folder changed, and Claude Code dropped its watch: the session's wake file again, with no text. */
  private cwdChanged(input: JsonObject, run: HookRun): string {
    return hostAgentIdOf(input) === undefined ? addedText("", "CwdChanged", this.wakeFileOf(input, run)) : "";
  }

  /** The role, its own text. Claude Code runs it beside the state's hook, so it only reads. */
  private sessionStartRole(input: JsonObject, run: HookRun): string {
    return addedText(handleEvent({ type: "session-role", projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: hostSessionIdOf(input), folder: stringField(input, "cwd"), start: run.start }).context);
  }

  /**
   * A worker naming its task with one of tmb's tools: inside a worker Claude Code gives the folder
   * it works in as the input's cwd, which is the worktree Claude Code made for it. The engine adopts
   * that worktree as the task's. A close says so, and only the engine's deny of one from inside
   * another open task's worktree reaches Claude Code. Any other call goes on, whatever else the engine
   * answers: a record it cannot read or a decision it cannot record must not stop a worker's brief,
   * and task_close's own handler reports a record problem itself. A main session that claimed a
   * worker's run, or was started as the worker with `--agent`, names its task as a worker does; any other main agent's call raises nothing.
   */
  private workerInFolder(input: JsonObject, toolName: string, toolInput: JsonObject): string {
    const folder = stringField(input, "cwd");
    const task = stringField(toolInput, "id");
    const role = roleOf(input);
    if ((role !== "worker" && role !== MAIN_AGENT) || folder === undefined || task === undefined) return this.runToolCall(input, toolName);
    const closing = toolName === TASK_CLOSE_TOOL;
    const answer = (role === MAIN_AGENT ? decideClaimed : decide)({ ...subagentEventOf(input, "worker-in-folder", folder), ...startedAs(input), task: task.toUpperCase(), ...(closing ? { closing } : {}) });
    return closing && answer.decision === "deny" && answer.worktreeOwner !== undefined ? denyOutput(answer) : "";
  }

  /**
   * A subagent's call of a tmb tool that needs its run open (trustmybot/tmb#736): when Claude Code
   * resumed the subagent after its stop ended the run, the engine reopens that run. Nothing is denied:
   * the tool's own handler refuses a call with no open run. A main session's own claimed run is reopened
   * the same way; any other main agent's calls raise nothing.
   */
  private runToolCall(input: JsonObject, toolName: string): string {
    (roleOf(input) === MAIN_AGENT ? decideClaimed : decide)({ ...subagentEventOf(input, "agent-tool-call", toolName), ...startedAs(input) });
    return "";
  }

  /** A session_message call, whose role the engine judges with whether a subagent made it: a refusal becomes Claude Code's deny, with nothing recorded. */
  private sessionMessageCall(input: JsonObject, role: unknown): string {
    const refusal = subagentMessageRefusal({ isFromSubagent: hostAgentIdOf(input) !== undefined, role });
    return refusal === null ? "" : denial(refusal);
  }

  /** A deny becomes Claude Code's deny; an allow says nothing, so Claude Code's own permission prompts still apply. */
  private preToolUse(input: JsonObject, run: HookRun): string {
    const given = isObject(input.tool_input) ? input.tool_input : {};
    const { tool: toolName, input: toolInput } = calledTool(stringField(input, "tool_name") ?? "", given);
    if ((TASK_NAMING_TOOLS as readonly string[]).includes(toolName)) {
      return this.workerInFolder(input, toolName, toolInput);
    }
    if (RUN_TOOLS.includes(toolName)) return this.runToolCall(input, toolName);
    // Through tool_call, the role may stand beside the tool's own input instead of in it.
    if (toolName === SESSION_MESSAGE_TOOL) return this.sessionMessageCall(input, toolInput.role ?? given.role);
    const tool = TOOL_EVENTS[toolName];
    if (!tool) return "";
    const role = tool.roleField === undefined ? roleOf(input) : (stringField(toolInput, tool.roleField) ?? DEFAULT_SUBAGENT);
    const facts = this.startFacts(tool.roleField, role, toolInput, run);
    const event = { ...eventOf(input, tool.type, stringField(toolInput, tool.actionField) ?? "", role), ...facts };
    return denyOutput(decide(event));
  }

  /**
   * What a subagent start's call says of its run (trustmybot/tmb#411): the configured agent it starts,
   * its subagent_type or Claude Code's default one, and the model and effort the call asks for, for this start alone.
   * The model and effort the run ran on are read from the subagent's transcript at its stop.
   */
  private startFacts(roleField: string | undefined, role: string, toolInput: JsonObject, run: HookRun): { runner?: string; requestedModel?: string; effort?: string } {
    if (roleField === undefined) return {};
    if (run.localSession !== undefined) {
      return { runner: role, requestedModel: run.localSession.model, ...(run.localSession.effort === undefined ? {} : { effort: run.localSession.effort }) };
    }
    const requestedModel = stringField(toolInput, MODELS.startModel);
    const effort = stringField(toolInput, MODELS.startEffort);
    return { runner: role, ...(requestedModel === undefined ? {} : { requestedModel }), ...(effort === undefined ? {} : { effort }) };
  }

  /**
   * An Agent call that failed after the gate allowed it, such as a worktree Claude Code could not
   * make (trustmybot/tmb#285): no subagent ran, so no stop will come, and the engine ends the run
   * the start opened. Claude Code takes no answer.
   */
  private postToolUseFailure(input: JsonObject): string {
    const toolName = stringField(input, "tool_name");
    const tool = toolName === undefined ? undefined : TOOL_EVENTS[toolName];
    if (tool?.type !== "before-agent-start" || tool.roleField === undefined) return "";
    // A call the user stopped may have started its subagent, whose stop then ends the run.
    if (input.is_interrupt === true) return "";
    const toolInput = isObject(input.tool_input) ? input.tool_input : {};
    const role = stringField(toolInput, tool.roleField) ?? DEFAULT_SUBAGENT;
    const error = stringField(input, "error");
    decide({ ...eventOf(input, "agent-start-failed", stringField(toolInput, tool.actionField) ?? "", role), ...(error === undefined ? {} : { error }) });
    return "";
  }

  /** What a subagent that ended used, and its start prompt, from its own transcript and that of the main session it ran in. */
  private stopReadingOf(transcript: string | undefined, mainTranscript: string | undefined, run: HookRun): { reading: SubagentReading; prompt: string | null } {
    const { requests: read, effort: readEffort, provider: ownProvider, billing: ownBilling, tools, prompt } = this.readStopTranscript(transcript);
    const copied = copiedRequestsOf(transcript, mainTranscript, read);
    const own = ownRequests(read, copied);
    const usage = usageOf(own);
    const local = run.localSession;
    const cost = usage !== null && local !== undefined ? costUnderModel(usage, local.model) : usage;
    const effort = local?.effort ?? readEffort;
    // Claude Code names the provider and the credential in the main session's transcript alone, and a subagent runs in that session.
    const main = local === undefined ? this.readRoute(mainTranscript) : null;
    const provider = main === null ? LOCAL_PROVIDER : (ownProvider ?? main.provider);
    const billing = main === null ? null : (ownBilling ?? main.billing);
    const { requests = [], missingRequests } = withStartedAgents(own, startedAgentsOf(transcript), copied);
    const reading: SubagentReading = {
      cost,
      requests: local === undefined ? requests : requestsUnderModel(requests, local.model),
      ...(missingRequests === undefined ? {} : { missingRequests }),
      ...(cost === null ? {} : { usageSource: "transcript" as const }),
      ...(effort === null ? {} : { effort }),
      ...(provider === null ? {} : { provider }),
      ...(billing === null ? {} : { detectedBilling: billing }),
      ...(tools ?? {}),
    };
    return { reading, prompt };
  }

  /** Claude Code takes no answer to a subagent's stop; the engine records it. */
  private subagentStop(input: JsonObject, run: HookRun): string {
    const agentType = stringField(input, "agent_type");
    // A stop that names no agent cannot be matched to a run; read as the main agent's, it would end the host's own.
    if (agentType === undefined) return "";
    // The subagent's own transcript holds its usage, effort, tool calls and start prompt; the input's transcript_path is the main session's.
    // Claude Code's stop names no task or feature, so the start prompt is what matches the stop to its run.
    const { prompt, reading } = this.stopReadingOf(stringField(input, "agent_transcript_path"), stringField(input, "transcript_path"), run);
    decide({
      ...subagentEventOf(input, "after-agent-stop", agentType, agentType),
      ...reading,
      ...(prompt === null ? {} : { prompt }),
    });
    return "";
  }

  /**
   * Before the main agent's turn: what changed outside its chat since it was last told, added after
   * the Human's prompt, so the cached text before it stays the same. Nothing when nothing is new. A
   * session's first prompt that opens with a start line answers with the role it claimed.
   */
  private userPromptSubmit(input: JsonObject, run: HookRun): string {
    if (hostAgentIdOf(input) !== undefined) return "";
    const session = hostSessionIdOf(input);
    const { usage: cost, requests, provider, billing } = this.readSession(session === undefined ? undefined : stringField(input, "transcript_path"), session);
    const turn = { projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: session, cost, requests, provider, billing, folder: stringField(input, "cwd"), prompt: stringField(input, "prompt"), runner: stringField(input, "agent_type"), start: run.start, localSession: run.localSession };
    return addedText(handleEvent({ type: "planner-turn", ...turn, activity: run.activity, connections: run.connections, sessionTitle: stringField(input, "session_title"), updateNotice: run.updateNotice, plannerGuidance: { hostNote: PLANNER_HOST_NOTE }, budget: HOOK_TEXT_CAP, budgetUnit: "characters" }).context, "UserPromptSubmit");
  }

  /** A main session's own transcript, from `since` on when it is given: its tokens, effort, provider, billing and tool calls. With `mainSessionId`, the tokens are only those of the requests that session made. With `ofRun`, the requests of the agents started inside the session are added, as its run's. */
  readingOf(transcript: string | undefined, since?: string, mainSessionId?: string, ofRun = false): SessionReading {
    const { usage: cost, requests, effort, provider, billing, tools } = this.readStopTranscript(transcript, since, mainSessionId);
    return { cost, ...(ofRun ? withStartedAgents(requests, startedAgentsOf(transcript, since)) : { requests }), effort, provider, billing, ...(tools ?? {}) };
  }

  /** The end of the main agent's turn, which ends the run its session claimed. Claude Code takes no answer. */
  private stop(input: JsonObject): string {
    if (hostAgentIdOf(input) !== undefined) return "";
    handleEvent({ type: "main-agent-stop", projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: hostSessionIdOf(input), read: (since, ofRun) => this.readingOf(stringField(input, "transcript_path"), since, undefined, ofRun) });
    return "";
  }

  /**
   * Claude Code takes no answer to a session's end; the session's row ends with the main agent's own
   * tokens, read from the input's transcript_path (trustmybot/tmb#254), and a reviewer host's run
   * without a verdict ends with it. The transcript is read after the end is recorded, as Claude Code
   * cancels the hook after the 10 seconds its settings entry gives it. Claude Code keeps each subagent's transcript apart, so these
   * tokens are not its runs'. An end that took the process down took its subagents too, with no stop of their own, so the
   * event then lists them. A reading from `since` on is of the run the session claimed, not of the session.
   */
  private sessionEnd(input: JsonObject, run: HookRun): string {
    if (hostAgentIdOf(input) !== undefined) return "";
    const session = hostSessionIdOf(input);
    const subagents = (hostSessionIds: readonly string[]) => subagentsOf(hostSessionIds, ({ transcript, mainTranscript }) => this.stopReadingOf(transcript, mainTranscript, run).reading);
    handleEvent({ type: "session-end", projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: session, start: run.start, localSession: run.localSession, cleared: input.reason === "clear", ...(REASONS_PROCESS_GOES_ON.includes(input.reason) ? {} : { subagents }), read: (since, ofRun) => this.readingOf(stringField(input, "transcript_path"), since, since === undefined ? session : undefined, ofRun) });
    return "";
  }

  /**
   * The session's wake file changed: the messages and the waking comments it was not told of, on stderr with exit code 2, which
   * starts a turn in an idle session. Nothing with none untold, so no turn starts, nor when the file was
   * deleted, as a session's end does.
   */
  private wake(input: JsonObject): string | HookReply {
    if (hostAgentIdOf(input) !== undefined || input.event === "unlink") return "";
    const { context } = handleEvent({ type: "session-wake", projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: hostSessionIdOf(input), budget: HOOK_TEXT_CAP, budgetUnit: "characters" });
    return context === "" ? "" : { stdout: "", stderr: context, exitCode: 2 };
  }

  /** The project a hook's input names; null when the input is no JSON. */
  projectOf(stdinText: string): string | null {
    try {
      const input: unknown = stdinText.trim() === "" ? {} : JSON.parse(stdinText);
      return projectDirOf(isObject(input) ? input : {});
    } catch {
      return null;
    }
  }

  /** Claude Code's own id for the session a hook's input comes from; null when it names none or is no JSON. */
  sessionIdOf(stdinText: string): string | null {
    try {
      const input: unknown = stdinText.trim() === "" ? {} : JSON.parse(stdinText);
      return (isObject(input) ? hostSessionIdOf(input) : undefined) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Turns Claude Code's hook input into the engine's event and the engine's answer into
   * Claude Code's hook output; `run` is what the command line read about the run. Returns the
   * stdout text, empty when there is nothing to say, or the wake hook's reply; throws on bad input.
   */
  answer(event: string, stdinText: string, run: HookRun): string | HookReply {
    const answer = Object.hasOwn(this.answers, event) ? this.answers[event as HookName] : undefined;
    if (!answer) throw new Error(`unknown hook event '${event}'`);
    const input: unknown = stdinText.trim() === "" ? {} : JSON.parse(stdinText);
    return answer(isObject(input) ? input : {}, run);
  }
}
