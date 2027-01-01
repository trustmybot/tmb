// tool_call: the one tool that reaches the rest of tmb's tools by exact name, in a planner's session on
// a local model, whose first request holds only a short list of definitions (trustmybot/tmb#1123).
import type { Tool } from "@modelcontextprotocol/server";
import { effectivePermissions } from "../gates/index.ts";
import { similarNames, typingDistance } from "../platform/index.ts";
import { PLANNER_ROLE, type Store } from "../record/index.ts";
import { localRoleTools, TOOL_CALL } from "../team/index.ts";
import { openProjectStore } from "../workspace/index.ts";
import { currentToolName, removedToolRefusal } from "./former-names.ts";
import { changesInForce, codeGraphListingOf, codeGraphTools, HandlerError, type InputSchema, isToolName, NO_GRAPH_LISTING, OPERATIONS, toolsOutOfReach } from "./handlers/index.ts";
import { NOT_BLANK, validateInput } from "./input.ts";

const INPUT_SCHEMA: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "The tool's exact name.", pattern: NOT_BLANK },
    input: { type: "object", description: "The tool's input, as its definition says; {} for none. Left out, the tool does not run.", additionalProperties: {} },
  },
  required: ["name"],
  additionalProperties: false,
};

const DESCRIPTION =
  "Reach a tmb tool that is not in your tool list, by its exact name. With name alone it answers with that tool's description and input schema; with name and input it runs the tool and gives its answer. Use it when no listed tool does the job: read the definition before a tool's first use.";

/**
 * tool_call as tools/list gives it. Its annotations are those of the least safe tool it can run. `names`
 * are the tools it reaches, for a host whose instruction has no room for them.
 */
export function toolCallDefinition(roleField: object, names: readonly string[] = []): Tool {
  return {
    name: TOOL_CALL,
    title: "Call another tool",
    description: names.length === 0 ? DESCRIPTION : `${DESCRIPTION} The names: ${names.join(", ")}.`,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: { ...INPUT_SCHEMA, properties: { ...INPUT_SCHEMA.properties, role: roleField }, required: [...INPUT_SCHEMA.required] } as Tool["inputSchema"],
  };
}

/** What a call of tool_call asks for: a tool's definition, or its run with `input`. */
export type ToolCallRequest = { definition: Tool } | { name: string; input: Record<string, unknown> };

const NEAREST_NAMED = 3;

function nearestNames(typed: string, names: readonly string[]): string[] {
  const close = names.filter((name) => typed.endsWith(name) || similarNames(typed, [name]).length > 0);
  const byDistance = close.length > 0 ? close : [...names];
  return byDistance.sort((a, b) => typingDistance(typed, a) - typingDistance(typed, b)).slice(0, NEAREST_NAMED);
}

/** Reads tool_call's own input, where `listed` are the tools tools/list gives; throws a HandlerError for a name it cannot reach. */
export function readToolCall(given: unknown, listed: readonly Tool[]): ToolCallRequest {
  const { name: named, input } = validateInput<{ name: string; input?: Record<string, unknown> }>(TOOL_CALL, INPUT_SCHEMA, given);
  if (named === TOOL_CALL) throw new HandlerError("invalid_input", `${TOOL_CALL} cannot call itself; name the tool you need`);
  const removed = removedToolRefusal(named);
  if (removed !== null) throw new HandlerError("refused", removed);
  const name = currentToolName(named);
  const reachable = listed.filter((tool) => tool.name !== TOOL_CALL);
  if (!isToolName(name)) {
    throw new HandlerError("not_found", `no tool is named ${named}; the nearest names are ${nearestNames(named, reachable.map((tool) => tool.name)).join(", ")}`);
  }
  if (input !== undefined) return { name, input };
  const definition = reachable.find((tool) => tool.name === name);
  if (definition === undefined) throw new HandlerError("not_found", `${name} is not listed now, as this project's code graph does not hold what it reads`);
  return { definition };
}

/** Of the tools `listed`, those the planner's role may use and a local planner's session does not start with. With no record, by the role's default permissions. */
export function namesByToolCall(listed: readonly string[], store: Store | null): string[] {
  const permissions = effectivePermissions(PLANNER_ROLE, store === null ? [] : changesInForce(store));
  const left = new Set([...toolsOutOfReach(permissions), ...localRoleTools(PLANNER_ROLE, true)!]);
  return listed.filter((name) => !left.has(name));
}

/** The names namesByToolCall gives of the tools the server lists for the project now, for the planner's instruction. */
export function toolsByToolCall(projectDir?: string): string[] {
  const opened = projectDir === undefined ? null : openProjectStore(projectDir, { create: false });
  const store = opened?.ok === true ? opened.store : null;
  try {
    const listing = projectDir === undefined ? NO_GRAPH_LISTING : codeGraphListingOf(store, projectDir);
    return namesByToolCall([...Object.keys(OPERATIONS), ...codeGraphTools(listing, {}).map((tool) => tool.name)], store);
  } finally {
    store?.close();
  }
}
