// Codex's hooks in, the engine's events out; the engine's answers back as Codex reads a hook: plain
// text on stdout for the model, and for a deny exit code 2 with the reason on stderr.
import { type Decision, decide, handleEvent, MAIN_AGENT, projectRootOf, type TmbEvent, type TmbEventType } from "../../engine/index.ts";
import type { HookReply, HookRun } from "../host-adapter.ts";
import { isObject, type JsonObject, RUN_TOOL_NAMES, TASK_CLOSE_TOOL_NAME, TASK_NAMING_TOOL_NAMES } from "../common/index.ts";
import type { HookName } from "./hooks-json.ts";
import { DENY_EXIT_CODE, HOST_ID, toolName } from "./host.ts";

const TASK_CLOSE_TOOL = toolName(TASK_CLOSE_TOOL_NAME);
const TASK_NAMING_TOOLS: readonly string[] = TASK_NAMING_TOOL_NAMES.map(toolName);
const RUN_TOOLS: readonly string[] = RUN_TOOL_NAMES.map(toolName);

/**
 * The tmb events Codex's hooks raise: the session start, and the main agent's calls of tmb's tools
 * a worker names its task with and those that need a run open. Codex's own subagents are not wired
 * yet, so no agent start, start failure or stop.
 */
export const CODEX_EVENTS: readonly TmbEventType[] = ["session-start", "worker-in-folder", "agent-tool-call"];

function stringField(object: JsonObject, key: string): string | undefined {
  const value = object[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The project the session runs in: Codex sets no variable that names it, so from the input's cwd tmb looks up to the folder holding its record. */
function projectDirOf(input: JsonObject): string {
  return projectRootOf(stringField(input, "cwd") ?? process.cwd());
}

/** Codex's own id for the session a hook came from; the tool server reads the same id from each call's `_meta`. */
function hostSessionIdOf(input: JsonObject): string | undefined {
  return stringField(input, "session_id");
}

/** An event of the session's main agent: Codex names no agent on a hook, so the engine takes the host's role in the record. */
function eventOf(input: JsonObject, type: TmbEventType, action: string): TmbEvent {
  const hostSessionId = hostSessionIdOf(input);
  return { type, projectDir: projectDirOf(input), host: HOST_ID, role: MAIN_AGENT, action, ...(hostSessionId === undefined ? {} : { hostSessionId }) };
}

/** The engine's deny as Codex's: exit code 2 with the reason on stderr, which Codex gives the model. An allow says nothing. */
function denyReply(answer: Decision): string | HookReply {
  if (answer.decision === "allow") return "";
  return { stdout: "", stderr: answer.reason ?? "tmb denied the call", exitCode: DENY_EXIT_CODE };
}

function parsed(stdinText: string): JsonObject {
  const input: unknown = stdinText.trim() === "" ? {} : JSON.parse(stdinText);
  return isObject(input) ? input : {};
}

/** Translates each Codex hook tmb wires; one instance per adapter. */
export class CodexHookTranslator {
  private readonly answers: Readonly<Record<HookName, (input: JsonObject, run: HookRun) => string | HookReply>> = {
    "session-start": (input, run) => this.sessionStart(input, run),
    "user-prompt-submit": (input) => this.userPromptSubmit(input),
    "pre-tool-use": (input) => this.preToolUse(input),
    "session-end": (input) => this.sessionEnd(input),
  };

  /**
   * The role and the project's state in one text, opening the record's session under Codex's
   * session_id. Codex gives SessionStart's stdout to the model as plain text. Its cap on that text is
   * not measured, so tmb names no budget and the engine cuts nothing.
   */
  private sessionStart(input: JsonObject, run: HookRun): string {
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
      texts: { withRole: true },
      hostSessionId: hostSessionIdOf(input),
    });
    return answer.context;
  }

  /**
   * A call of one of tmb's tools a worker names its task with, or one that needs a run open; any
   * other tool raises nothing. Every deny the engine gives reaches Codex, such as a record tmb cannot
   * read, as the gates fail closed; the tool's own handler would refuse such a call too.
   */
  private preToolUse(input: JsonObject): string | HookReply {
    const tool = stringField(input, "tool_name");
    if (tool === undefined) return "";
    if (TASK_NAMING_TOOLS.includes(tool)) {
      const toolInput = isObject(input.tool_input) ? input.tool_input : {};
      const folder = stringField(input, "cwd");
      const task = stringField(toolInput, "id");
      if (folder === undefined || task === undefined) return "";
      const closing = tool === TASK_CLOSE_TOOL;
      return denyReply(decide({ ...eventOf(input, "worker-in-folder", folder), task: task.toUpperCase(), ...(closing ? { closing } : {}) }));
    }
    if (RUN_TOOLS.includes(tool)) return denyReply(decide(eventOf(input, "agent-tool-call", tool)));
    return "";
  }

  /** Before the main agent's turn: what changed outside its chat since it was last told, as plain text; nothing when nothing is new. */
  private userPromptSubmit(input: JsonObject): string {
    return handleEvent({ type: "planner-turn", projectDir: projectDirOf(input), host: HOST_ID }).context;
  }

  /** Codex takes no answer to a session's end; the session's row ends. tmb reads no Codex token use yet, so the row has no cost. */
  private sessionEnd(input: JsonObject): string {
    handleEvent({ type: "session-end", projectDir: projectDirOf(input), host: HOST_ID, hostSessionId: hostSessionIdOf(input), cost: null });
    return "";
  }

  /** The project a hook's input names; null when the input is no JSON. */
  projectOf(stdinText: string): string | null {
    try {
      return projectDirOf(parsed(stdinText));
    } catch {
      return null;
    }
  }

  /** Codex's own id for the session a hook's input comes from; null when it names none or is no JSON. */
  sessionIdOf(stdinText: string): string | null {
    try {
      return hostSessionIdOf(parsed(stdinText)) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Turns Codex's hook input into the engine's event and the engine's answer into Codex's: the stdout
   * text, empty when there is nothing to say, or a deny reply. Throws on an unknown hook or bad input.
   */
  answer(event: string, stdinText: string, run: HookRun): string | HookReply {
    const answer = Object.hasOwn(this.answers, event) ? this.answers[event as HookName] : undefined;
    if (!answer) throw new Error(`unknown hook event '${event}'`);
    return answer(parsed(stdinText), run);
  }
}

/** Codex's own id for the session that made a tool call, from the call's `_meta.sessionId`; null when it names none. */
export function sessionIdOfMeta(meta: unknown): string | null {
  if (!isObject(meta)) return null;
  const id = meta.sessionId;
  return typeof id === "string" && id.trim() !== "" ? id.trim() : null;
}
