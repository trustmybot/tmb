// The names tmb's own tools and inputs had before, so a session open during an update, which still
// lists them, calls the renamed ones. The tool server reads a call through this table before anything
// else judges it, the permission check included. tools/list never shows an old name.
import { BOTOB_COMMAND } from "../platform/index.ts";
import { SEND_NEW } from "../session/index.ts";
import { FORMER_TOOLS } from "../team/index.ts";
import { HandlerError } from "./errors.ts";

/** Each former tool name, with the name the tool has now. */
export { FORMER_TOOLS };

const REMOVED_TOOLS: Readonly<Record<string, string>> = {
  session_message: `session_message is gone: claim an outside change with change_claim, and write to another planner session with BoToB (${BOTOB_COMMAND} send)`,
};

/** By the tool's name now, each former input name with the name the input has now. */
export const FORMER_INPUTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  code_graph_area_set: { asked_as: "search_terms", placements: "symbols" },
  code_graph_concept_set: { asked_as: "search_terms" },
};

/** feedback_send's former inputs, a yes and the match to add to, as the answer that means the same; refused where they are no yes, as they were. */
function feedbackAnswer({ human_answer, add_to, ...input }: Record<string, unknown>): Record<string, unknown> {
  if (human_answer === undefined && add_to === undefined) return input;
  if (input.answer !== undefined) throw new HandlerError("invalid_input", "human_answer and add_to are the former inputs of answer: give answer alone");
  if (human_answer !== "yes") throw new HandlerError("invalid_input", "feedback_send needs human_answer `yes`, given only once the user said yes to the draft");
  if (add_to === undefined) return { ...input, answer: SEND_NEW };
  if (typeof add_to !== "string" || !add_to.includes("://")) throw new HandlerError("invalid_input", "add_to must be the url of one of the draft's matches");
  return { ...input, answer: add_to.trim() };
}

/** By the tool's name now, how a call with inputs that no one input replaces reads now. */
const FORMER_CALLS: Readonly<Record<string, (input: Record<string, unknown>) => Record<string, unknown>>> = { feedback_send: feedbackAnswer };

/** What a call of a tool that tmb has no more is refused with; null for any other name. */
export const removedToolRefusal = (name: string): string | null => (Object.hasOwn(REMOVED_TOOLS, name) ? REMOVED_TOOLS[name]! : null);

/** The name now of the tool a call names. */
export function currentToolName(name: string): string {
  return Object.hasOwn(FORMER_TOOLS, name) ? FORMER_TOOLS[name]! : name;
}

/** A call's input for the tool now named `tool`, each former input read as the input now; refused where a call gives both. */
export function currentInput(tool: string, input: Record<string, unknown>): Record<string, unknown> {
  const names = Object.hasOwn(FORMER_INPUTS, tool) ? FORMER_INPUTS[tool]! : {};
  const former = Object.keys(names).find((old) => Object.hasOwn(input, old) && Object.hasOwn(input, names[old]!));
  if (former !== undefined) throw new HandlerError("invalid_input", `${former} is the former name of ${names[former]}: give ${names[former]} alone`);
  const renamed = Object.fromEntries(Object.entries(input).map(([field, value]) => [Object.hasOwn(names, field) ? names[field]! : field, value]));
  return Object.hasOwn(FORMER_CALLS, tool) ? FORMER_CALLS[tool]!(renamed) : renamed;
}
