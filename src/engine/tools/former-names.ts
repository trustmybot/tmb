// The names tmb's own tools and inputs had before, so a session open during an update, which still
// lists them, calls the renamed ones. The tool server reads a call through this table before anything
// else judges it, the permission check included. tools/list never shows an old name.
import { HandlerError } from "./errors.ts";

/** Each former tool name, with the name the tool has now. */
export const FORMER_TOOLS: Readonly<Record<string, string>> = { team_role_change: "team_role_permission_set" };

/** By the tool's name now, each former input name with the name the input has now. */
export const FORMER_INPUTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  code_graph_area_set: { asked_as: "search_terms", placements: "symbols" },
  code_graph_concept_set: { asked_as: "search_terms" },
};

/** The name now of the tool a call names. */
export function currentToolName(name: string): string {
  return Object.hasOwn(FORMER_TOOLS, name) ? FORMER_TOOLS[name]! : name;
}

/** A call's input for the tool now named `tool`, each former input name replaced by the name now; refused where a call gives both. */
export function currentInput(tool: string, input: Record<string, unknown>): Record<string, unknown> {
  const names = Object.hasOwn(FORMER_INPUTS, tool) ? FORMER_INPUTS[tool]! : {};
  const former = Object.keys(names).find((old) => Object.hasOwn(input, old) && Object.hasOwn(input, names[old]!));
  if (former !== undefined) throw new HandlerError("invalid_input", `${former} is the former name of ${names[former]}: give ${names[former]} alone`);
  return Object.fromEntries(Object.entries(input).map(([field, value]) => [Object.hasOwn(names, field) ? names[field]! : field, value]));
}
