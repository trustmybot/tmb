// agy's hooks in, the engine's events out; the engine's answers back as agy reads a hook: a JSON object on
// stdout, exit 0. agy fails a workspace hook open (a non-zero exit, a timeout or bad JSON allows the call),
// so a deny is `{"decision":"deny","reason":...}` and every other answer is JSON too.
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { type Decision, decide, decideClaimed, handleEvent, MAIN_AGENT, projectRootOf, projectSubagentRoles, type TmbEvent, type TmbEventType, UNNAMED_AGENT } from "../../engine/index.ts";
import type { HookRun } from "../host-adapter.ts";
import { isObject, type JsonObject, leftoversTexts, RUN_TOOL_NAMES, TASK_CLOSE_TOOL_NAME, TASK_NAMING_TOOL_NAMES, usageOf } from "../common/index.ts";
import type { AntigravityAgentRoles } from "./agent-roles.ts";
import type { HookName } from "./hooks-json.ts";
import { agyLeftovers } from "./leftovers.ts";
import { type RequestFilter, runRequestsOf, subagentRequestsOf } from "./conversations.ts";
import { effortOfUsage, readTranscript, sessionReadingOf, startedConversationId, toolsOfTranscript, type TranscriptReading } from "./transcript.ts";
import { CALL_TOOLS_NOTE, connectingNote, DEFINE_AGENT_DENY_REASON, DEFINE_AGENT_TOOL, EDIT_TOOLS, HOST_ID, MODEL_FAMILY, MCP_FIELDS, MCP_TOOL, ROOT_CONVERSATION_META_KEY, SERVER_KEY, SPAWN_DENY_NOTE, SPAWN_FIELDS, SPAWN_TOOL, START_SUBAGENT_NOTE } from "./host.ts";

/**
 * The tmb events agy's hooks raise: the session start, a subagent's start and stop, and the calls of tmb's
 * tools a worker names its task with and those that need a run open. agy gives PostToolUse no failed start
 * tmb has seen, so no start failure. The main agent's prompt comes with its session start and with a turn's first model call.
 */
export const ANTIGRAVITY_EVENTS: readonly TmbEventType[] = ["session-start", "before-agent-start", "after-agent-stop", "worker-in-folder", "agent-tool-call", "main-agent-prompt"];

const TASK_NAMING_TOOLS: readonly string[] = TASK_NAMING_TOOL_NAMES;
const RUN_TOOLS: readonly string[] = RUN_TOOL_NAMES;

/** The answer that changes nothing: an allow, no injected step, no rewritten result. */
export const NOTHING = "{}";

function stringField(object: JsonObject, key: string): string | undefined {
  const value = object[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The agent's working folder agy names: the input's `cwd`, else its first workspace path. agy runs the hook from .agents/, so never the hook's own folder. */
function agentFolderOf(input: JsonObject): string | undefined {
  const workspaces = Array.isArray(input.workspacePaths) ? input.workspacePaths : [];
  const first = typeof workspaces[0] === "string" && workspaces[0].trim() !== "" ? workspaces[0] : undefined;
  return stringField(input, "cwd") ?? first;
}

/** The project the session runs in: from the agent's folder tmb looks up to the folder holding its record. */
function projectDirOf(input: JsonObject): string {
  return projectRootOf(agentFolderOf(input) ?? process.cwd());
}

/** The main agent's conversation, which every hook of the session names: tmb's id for the session. */
function hostSessionIdOf(input: JsonObject): string | undefined {
  return stringField(input, "rootConversationId") ?? stringField(input, "conversationId");
}

/** The subagent a hook came from, its own conversation; undefined for the main agent's hooks, whose conversation is the root. */
function subagentIdOf(input: JsonObject): string | undefined {
  const own = stringField(input, "conversationId");
  const root = stringField(input, "rootConversationId");
  return own !== undefined && root !== undefined && own !== root ? own : undefined;
}

function resolved(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

function denyReply(answer: Decision): string {
  return answer.decision === "deny" ? JSON.stringify({ decision: "deny", reason: answer.reason }) : NOTHING;
}

/**
 * Why a subagent's role may not use agy's edit tools, or null when it may: a role of the project's whose
 * tools have no edit right. The agent file's `tools` leaves them out, and the pre-tool hook guards again. Throws when
 * the record cannot be read.
 */
function editRefusal(projectDir: string, role: string): string | null {
  const subagent = projectSubagentRoles(projectDir, HOST_ID).find((each) => each.name === role);
  if (subagent === undefined || subagent.capabilities.includes("edit-files")) return null;
  return `The ${role} role may not edit files: its tools are ${subagent.capabilities.join(", ") || "none"}, with no edit-files. Report the change instead of making it.`;
}

/** A tool server call's own arguments: an object, or JSON text holding one; none otherwise. */
function toolArguments(args: JsonObject): JsonObject {
  const value = args[MCP_FIELDS.args];
  if (isObject(value)) return value;
  if (typeof value !== "string") return {};
  try {
    const parsedValue: unknown = JSON.parse(value);
    return isObject(parsedValue) ? parsedValue : {};
  } catch {
    return {};
  }
}

/** When a transcript's line was written, in ISO form; null when it names no time or is no JSON. */
function writtenAt(line: string): string | null {
  try {
    const entry: unknown = JSON.parse(line);
    const at = isObject(entry) && typeof entry.created_at === "string" ? Date.parse(entry.created_at) : Number.NaN;
    return Number.isNaN(at) ? null : new Date(at).toISOString();
  } catch {
    return null;
  }
}

/** The effort and the tool calls of the part of the transcript at `file`, read as `whole`, whose times `isIn` picks; a line that names no time goes with the one before it, or with the start of the file, which an empty `since` reads from. */
function partOf(file: string | undefined, whole: TranscriptReading, since: string, isIn: (at: string) => boolean): Pick<TranscriptReading, "effort" | "tools"> {
  // A file that could not be read has no part either.
  if (file === undefined || whole.tools === null) return whole;
  const usage = usageOf(whole.requests.filter(({ last }) => last !== null && isIn(last)));
  let kept = since === "";
  const lines = readFileSync(file, "utf8").split("\n").filter((line) => {
    const at = writtenAt(line);
    if (at !== null) kept = isIn(at);
    return kept;
  });
  return { effort: usage === null ? null : effortOfUsage(usage), tools: toolsOfTranscript(lines.join("\n")) };
}

/** The answer that puts `text` in the conversation, where it stays, as one system message; the one that changes nothing when it is empty. */
function injected(text: string): string {
  return text === "" ? NOTHING : JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
}

function parsed(stdinText: string): JsonObject {
  const input: unknown = stdinText.trim() === "" ? {} : JSON.parse(stdinText);
  return isObject(input) ? input : {};
}

/** What the planner is told of Antigravity's tools. A run no one attends, or one tmb started, is headless: agy waits for its tool servers there, so it needs no timer. */
function hostNoteOf(run: HookRun): string {
  const attended = !run.unattended && run.start === undefined;
  return [...(attended ? [connectingNote()] : []), CALL_TOOLS_NOTE, START_SUBAGENT_NOTE].join("\n\n");
}

/** Translates each agy hook tmb wires; one instance per adapter, with the record of which role each subagent runs. */
export class AntigravityHookTranslator {
  private readonly answers: Readonly<Record<HookName, (input: JsonObject, run: HookRun) => string>> = {
    "session-start": (input, run) => this.sessionStart(input, run),
    "pre-invocation": (input, run) => this.preInvocation(input, run),
    "pre-tool-use": (input) => this.preToolUse(input),
    "post-tool-use": (input) => this.postToolUse(input),
    stop: (input) => this.stop(input),
  };

  constructor(private readonly agentRoles: AntigravityAgentRoles) {}

  /** An event of `role`, in the session the input names; `hostAgentId` when the event is the subagent's own. */
  private eventOf(input: JsonObject, type: TmbEventType, action: string, role: string, hostAgentId?: string): TmbEvent {
    const hostSessionId = hostSessionIdOf(input);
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

  /** The subagent a hook came from with the role its start named; null for the main agent, or a subagent tmb saw no start of. */
  private subagentOf(input: JsonObject): { id: string; role: string } | null {
    const id = subagentIdOf(input);
    if (id === undefined) return null;
    const role = this.agentRoles.roleOf(projectDirOf(input), id);
    return role === undefined ? null : { id, role };
  }

  /**
   * The main agent's session start: the role and the project's state in one system message, opening the
   * record's session under its conversation. A subagent's own SessionStart gets nothing: its role's prompt
   * is its agent file's body, and its run was opened by the gate at its start. A first prompt that opens
   * with a start line is answered with the role it claimed instead.
   */
  private sessionStart(input: JsonObject, run: HookRun): string {
    if (subagentIdOf(input) !== undefined) return NOTHING;
    const projectDir = projectDirOf(input);
    const refreshed = run.refresh?.(projectDir) ?? null;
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
      texts: { withRole: true, hostNote: hostNoteOf(run), hostFamily: MODEL_FAMILY, model: stringField(input, "modelName"), leftovers: () => leftoversTexts(projectDir, run.unattended, agyLeftovers) },
      hostSessionId: hostSessionIdOf(input),
      folder: agentFolderOf(input),
      prompt: stringField(input, "lastUserInput"),
      requestedModel: stringField(input, "modelName"),
      start: run.start,
    });
    return injected(answer.context);
  }

  /**
   * Before each model call of the main agent, as agy has no prompt hook: what waits for the planner, which the
   * engine tells once. The prompt goes with a turn's first call alone, so no later call judges it again. A session
   * tmb started for a role hears no news, so its later calls ask for none. A subagent's call raises nothing.
   */
  private preInvocation(input: JsonObject, run: HookRun): string {
    if (subagentIdOf(input) !== undefined) return NOTHING;
    const session = { projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: hostSessionIdOf(input) };
    handleEvent({ type: "session-in-use", ...session });
    const opensTurn = input.invocationNum === 0;
    if (!opensTurn && run.start !== undefined) return NOTHING;
    return injected(
      handleEvent({
        type: "planner-turn",
        ...session,
        folder: agentFolderOf(input),
        ...(opensTurn ? { prompt: stringField(input, "lastUserInput") } : {}),
        requestedModel: stringField(input, "modelName"),
        start: run.start,
        activity: run.activity,
        connections: run.connections,
        updateNotice: run.updateNotice,
      }).context,
    );
  }

  /**
   * The main agent's start of a subagent, any agent's definition of a new one, which is denied, a
   * subagent's edit, or a subagent's call of one of tmb's tools; any other tool raises nothing. Every deny the engine gives reaches agy, such as a record tmb cannot
   * read, as the gates fail closed.
   */
  private preToolUse(input: JsonObject): string {
    // A session its last idle Stop ended is in use again.
    handleEvent({ type: "session-in-use", projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: hostSessionIdOf(input) });
    const call = isObject(input.toolCall) ? input.toolCall : {};
    const tool = stringField(call, "name");
    const args = isObject(call.args) ? call.args : {};
    if (tool === SPAWN_TOOL) return this.spawn(input, args);
    if (tool === DEFINE_AGENT_TOOL) return denyReply({ decision: "deny", reason: DEFINE_AGENT_DENY_REASON });
    if (tool !== undefined && EDIT_TOOLS.includes(tool)) return this.edit(input);
    if (tool === MCP_TOOL && stringField(args, MCP_FIELDS.server) === SERVER_KEY) return this.tmbToolCall(input, args);
    return NOTHING;
  }

  /**
   * The main agent's start of a subagent: the gate judges it under the agent file `TypeName` names, from
   * the start line its plain `Prompt` holds. An allowed start of a tmb role opens its run; a denied one says
   * how to start a subagent in agy. A subagent's own start of another raises nothing.
   */
  private spawn(input: JsonObject, args: JsonObject): string {
    if (subagentIdOf(input) !== undefined) return NOTHING;
    const role = stringField(args, SPAWN_FIELDS.role) ?? UNNAMED_AGENT;
    const action = stringField(args, SPAWN_FIELDS.prompt) ?? "";
    const answer = decide({
      ...this.eventOf(input, "before-agent-start", action, role),
      folder: stringField(input, "cwd"),
      runner: role,
      sessionModel: stringField(input, "modelName"),
    });
    return denyReply(answer.decision === "deny" ? { ...answer, reason: `${answer.reason} ${SPAWN_DENY_NOTE}` } : answer);
  }

  /** A subagent's edit, denied when its role's tools have no edit right; the main agent's edits, and an unknown subagent's, are not judged. */
  private edit(input: JsonObject): string {
    const subagent = this.subagentOf(input);
    if (subagent === null) return NOTHING;
    let refusal: string | null;
    try {
      refusal = editRefusal(projectDirOf(input), subagent.role);
    } catch (error) {
      refusal = `tmb cannot read the ${subagent.role} role's tools, so it allows no edit: ${error instanceof Error ? error.message : String(error)}`;
    }
    return refusal === null ? NOTHING : denyReply({ decision: "deny", reason: refusal });
  }

  /**
   * A subagent's call of one of tmb's tools that names a task or needs a run open, under the role its start
   * named. A worker naming its task from a folder that is not the project's raises the folder gate; agy
   * gives a subagent the project folder as cwd, which must never be adopted as a task's worktree, so from
   * there the call only reopens or binds its run. A main session that claimed a run is judged as that run's
   * agent; any other main agent's calls raise nothing.
   */
  private tmbToolCall(input: JsonObject, args: JsonObject): string {
    const main = subagentIdOf(input) === undefined;
    const agent = main ? { id: undefined, role: MAIN_AGENT } : this.subagentOf(input);
    const tool = stringField(args, MCP_FIELDS.tool);
    if (agent === null || tool === undefined) return NOTHING;
    const judge = main ? decideClaimed : decide;
    const naming = TASK_NAMING_TOOLS.includes(tool);
    if (!naming && !RUN_TOOLS.includes(tool)) return NOTHING;
    const folder = agentFolderOf(input);
    const task = stringField(toolArguments(args), "id");
    const projectDir = projectDirOf(input);
    if (naming && (main || agent.role === "worker") && folder !== undefined && task !== undefined && resolved(folder) !== resolved(projectDir)) {
      const closing = tool === TASK_CLOSE_TOOL_NAME;
      return denyReply(judge({ ...this.eventOf(input, "worker-in-folder", folder, agent.role, agent.id), task: task.toUpperCase(), ...(closing ? { closing } : {}) }));
    }
    return denyReply(judge(this.eventOf(input, "agent-tool-call", tool, agent.role, agent.id)));
  }

  /**
   * After the main agent's start of a subagent: agy names the new subagent's conversation in the result, so
   * tmb records its role for that conversation's later hooks and binds it to the run the gate opened. A
   * failed start names none.
   */
  private postToolUse(input: JsonObject): string {
    const call = isObject(input.toolCall) ? input.toolCall : {};
    if (stringField(call, "name") !== SPAWN_TOOL || subagentIdOf(input) !== undefined || stringField(input, "error") !== undefined) return NOTHING;
    const args = isObject(call.args) ? call.args : {};
    const role = stringField(args, SPAWN_FIELDS.role);
    const result = stringField(input, "result");
    const id = result === undefined ? undefined : startedConversationId(result);
    if (role === undefined || id === undefined) return NOTHING;
    this.agentRoles.remember(projectDirOf(input), id, role);
    decide({ ...this.eventOf(input, "agent-tool-call", SPAWN_TOOL, role, id), started: true });
    return NOTHING;
  }

  /**
   * An agent's turn ended, with its tokens, effort and tool calls read from the transcript the input names. A subagent's ends its
   * run, except when `fullyIdle` is false: it waits for a background command or another agent, and agy
   * raises Stop again. agy has no session end event, so each Stop of the main agent saves the session's
   * tokens so far, or ends the run its session claimed, which its next tmb call reopens. One that is not
   * `fullyIdle` false is the last agy raises of an `agy --print` run, which no hook input tells from a turn of
   * a session that goes on: it ends the session's row, and a later call or Stop of the session moves that end. A subagent tmb saw no start of raises nothing.
   */
  private stop(input: JsonObject): string {
    if (subagentIdOf(input) === undefined) return this.mainAgentStop(input);
    const subagent = this.subagentOf(input);
    if (subagent === null || input.fullyIdle === false) return NOTHING;
    const file = stringField(input, "transcriptPath");
    const transcript = readTranscript(file);
    const readingOf = ({ effort, tools }: Pick<TranscriptReading, "effort" | "tools">, isIn?: RequestFilter) => {
      const { cost, ...requests } = subagentRequestsOf(file, transcript, subagent.id, hostSessionIdOf(input)!, isIn);
      return { cost, ...requests, ...(cost === null ? {} : { usageSource: "transcript" as const }), ...(effort === null ? {} : { effort }), ...(tools ?? {}) };
    };
    decide({
      ...this.eventOf(input, "after-agent-stop", subagent.role, subagent.role, subagent.id),
      ...readingOf(transcript),
      readPart: (since = "", until = "9999") => {
        const isIn = (at: string) => at >= since && at <= until;
        return readingOf(partOf(file, transcript, since, isIn), ({ last }) => last !== null && isIn(last));
      },
    });
    return NOTHING;
  }

  private mainAgentStop(input: JsonObject): string {
    const file = stringField(input, "transcriptPath");
    const transcript = readTranscript(file);
    const reading = sessionReadingOf(transcript);
    const session = { projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: hostSessionIdOf(input) };
    handleEvent({ type: "main-agent-stop", ...session, read: () => ({ ...reading, ...runRequestsOf(file, transcript) }) });
    handleEvent({ type: "session-usage", ...session, cost: reading.cost, requests: reading.requests, idle: input.fullyIdle !== false });
    return NOTHING;
  }

  /** The project a hook's input names; null when the input is no JSON. */
  projectOf(stdinText: string): string | null {
    try {
      return projectDirOf(parsed(stdinText));
    } catch {
      return null;
    }
  }

  /** The main agent's conversation a hook's input names; null when it names none or is no JSON. */
  sessionIdOf(stdinText: string): string | null {
    try {
      return hostSessionIdOf(parsed(stdinText)) ?? null;
    } catch {
      return null;
    }
  }

  /** Turns agy's hook input into the engine's event and the engine's answer into agy's JSON. Throws on an unknown hook or bad input. */
  answer(event: string, stdinText: string, run: HookRun): string {
    const answer = Object.hasOwn(this.answers, event) ? this.answers[event as HookName] : undefined;
    if (!answer) throw new Error(`unknown hook event '${event}'`);
    return answer(parsed(stdinText), run);
  }
}

/** The main agent's conversation that made a tool call, from the call's `_meta`; null when it names none. */
export function sessionIdOfMeta(meta: unknown): string | null {
  if (!isObject(meta)) return null;
  const id = meta[ROOT_CONVERSATION_META_KEY];
  return typeof id === "string" && id.trim() !== "" ? id.trim() : null;
}
