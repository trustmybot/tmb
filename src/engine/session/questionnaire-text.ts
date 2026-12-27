// A questionnaire as plain text with numbered options, for a session with no question UI, and the
// numbers of that text read back as the options they stand for.
import { AnswerError, foundSentence, namesOption, optionOf, type Question, type Questionnaire, type QuestionOption, refusedAnswer } from "./questionnaire.ts";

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

/** The refusal of a text whose picks and typed text cannot be told apart. */
export function unreadableAnswer(question: Question): AnswerError {
  return refusedAnswer(question, "the picked options and the typed text in what was given cannot be told apart, so it does not answer");
}

type OfferedPiece = { from: number; to: number; option: unknown };

/** Every run of `pieces` that names an offered option, as a label may hold a comma too. */
function offeredIn(pieces: readonly string[], named: (text: string) => unknown): OfferedPiece[] {
  return pieces.flatMap((_, from) =>
    pieces.slice(from).flatMap((_piece, length): OfferedPiece[] => {
      const to = from + length + 1;
      const option = named(pieces.slice(from, to).join(","));
      return option === undefined ? [] : [{ from, to, option }];
    }),
  );
}

/**
 * The picks and the typed text of an answer given as one text joined with commas, in its order: each
 * option it names, and the rest as one typed text whose own commas stay. `named` gives the option a
 * text names, `isMarked` whether one has a question UI's mark. Throws AnswerError where another
 * reading is as likely, as a wrong guess would store a broken value.
 */
export function joinedAnswer(question: Question, text: string, named: (text: string) => unknown = (part) => optionOf(question, part), isMarked: (text: string) => boolean = () => false): string[] {
  const known = (part: string) => named(part) !== undefined;
  if (question.kind !== "pick_several" || question.options.length === 0 || known(text)) return [text];
  if (question.other === null) return joinedLabels(text, known) ?? [text];
  const pieces = text.split(",");
  const offered = offeredIn(pieces, named);
  if (offered.length === 0) {
    // The mark is of an option offered no more, whose label may hold the comma or end at it.
    if (pieces.length > 1 && pieces.some(isMarked)) throw unreadableAnswer(question);
    return [text];
  }
  if (offered.some(({ from }, at) => at > 0 && from < offered[at - 1]!.to)) throw unreadableAnswer(question);
  const left = pieces.flatMap((_, at) => (offered.some(({ from, to }) => from <= at && at < to) ? [] : [at]));
  const inOrder = (rest: { from: number; to: number }[]) => [...offered, ...rest].sort((a, b) => a.from - b.from).map(({ from, to }) => pieces.slice(from, to).join(",").trim());
  // Numbers of the numbered text stand beside labels, each a pick of its own.
  if (left.every((at) => isPick(question, pieces[at]!, question.options.length))) return inOrder(left.map((at) => ({ from: at, to: at + 1 })));
  const from = left[0]!;
  const to = left.at(-1)! + 1;
  const typed = pieces.slice(from, to);
  const isSplit = typed.length > left.length;
  const isPickedTwice = new Set(offered.map(({ option }) => option)).size < offered.length;
  const endsBlank = typed[0]!.trim() === "" || typed.at(-1)!.trim() === "";
  // A comma with no space after it may be the typed text's own, as in "eslint src,test" where "test" is offered.
  const mayGoOn = [from, to].some((at) => at > 0 && at < pieces.length && !/^\s/.test(pieces[at]!));
  if (isSplit || isPickedTwice || endsBlank || mayGoOn || (typed.length > 1 && typed.some(isMarked))) throw unreadableAnswer(question);
  return inOrder([{ from, to }]);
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
