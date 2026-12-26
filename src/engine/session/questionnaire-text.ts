// A questionnaire as plain text with numbered options, for a session with no question UI, and the
// numbers of that text read back as the options they stand for.
import { AnswerError, foundSentence, namesOption, type Question, type Questionnaire, type QuestionOption, refusedAnswer } from "./questionnaire.ts";

/** A questionnaire to show as text: what to do with it, the text, and each question's id by its sentence. */
export type TextLayout = { how: string; text: string; ids: Record<string, string> };

function marksOf({ stored, recommended }: QuestionOption): string {
  const marks = [...(stored ? ["stored now"] : []), ...(recommended ? ["recommended"] : [])];
  return marks.length === 0 ? "" : ` (${marks.join(", ")})`;
}

function howToAnswer({ kind, options, other }: Question): string {
  if (options.length === 0) return `Type ${other ?? "your answer"}.`;
  const typed = other === null ? "" : ` Or type ${other}.`;
  if (kind !== "pick_several") return `Answer with one number.${typed}`;
  const alone = options.findIndex((option) => option.clears);
  return `Answer with one or more numbers, separated by commas.${alone < 0 ? "" : ` Pick ${alone + 1} alone.`}${typed}`;
}

function questionText(question: Question): string {
  return [
    question.topic,
    question.leadIn,
    foundSentence(question),
    question.question,
    ...question.options.map((option, at) => `  ${at + 1}. ${option.label}${marksOf(option)}${option.detail === "" ? "" : `: ${option.detail}`}`),
    howToAnswer(question),
  ]
    .filter((line) => line !== "")
    .join("\n");
}

export function questionnaireText({ questions }: Questionnaire): string {
  return questions.map(questionText).join("\n\n");
}

export function askAsText(questionnaire: Questionnaire): TextLayout {
  return {
    how: "Show the user the text as it is.",
    text: questionnaireText(questionnaire),
    ids: Object.fromEntries(questionnaire.questions.map(({ question, id }) => [question, id])),
  };
}

const NUMBER = /^\d+$/;

/** The labels a text joins with commas, though a label may hold a comma too; null when `known` does not know them all. */
export function joinedLabels(text: string, known: (label: string) => boolean): string[] | null {
  if (known(text)) return [text];
  for (let comma = text.lastIndexOf(","); comma > 0; comma = text.lastIndexOf(",", comma - 1)) {
    if (!known(text.slice(0, comma))) continue;
    const rest = joinedLabels(text.slice(comma + 1), known);
    if (rest !== null) return [text.slice(0, comma), ...rest];
  }
  return null;
}

/** Whether a text is a number that picks one of `count` options, right or wrong: where the question takes typed text, a number past them is that text. */
function isPick(question: Question, text: string, count: number): boolean {
  return NUMBER.test(text.trim()) && !namesOption(question, text) && (question.other === null || (Number(text) >= 1 && Number(text) <= count));
}

function holdsPick(question: Question, text: string, count: number): boolean {
  return !namesOption(question, text) && text.split(",").some((part) => isPick(question, part, count));
}

const asText = (item: unknown): unknown => (typeof item === "number" ? String(item) : item);

/**
 * An answer to a question shown as numbered text, with each option's number replaced by the option's
 * value; `values` are the options' values in the order they were shown. A number is left as it is when
 * an option's own value or label is that text, or when no option has it. Throws AnswerError for a
 * number among typed text.
 */
export function numbersAsValues(question: Question, given: unknown, values: readonly string[] = question.options.map((option) => option.value)): unknown {
  const picks = (text: string) => isPick(question, text, values.length);
  const several = (item: unknown): unknown[] => {
    const text = asText(item);
    if (typeof text !== "string" || !holdsPick(question, text, values.length)) return [text];
    const parts = joinedLabels(text, (part) => picks(part) || namesOption(question, part));
    if (parts !== null) return parts.map((part) => (picks(part) ? values[Number(part) - 1] : undefined) ?? part.trim());
    if (question.other !== null) throw refusedAnswer(question);
    return [text];
  };
  if (Array.isArray(given)) return given.flatMap(several);
  const read = several(given);
  return read.length === 1 ? read[0] : read;
}

/** The refusal of a number that stands for no option the session showed under it. */
export function refusedNumber(question: Question): AnswerError {
  const { message } = refusedAnswer(question, "a number counts only when the question was last shown as numbered text, and only one that text has, so what was given is not an answer to");
  return new AnswerError(`${message} Answer with an option's label, as the user names it, or ask the user again with as_text.`);
}

/** An answer to a question not last shown as numbered text, as it was given. Throws AnswerError for one that holds a number that may be meant as a pick. */
export function withoutNumbers(question: Question, given: unknown): unknown {
  for (const item of Array.isArray(given) ? given : [given]) {
    const text = asText(item);
    if (typeof text === "string" && holdsPick(question, text, question.options.length)) throw refusedNumber(question);
  }
  return given;
}
