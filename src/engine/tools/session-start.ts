// session_start: the one tool that gives a planner its prompt and the project's state where the host does not
// run tmb's session start hook, and the server's instructions that name it. Listed only in that case.
import type { Tool } from "@modelcontextprotocol/server";
import type { InputSchema } from "./handlers/index.ts";
import { DEFAULT_HOST_ROLE, type HostRole } from "../workspace/index.ts";
import { validateInput } from "./input.ts";

export const SESSION_START_TOOL = "session_start";

/** What the tool server needs of a host that does not run tmb's session start hook, which the command line hands it from the host's adapter. */
export type UnrunHooks = {
  /** What the user does so that the host runs them. */
  readonly remedy: string;
  /** The text the session start hook would have given the session of the call with this `_meta`, its record's session opened. Throws when there is none. */
  readonly startText: (meta: unknown) => Promise<string>;
  /** Whether a subagent made the call with this `_meta`. */
  readonly isSubagentCall: (meta: unknown) => boolean;
};

const INPUT_SCHEMA: InputSchema = { type: "object", properties: {}, required: [], additionalProperties: false };

/** session_start as tools/list gives it, with no input, as its caller does not know its role yet. It opens the session in the record and reads the project's remote, as the hook does. */
export function sessionStartDefinition(): Tool {
  return {
    name: SESSION_START_TOOL,
    title: "Start the session",
    description:
      "Your role and the project's state, which this host's session start did not give you, as it does not run tmb's hooks. Use it once, before you answer the user's first message, and follow what it returns. It is the main session's alone: never call it when you were started as a worker, a reviewer or another subagent.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { ...INPUT_SCHEMA, required: [] } as Tool["inputSchema"],
  };
}

/** The server's instructions on `hostName`, whose main agent has the role `role`. Codex gives its current models about 300 characters of them, so they stay under 280. */
export function unrunHooksInstructions(hostName: string, role: HostRole = DEFAULT_HOST_ROLE): string {
  if (role !== DEFAULT_HOST_ROLE) {
    return `You are this project's ${role}, but ${hostName} skipped tmb's hooks, so your prompt is missing. At the user's first message, even a bare greeting, call the tool ${SESSION_START_TOOL} of this server before you answer. Not if you were started as a subagent.`;
  }
  return `You are bro, this project's planner ("@bro" is you), but ${hostName} skipped tmb's hooks, so your prompt is missing. At the user's first message, even a bare greeting, call the tool ${SESSION_START_TOOL} of this server before you answer. Not if you were started as a worker or reviewer.`;
}

/** Throws a HandlerError for any input: session_start takes none. The server reads a role sent all the same before this. */
export function checkSessionStartInput(given: unknown): void {
  validateInput(SESSION_START_TOOL, INPUT_SCHEMA, given);
}

/** The refusal of a call by an agent that is not the main session's. */
export const NOT_THE_MAIN_SESSION = `${SESSION_START_TOOL} is for the main session alone, and you were started for another role: go on with your own role, as your first message gives it`;

/** The answer: what the planner tells the user first, then the hook's text. */
export function sessionStartAnswer(hostName: string, remedy: string, text: string): string {
  return `Tell the user in your first answer: ${hostName} is not running tmb's hooks, so tmb's checks before a tool call do not run in this session. To fix it: ${remedy} Only the user can trust them; never do it for them.\n\n${text}`;
}
