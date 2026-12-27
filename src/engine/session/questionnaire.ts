// A questionnaire: the questions a command needs the Human to answer, worded once, here in the
// engine, in a shape no host owns. A host's adapter lays it out for the host's question UI; the
// terminal walks it one question at a time. Both ask the same thing.
import { NOT_REPEATED } from "../workspace/index.ts";

/** How a question is answered: one option, any number of them, or a yes or no the Human alone gives. */
export type QuestionKind = "pick_one" | "pick_several" | "consent";

export type QuestionOption = {
  /** What the answer holds when this option is picked. */
  value: string;
  /** The option in a few words. */
  label: string;
  /** What the Human reads beside the label; on a card the planner shows, one short clause. */
  detail: string;
  /** The option tmb recommends, with `reason`. A consent question has none. */
  recommended?: true;
  /** Why tmb recommends it, as the rest of a sentence. */
  reason?: string;
  /** The value stored now, on a second run. */
  stored?: true;
  /** The label is read back as the answer without the option it came from, so a question UI shows it whole, never cut, and only the same text, case included, names it: another case may be an option no longer here. */
  whole?: true;
  /** In a pick-several question: the option that means none of the others, picked alone. */
  clears?: true;
};

export type Question = {
  /** The question's name in the answers. */
  id: string;
  /** What the question is about, in tmb's own name for it, a few characters long. */
  topic: string;
  /** What tmb does here, in one or two sentences, said before the question; empty on a card the planner shows, whose question is one line. */
  leadIn: string;
  /** One decision, in plain English. */
  question: string;
  kind: QuestionKind;
  /** The stored value first on a second run, then the recommended one, then the rest. */
  options: QuestionOption[];
  /** The actual values the answer is about, such as the commands or the branch names tmb found, one line each. */
  found: string[];
  /** What a typed answer that is no option is, such as "another branch name"; null when only the options answer. */
  other: string | null;
  /** A step only the Human may take: with no one to answer it stays as it is, where another question takes its default. */
  humanOnly: boolean;
  /** Where it is asked: everywhere, or only on a terminal, as a session applies tmb's recommendation for it and shows it. */
  asked: "everywhere" | "terminal";
};

/** An answer: an option's value or typed text, or a list of them for a pick-several question. */
export type Answer = string | string[];
export type Answers = Record<string, Answer>;

export type Questionnaire = {
  /** What the questions are for, such as a command or one drafted report: a number answers only the questions shown under the same name. */
  name: string;
  questions: Question[];
};

/** An answer the question does not take, said so the Human can answer again. */
export class AnswerError extends Error {
  override name = "AnswerError";
}

/** The answers to consent questions. */
export const YES = "yes";
export const NO = "no";

/**
 * A host's own way to ask: it lays a questionnaire out for the host's question UI, and reads what
 * the UI gave back into answers by question id. The engine knows none of the UI's limits.
 */
export type QuestionUi = {
  /** The whole questionnaire as the document the host's question UI takes. */
  layOut(questionnaire: Questionnaire): unknown;
  /** The UI's answers as answers by question id. Throws AnswerError for one it cannot place. */
  readAnswers(questionnaire: Questionnaire, given: Record<string, unknown>): Answers;
};

/** One field of a form: a text to type, or one pick where `oneOf` holds the options. */
export type FormField = { type: "string"; title: string; description: string; oneOf?: { const: string; title: string }[] };
/** A form the tool server has the host show, as MCP elicitation takes it in form mode. */
export type QuestionForm = { message: string; requestedSchema: { type: "object"; properties: Record<string, FormField>; required: string[] } };
/** What the user filled in on one form, by its fields' names. */
export type FormValues = Record<string, unknown>;
/** The next form to show, or, when none is left, the answers by question id and the questions no form could ask. */
export type FormStep = { form: QuestionForm } | { answers: Answers; notAsked: Question[] };

/**
 * A host's own way to ask when the tool server asks in forms, instead of the planner through a tool of
 * the host. The engine knows none of a form's limits.
 */
export type FormUi = {
  /**
   * What follows the forms filled in so far, `given`, in order; none yet gives the first form. `before` is
   * what the user must read whole ahead of the questions: where the first form cannot show all of it,
   * no form asks, and every question comes back in `notAsked`. Throws AnswerError for a form it cannot read.
   */
  next(questionnaire: Questionnaire, given: readonly FormValues[], before: string): FormStep;
};

/** The actual values a question is about, as one sentence; empty when it found none. */
export function foundSentence(question: Question): string {
  return question.found.length === 0 ? "" : `tmb found: ${question.found.join("; ")}.`;
}

/** The option a text names, by its value or its label: the one it matches exactly, else one it matches in another case. */
function optionOf({ options }: Question, text: string): QuestionOption | undefined {
  const given = text.trim();
  const wanted = given.toLowerCase();
  const inAnyCase = options.filter((option) => !option.whole);
  return (
    options.find((option) => option.value === given) ??
    options.find((option) => option.label === given) ??
    inAnyCase.find((option) => option.value.toLowerCase() === wanted) ??
    inAnyCase.find((option) => option.label.toLowerCase() === wanted)
  );
}

/** Whether a text is an option's value or label. */
export function namesOption(question: Question, text: string): boolean {
  return optionOf(question, text) !== undefined;
}

/** The answers a question takes, as one sentence. */
export function answersTaken({ options, other }: Question): string {
  return `Its answers are: ${[options.map(({ label }) => label).join(", "), other ?? ""].filter((part) => part !== "").join(", or ")}.`;
}

/**
 * The refusal of an answer: `problem` with the question, then the answers it takes. It repeats nothing
 * given, on any card, as a key can be pasted into each (trustmybot/tmb#838).
 */
export function refusedAnswer(question: Question, problem = "what was given is not an answer to"): AnswerError {
  return new AnswerError(`${question.topic}: ${problem} "${question.question}" ${answersTaken(question)} ${NOT_REPEATED.charAt(0).toUpperCase()}${NOT_REPEATED.slice(1)}.`);
}

function oneValue(question: Question, given: unknown): { value: string; clears: boolean } {
  if (typeof given !== "string" || given.trim() === "") throw refusedAnswer(question);
  const option = optionOf(question, given);
  if (option !== undefined) return { value: option.value, clears: option.clears === true };
  if (question.other === null) throw refusedAnswer(question);
  return { value: given.trim(), clears: false };
}

/**
 * Checks one answer against its question and returns it as the question stores it: an option
 * named by its value or its label becomes its value, and typed text is kept where the question
 * takes it. Throws AnswerError naming the answers the question takes.
 */
export function checkAnswer(question: Question, given: unknown): Answer {
  if (question.kind !== "pick_several") {
    const one = Array.isArray(given) && given.length === 1 ? given[0] : given;
    return oneValue(question, one).value;
  }
  const list = Array.isArray(given) ? given : [given];
  const picked = list.map((item) => oneValue(question, item));
  if (picked.some((item) => item.clears)) {
    if (picked.length > 1) throw new AnswerError(`${question.topic}: "${question.options.find((option) => option.clears)!.label}" is picked alone, not with another answer.`);
    return [];
  }
  if (picked.length === 0 && !question.options.some((option) => option.clears)) throw refusedAnswer(question);
  return [...new Set(picked.map((item) => item.value))];
}
