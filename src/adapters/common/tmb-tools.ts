// tmb's own tools whose calls a host's hook turns into tmb events, by tmb's names for them; each
// adapter writes them as its host names a tool server's tools.

import { TOOL_CALL } from "../../engine/index.ts";
import { isObject, type JsonObject } from "./json-file.ts";

/** The tool a worker closes its task with: the one naming call the gate may deny. */
export const TASK_CLOSE_TOOL_NAME = "task_close";

/** The tools a worker names its task with; the first call tells tmb the worker's folder. */
export const TASK_NAMING_TOOL_NAMES = ["task_brief", TASK_CLOSE_TOOL_NAME] as const;

/**
 * The tools, beside the ones a worker names its task with, that need their caller's run open: a
 * resumed subagent's call of one reopens the run its earlier stop ended (trustmybot/tmb#736).
 */
export const RUN_TOOL_NAMES = ["feature_brief", "feature_review"] as const;

/** tmb's key among a host's tool servers. */
export const SERVER_KEY = "tmb";

const TOOL_PREFIX = `mcp__${SERVER_KEY}__`;
/** tool_call as the hosts that open a local planner name it in a hook's input. */
export const TOOL_CALL_TOOL = `${TOOL_PREFIX}${TOOL_CALL}`;

/** The tool a call runs and its input, by the host's names: for a run by tool_call the tool it names, else the call as it is, a read of a definition included. */
export function calledTool(tool: string, input: JsonObject): { tool: string; input: JsonObject } {
  if (tool !== TOOL_CALL_TOOL || typeof input.name !== "string" || !isObject(input.input)) return { tool, input };
  return { tool: `${TOOL_PREFIX}${input.name}`, input: input.input };
}
