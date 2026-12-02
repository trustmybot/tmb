// A questionnaire: the questions a command needs the Human to answer, worded once, here in the
// engine, in a shape no host owns. A host's adapter lays it out for the host's question UI; the
// terminal walks it one question at a time. Both ask the same thing.

/** How a question is answered: one option, any number of them, or a yes or no the Human alone gives. */
export type QuestionKind = "pick_one" | "pick_several" | "consent";

export type QuestionOption = {
  /** What the answer holds when this option is picked. */
  value: string;
  /** The option in a few words. */
  label: string;
  /** What the Human reads beside the label: its benefit and its cost, as `benefit` and `cost` join them where a card gives both. */
  detail: string;
  /** On a card the planner shows (trustmybot/tmb#441): the option's benefit, one short line. */
  benefit?: string;
  /** On a card the planner shows: the option's risk or cost, one short line. */
  cost?: string;
  /** The option tmb recommends, with `reason`. A consent question has none. */
  recommended?: true;
  /** Why tmb recommends it, as the rest of a sentence. */
  reason?: string;
  /** The value stored now, on a second run. */
  stored?: true;
  /** In a pick-several question: the option that means none of the others, picked alone. */
  clears?: true;
};

export type Question = {
  /** The question's name in the answers. */
  id: string;
  /** What the question is about, in tmb's own name for it, a few characters long. */
  topic: string;
  /** What tmb does here, in one or two sentences, said before the question. */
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
  /** The command the questions are for. */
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

/** How an option is marked beside its label: recommended, stored now, both or neither. */
export function optionMark(option: QuestionOption): string | null {
  if (option.stored && option.recommended) return "stored now, recommended";
  if (option.stored) return "stored now";
  return option.recommended ? "recommended" : null;
}

/** The actual values a question is about, as one sentence; empty when it found none. */
export function foundSentence(question: Question): string {
  return question.found.length === 0 ? "" : `tmb found: ${question.found.join("; ")}.`;
}

/**
 * The answer Enter gives: the first option when it is the stored or the recommended one; for a
 * pick-several question the stored options, else the recommended ones, or none of them. Null when the
 * question has no default, as a consent question never has.
 */
export function defaultAnswer(question: Question): Answer | null {
  const marked = question.options.filter((option) => option.stored || option.recommended);
  if (question.kind === "consent") return null;
  if (question.kind === "pick_one") return question.options[0] !== undefined && marked.includes(question.options[0]) ? question.options[0].value : null;
  // What is stored comes before what is recommended: Enter on a second run changes nothing.
  const stored = marked.filter((option) => option.stored);
  const taken = stored.length > 0 ? stored : marked;
  if (taken.some((option) => option.clears)) return [];
  if (taken.length > 0) return taken.map((option) => option.value);
  return question.options.some((option) => option.clears) ? [] : null;
}

/** What a question takes when no one answers it: its default, or null to leave what is stored, as a step only the Human may take does. */
export function unansweredAnswer(question: Question): Answer | null {
  return question.humanOnly ? null : defaultAnswer(question);
}

function optionOf(question: Question, text: string): QuestionOption | undefined {
  const wanted = text.trim().toLowerCase();
  return question.options.find((option) => option.value.toLowerCase() === wanted) ?? question.options.find((option) => option.label.toLowerCase() === wanted);
}

function notAChoice(question: Question, given: unknown): AnswerError {
  const choices = question.options.map((option) => option.label).join(", ");
  const typed = question.other === null ? "" : `${choices === "" ? "" : ", or "}${question.other}`;
  return new AnswerError(`${question.topic}: ${JSON.stringify(given)} is not an answer to "${question.question}" Its answers are: ${choices}${typed}.`);
}

function oneValue(question: Question, given: unknown): { value: string; clears: boolean } {
  if (typeof given !== "string" || given.trim() === "") throw notAChoice(question, given);
  const option = optionOf(question, given);
  if (option !== undefined) return { value: option.value, clears: option.clears === true };
  if (question.other === null) throw notAChoice(question, given);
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
  if (picked.length === 0 && !question.options.some((option) => option.clears)) throw notAChoice(question, given);
  return [...new Set(picked.map((item) => item.value))];
}
