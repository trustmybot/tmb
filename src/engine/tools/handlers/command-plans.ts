// The planner's two tools on a command's plan (docs/architecture/COMMAND_PLAN.md): one reads it with
// its questions laid out to show, one applies the user's answers. The command line hands in the plans.
import { type Answers, applyPlan, type CommandPlan, commandPlan, PLANNED_COMMANDS, type PlanAnswer, type PlannedCommand, type PlannedRun, type Questionnaire } from "../../session/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { answersById, AS_TEXT_FIELD, lastAsText, withQuestions } from "./asked-questions.ts";
import type { Asking, OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";

const COMMAND_FIELD = { type: "string", description: "The command, as typed after tmb.", enum: PLANNED_COMMANDS } as const;

function plannedRun(context: OperationContext, command: PlannedCommand): PlannedRun {
  if (context.commandPlans === undefined) throw new HandlerError("refused", "no command's plan can be read in this run");
  return context.commandPlans[command]();
}

/** The plan as a session gets it: `ask` holds its inputs, laid out to show the user. */
export type ShownPlan = Omit<CommandPlan, "inputs"> & {
  ask?: unknown;
  /** What the user answered in a form, by question id; only where a form asked. */
  answers?: Answers;
  then: string;
};

const ANSWERED = "The user answered in a form: answers holds what they picked. Pass it to command_apply as it is, with this fingerprint; never change an answer. An empty answers applies nothing that is asked.";

function nextStep({ questions }: Questionnaire, { effects, notes }: CommandPlan, unattended: boolean): string {
  const told = [...(effects.length > 0 ? ["the effects"] : []), ...(notes.length > 0 ? ["the notes"] : [])];
  const tell = told.length === 0 ? "" : `Tell the user ${told.join(" and ")}. `;
  if (questions.length === 0) return effects.length === 0 ? "There is nothing to apply: tell the user the notes." : `${tell}Nothing is asked: call command_apply with answers {} and this fingerprint.`;
  if (unattended) return "No one can answer in this run, so ask nothing and apply none of what is asked; command_apply with answers {} applies the effects alone.";
  return `${tell}Show the user every question as it is written, then pass the answers to command_apply with this fingerprint, each under its question's id. An answer is the user's own: never answer for them.`;
}

/** What a plan does with no question and what it notes, for the user to read before a form's questions. */
function toldBefore({ effects, notes }: CommandPlan): string {
  return [...(effects.length === 0 ? [] : ["Applying this plan also does:", ...effects.map(({ change, where }) => `- ${change}: ${where}`)]), ...notes].join("\n");
}

function askingOf(run: PlannedRun, context: OperationContext): Asking {
  const plan = commandPlan(run);
  const { inputs: _, ...document } = plan;
  const then = nextStep(run.questionnaire, plan, context.unattended === true);
  return { questionnaire: run.questionnaire, answer: { ...document, ask: null, then: "" }, step: { field: "then", ui: then, text: then }, form: { before: toldBefore(plan), answered: ANSWERED } };
}

// --- command_plan --------------------------------------------------------------------------

export const commandPlanSchema: InputSchema = {
  type: "object",
  properties: { command: COMMAND_FIELD, as_text: AS_TEXT_FIELD },
  required: ["command"],
  additionalProperties: false,
};

export async function commandPlanRead(_store: Store, _actor: Actor, input: unknown, context: OperationContext): Promise<ShownPlan> {
  const { command, as_text } = validateInput<{ command: PlannedCommand; as_text?: boolean }>("command_plan", commandPlanSchema, input);
  const run = plannedRun(context, command);
  return withQuestions<ShownPlan>(askingOf(run, context), context, as_text);
}

// --- command_apply -------------------------------------------------------------------------

export const commandApplySchema: InputSchema = {
  type: "object",
  properties: {
    command: COMMAND_FIELD,
    answers: { type: "object", description: "Each answer under its question's text or id: label or value, a number only of the numbered text, or a list.", additionalProperties: {} },
    fingerprint: { type: "string", description: "The plan's fingerprint.", pattern: NOT_BLANK },
  },
  required: ["command", "answers", "fingerprint"],
  additionalProperties: false,
};

export type CommandApplyResult = Exclude<PlanAnswer, { state: "stale" }> | { state: "stale"; plan: ShownPlan };

export async function commandApply(_store: Store, _actor: Actor, input: unknown, context: OperationContext): Promise<CommandApplyResult> {
  const { command, answers, fingerprint } = validateInput<{ command: PlannedCommand; answers: Record<string, unknown>; fingerprint: string }>("command_apply", commandApplySchema, input);
  const run = plannedRun(context, command);
  const answer = await applyPlan(run, { answers, fingerprint, unattended: context.unattended, read: (questionnaire, given) => answersById(questionnaire, given, context) });
  if (answer.state !== "stale") return answer;
  return withQuestions<CommandApplyResult>({ ...askingOf(run, context), within: { field: "plan", beside: { state: "stale" } } }, context, lastAsText(run.questionnaire, context));
}
