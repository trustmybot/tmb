// A questionnaire as plain text with numbered options, for a session with no question UI, and the
// numbers of that text read back as the options they stand for.
import { foundSentence, namesOption, type Question, type Questionnaire, type QuestionOption } from "./questionnaire.ts";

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
const NUMBERS = /^\d+(\s*,\s*\d+)+$/;

/**
 * An answer with each option's number replaced by the option's value; `values` are the options' values
 * in the order they were shown. A number is left as it is when an option's own value or label is that
 * text, or when no option has it.
 */
export function numbersAsValues(question: Question, given: unknown, values: readonly string[] = question.options.map((option) => option.value)): unknown {
  const one = (item: unknown): unknown => {
    const text = typeof item === "number" ? String(item) : item;
    if (typeof text !== "string" || !NUMBER.test(text.trim()) || namesOption(question, text)) return text;
    return values[Number(text) - 1] ?? text;
  };
  const several = (item: unknown): unknown[] =>
    question.kind === "pick_several" && typeof item === "string" && NUMBERS.test(item.trim()) && !namesOption(question, item) ? item.split(",").map((part) => one(part.trim())) : [one(item)];
  if (Array.isArray(given)) return given.flatMap(several);
  const read = several(given);
  return read.length === 1 ? read[0] : read;
}
