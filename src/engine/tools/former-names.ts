// The former names of tools and of their inputs, which a call may still use: a session that listed the
// tools before an update keeps calling them by those names. No tool list, schema or description shows one.
import { HandlerError } from "./errors.ts";

/** Each former tool name, with the tool's name now. */
export const FORMER_TOOL_NAMES: Readonly<Record<string, string>> = {
  team_role_change: "team_role_permission_set",
};

/** By a tool's name now, each former name of one of its inputs, with the input's name now. */
export const FORMER_INPUT_NAMES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  code_graph_area_set: { asked_as: "search_terms", placements: "symbols" },
  code_graph_concept_set: { asked_as: "search_terms" },
};

/** The tool's name now, for a former one; any other name as it is. */
export function currentToolName(name: string): string {
  return Object.hasOwn(FORMER_TOOL_NAMES, name) ? FORMER_TOOL_NAMES[name]! : name;
}

/** `input` with each former input name of `tool` as its name now; refuses one input given under both names. */
export function currentInput(tool: string, input: Record<string, unknown>): Record<string, unknown> {
  if (!Object.hasOwn(FORMER_INPUT_NAMES, tool)) return input;
  const current = { ...input };
  for (const [former, name] of Object.entries(FORMER_INPUT_NAMES[tool]!)) {
    if (!Object.hasOwn(current, former)) continue;
    if (Object.hasOwn(current, name)) throw new HandlerError("invalid_input", `${tool} takes ${name} once: ${former} is its former name; give ${name} alone`);
    current[name] = current[former];
    delete current[former];
  }
  return current;
}
