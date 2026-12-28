// A questionnaire as plain text with numbered options, for a session with no question UI, and the
// numbers of that text read back as the options they stand for.
import { AnswerError, foundSentence, type Question, type Questionnaire, type QuestionOption, refusedAnswer } from "./questionnaire.ts";
import { namesOption, offeredOption } from "./answer-options.ts";
import { DETAIL, marksOf, mayJoinMarked, withoutMarks } from "./option-text.ts";

/** A questionnaire to show as text: what to do with it, the text, and each question's id by its sentence. */
export type TextLayout = { how: string; text: string; ids: Record<string, string> };

function optionLine(option: QuestionOption, at: number): string {
  const marks = marksOf(option);
  return `  ${at + 1}. ${option.label}${marks === "" ? "" : ` ${marks}`}${option.detail === "" ? "" : `${DETAIL}${option.detail}`}`;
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
    ...question.options.map(optionLine),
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

/**
 * The labels a text joins with commas, though a label may hold a comma too; null when `known` does not know
 * them all, or knows them in more than one way. It asks `known` about each run of the text's pieces once at most.
 */
export function joinedLabels(text: string, known: (label: string) => boolean): string[] | null {
  const pieces = text.split(",");
  /** The labels from each piece to the end: null when there are none, "several" when there is more than one way. */
  const rest: (string[] | null | "several")[] = [];
  rest[pieces.length] = [];
  for (let from = pieces.length - 1; from >= 0; from--) {
    rest[from] = null;
    for (let to = pieces.length; to > from && rest[from] !== "several"; to--) {
      const after = rest[to]!;
      const label = pieces.slice(from, to).join(",");
      if (after === null || !known(label)) continue;
      rest[from] = after === "several" || rest[from] !== null ? "several" : [label, ...after];
    }
  }
  const labels = rest[0]!;
  return labels === "several" ? null : labels;
}

/** The most commas an answer is read apart at: the work grows with their square, and a card's answer has a few. */
export const MAX_COMMAS = 100;

const commasIn = (text: string): number => text.split(",").length - 1;

function requireFewCommas(question: Question, text: string): void {
  if (commasIn(text) > MAX_COMMAS) throw refusedAnswer(question, `what was given has more than ${MAX_COMMAS} commas in one text, too many to tell picked options from typed text, so it does not answer`);
}

/** Whether a text is a number that picks one of `count` options, right or wrong: where the question takes typed text, a number past them is that text. */
function isPick(question: Question, text: string, count: number): boolean {
  return NUMBER.test(text.trim()) && !namesOption(question, text) && (question.other === null || (Number(text) >= 1 && Number(text) <= count));
}

/** Whether a text ends amid a bracket or a quote, so that a comma after it is the typed text's own. */
function endsInside(text: string): boolean {
  const count = (sign: RegExp) => text.match(sign)?.length ?? 0;
  return count(/[([{]/g) > count(/[)\]}]/g) || count(/'/g) % 2 === 1 || count(/"/g) % 2 === 1;
}

/** Whether the piece `at` stands where a person joins picks: first, or after a comma and a space outside brackets and quotes. */
function isJoined(pieces: readonly string[], at: number): boolean {
  return at === 0 || (/^\s/.test(pieces[at]!) && !endsInside(pieces.slice(0, at).join(",")));
}

/** Whether a text holds a number that picks an option, between its commas; `f(a, 1, b)` and `cut -f1,2,3 x` hold none where the question takes typed text. */
function holdsPick(question: Question, text: string, count: number): boolean {
  const pieces = text.split(",");
  return !namesOption(question, text) && pieces.some((part, at) => isPick(question, part, count) && (question.other === null || isJoined(pieces, at)));
}

/** The refusal of a text whose picks and typed text cannot be told apart. */
export function unreadableAnswer(question: Question): AnswerError {
  return refusedAnswer(question, "the picked options and the typed text in what was given cannot be told apart, so it does not answer");
}

type OfferedPiece = { from: number; to: number; option: unknown };

/** Every run of `pieces` that names an offered option, as a label may hold a comma too. */
function offeredIn(pieces: readonly string[], named: Naming): OfferedPiece[] {
  return pieces.flatMap((_, from) =>
    pieces.slice(from).flatMap((_piece, length): OfferedPiece[] => {
      const to = from + length + 1;
      const option = named(pieces.slice(from, to).join(","));
      return option === undefined ? [] : [{ from, to, option }];
    }),
  );
}

/** What a text names on a question UI: an option, or the UI's own "none of these"; undefined for a typed text. */
export type Naming = (text: string) => unknown;

/**
 * The picks and the typed text of an answer given as one text joined with commas, in its order: each
 * option it names, and the rest as one typed text whose own commas stay. Throws AnswerError where another
 * reading is as likely, as a wrong guess would store a broken value.
 */
function joinedAnswer(question: Question, text: string, named: Naming): string[] {
  const known = (part: string) => named(part) !== undefined;
  if (question.kind !== "pick_several" || question.options.length === 0) return [text];
  if (known(text)) {
    // One option's label may be the labels of others, joined.
    if (commasIn(text) <= MAX_COMMAS && joinedLabels(text, known) === null) throw unreadableAnswer(question);
    return [text];
  }
  requireFewCommas(question, text);
  if (question.other === null) return joinedLabels(text, known) ?? [text];
  const pieces = text.split(",");
  const offered = offeredIn(pieces, named);
  if (offered.length === 0) {
    if (mayJoinMarked(text)) throw unreadableAnswer(question);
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
  // A mark apart from its label says nothing of its own.
  const endsBlank = withoutMarks(typed[0]!) === "" || withoutMarks(typed.at(-1)!) === "";
  // A comma with no space after it may be the typed text's own, as in "eslint src,test" where "test" is offered.
  const mayGoOn = [from, to].some((at) => at > 0 && at < pieces.length && !/^\s/.test(pieces[at]!));
  if (isSplit || isPickedTwice || endsBlank || mayGoOn || mayJoinMarked(typed.join(","))) throw unreadableAnswer(question);
  return inOrder([{ from, to }]);
}

/**
 * One item of a list: one answer, or picks joined with commas. The list keeps answers apart, so an item that
 * joins a pick with a typed text is refused, and an offered label inside a typed text's own commas is not a pick.
 */
function listItem(question: Question, text: string, named: Naming): string[] {
  const known = (part: string) => named(part) !== undefined;
  if (question.kind !== "pick_several" || question.options.length === 0 || known(text)) return [text];
  requireFewCommas(question, text);
  const pieces = text.split(",");
  const isPicked = (part: string) => known(part) || isPick(question, part, question.options.length);
  const picks = joinedLabels(text, isPicked);
  if (picks !== null) return picks;
  const holdsLabelAtEnd = offeredIn(pieces, named).some(({ from, to }) => from === 0 || to === pieces.length);
  if (holdsLabelAtEnd || mayJoinMarked(text)) throw unreadableAnswer(question);
  return [text];
}

/**
 * The texts given for a question, each one pick or one typed text: one text, which in a pick-several question
 * may join them with commas, or a list. Throws AnswerError for what is neither, and where picks and typed text
 * cannot be told apart.
 */
export function givenTexts(question: Question, given: unknown, named: Naming = (text) => offeredOption(question, text)): string[] {
  if (typeof given === "string") return joinedAnswer(question, given, named);
  if (!Array.isArray(given)) throw refusedAnswer(question);
  return given.flatMap((text) => {
    if (typeof text !== "string") throw refusedAnswer(question);
    return listItem(question, text, named);
  });
}

const asText = (item: unknown): unknown => (typeof item === "number" ? String(item) : item);

/**
 * An answer to a question shown as numbered text, with each option's number replaced by the option's
 * value. A number is left as it is when an option's own value or label is that text, or when no option
 * has it. Throws AnswerError for a number among typed text.
 */
export function numbersAsValues(question: Question, given: unknown): unknown {
  const values = question.options.map((option) => option.value);
  const picks = (text: string) => isPick(question, text, values.length);
  const several = (item: unknown): unknown[] => {
    const text = asText(item);
    if (typeof text !== "string" || !holdsPick(question, text, values.length)) return [text];
    requireFewCommas(question, text);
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
