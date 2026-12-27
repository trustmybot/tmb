// A command's plan: what a command that asks would do and the questions it needs answered, as one
// document an agent or a script reads (docs/architecture/COMMAND_PLAN.md), and the one apply of the
// answers. The command line and the planner's tools serve the same document.
import { createHash } from "node:crypto";
import { checkAnswer } from "./answer-options.ts";
import { type Answer, AnswerError, type Answers, type Question, type Questionnaire, type QuestionOption } from "./questionnaire.ts";

/** Every command that has a plan, as it is typed after the program's name. */
export const PLANNED_COMMANDS = ["doctor --fix"] as const;
export type PlannedCommand = (typeof PLANNED_COMMANDS)[number];

/** The document's format number. */
export const PLAN_FORMAT = 1;
/** The tool that applies a plan's answers in a session. */
export const APPLY_TOOL = "command_apply";

/** Something a command changes: what, where, and the command that reverses it, or null. */
export type PlanEffect = { change: string; where: string; undo: string | null };

export type PlanInput = {
  id: string;
  flag: string;
  topic: string;
  lead_in: string;
  question: string;
  kind: Question["kind"] | "text";
  options: { value: string; label: string; detail: string }[];
  other: string | null;
  current: Answer | null;
  suggestion: { value: Answer; reason: string } | null;
  default: Answer | null;
  required: boolean;
  ask_human: boolean;
  human_step: boolean;
};

export type CommandPlan = {
  format: typeof PLAN_FORMAT;
  command: PlannedCommand;
  purpose: string;
  effects: PlanEffect[];
  found: { label: string; value: string }[];
  inputs: PlanInput[];
  apply: { cli: string; tool: string };
  fingerprint: string;
  notes: string[];
};

/** What a run of the answers came to: what changed, and each thing asked for that did not, with why. */
export type PlanOutcome = { changed: PlanEffect[]; not_done: { what: string; why: string }[] };

/** A command as it stands now: what its plan says, and what carries out checked answers. */
export type PlannedRun = {
  command: PlannedCommand;
  purpose: string;
  /** What it changes with no question. */
  effects: PlanEffect[];
  found: { label: string; value: string }[];
  questionnaire: Questionnaire;
  /** The flag that carries each question's answer, by question id. */
  flags: Readonly<Record<string, string>>;
  /** The command line the answers' flags are added to. */
  cli: string;
  notes: string[];
  /** What the questions and effects are about, such as the files a fix deletes, in any order and with no time in it. */
  state: readonly string[];
  run(answers: Answers): Promise<PlanOutcome>;
};

/** Each planned command, read as it stands now each time: the command line hands them to the tool server. */
export type CommandPlans = Readonly<Record<PlannedCommand, () => PlannedRun>>;

export type PlanAnswer = ({ state: "applied" } & PlanOutcome) | { state: "refused"; reason: string } | { state: "stale"; plan: CommandPlan };

function valuesOf(question: Question, options: readonly QuestionOption[]): Answer | null {
  if (options.length === 0) return null;
  return question.kind === "pick_several" ? options.map((option) => option.value) : options[0]!.value;
}

function inputOf(question: Question, flag: string): PlanInput {
  const recommended = question.kind === "consent" ? [] : question.options.filter((option) => option.recommended);
  const suggested = valuesOf(question, recommended);
  const current = valuesOf(question, question.options.filter((option) => option.stored));
  return {
    id: question.id,
    flag,
    topic: question.topic,
    lead_in: question.leadIn,
    question: question.question,
    kind: question.options.length === 0 ? "text" : question.kind,
    options: question.options.map(({ value, label, detail }) => ({ value, label, detail })),
    other: question.other,
    current,
    suggestion: suggested === null ? null : { value: suggested, reason: recommended.flatMap((option) => option.reason ?? []).join("; ") },
    default: question.humanOnly || question.kind === "consent" ? null : (current ?? suggested),
    required: false,
    ask_human: question.humanOnly,
    human_step: false,
  };
}

/** A hash of the state the plan is about; the order things were found in is no part of it. */
function fingerprintOf(run: PlannedRun): string {
  const state = {
    command: run.command,
    questions: run.questionnaire.questions.map((question) => [question.id, question.options.map((option) => `${option.value}${option.stored ? " (stored)" : ""}`).sort()]),
    effects: run.effects.map(({ change, where }) => JSON.stringify([change, where])).sort(),
    state: [...run.state].sort(),
  };
  return `sha256:${createHash("sha256").update(JSON.stringify(state)).digest("hex")}`;
}

export function commandPlan(run: PlannedRun): CommandPlan {
  return {
    format: PLAN_FORMAT,
    command: run.command,
    purpose: run.purpose,
    effects: run.effects,
    found: run.found,
    inputs: run.questionnaire.questions.map((question) => inputOf(question, run.flags[question.id]!)),
    apply: { cli: run.cli, tool: APPLY_TOOL },
    fingerprint: fingerprintOf(run),
    notes: run.notes,
  };
}

/** Which of several answers is at fault, by its place, as what was given is never repeated. */
function placeAtFault(question: Question, given: unknown): string {
  if (!Array.isArray(given) || given.length < 2) return "";
  const at = given.findIndex((item) => {
    try {
      checkAnswer(question, item);
      return false;
    } catch {
      return true;
    }
  });
  return at < 0 ? "" : `Answer ${at + 1} of ${given.length} is at fault. `;
}

function checkedAnswers({ questionnaire }: PlannedRun, given: Record<string, unknown>): Answers {
  const checked: Answers = {};
  for (const [id, answer] of Object.entries(given)) {
    const question = questionnaire.questions.find((candidate) => candidate.id === id);
    if (question === undefined) {
      const ids = questionnaire.questions.map((candidate) => candidate.id);
      throw new AnswerError(ids.length === 0 ? "the plan asks nothing, so it takes no answer." : `an answer is under an id that is not one of the plan's questions; they are ${ids.join(", ")}.`);
    }
    try {
      checked[id] = checkAnswer(question, answer);
    } catch (error) {
      if (!(error instanceof AnswerError)) throw error;
      const values = question.options.map((option) => option.value).join(", ");
      throw new AnswerError(`${placeAtFault(question, answer)}${error.message}${values === "" ? "" : ` By value: ${values}.`}`);
    }
  }
  return checked;
}

export type PlanApply = {
  answers: Record<string, unknown>;
  /** The plan the answers are to; left out, they apply to the state as it is now. */
  fingerprint?: string;
  /** True when no one can answer in this run, so nothing that needs the user's yes is applied. */
  unattended?: boolean;
  /** Reads the answers as a question UI or a numbered text gave them into answers by question id. */
  read?: (questionnaire: Questionnaire, given: Record<string, unknown>) => Record<string, unknown>;
};

/** Applies the answers to a plan together: all are checked before anything changes, and one at fault changes nothing. */
export async function applyPlan(run: PlannedRun, { answers: given, fingerprint, unattended = false, read = (_, answers) => answers }: PlanApply): Promise<PlanAnswer> {
  if (fingerprint !== undefined) {
    const plan = commandPlan(run);
    if (plan.fingerprint !== fingerprint) return { state: "stale", plan };
  }
  let answers: Answers;
  try {
    answers = checkedAnswers(run, read(run.questionnaire, given));
  } catch (error) {
    if (error instanceof AnswerError) return { state: "refused", reason: `${error.message} Nothing was changed.` };
    throw error;
  }
  const needsUser = run.questionnaire.questions.find((question) => question.humanOnly && answers[question.id] !== undefined && answers[question.id]!.length > 0);
  if (unattended && needsUser !== undefined) {
    return { state: "refused", reason: `${needsUser.topic}: only the user answers "${needsUser.question}", and no one can answer in this run. Nothing was changed.` };
  }
  return { state: "applied", ...(await run.run(answers)) };
}
