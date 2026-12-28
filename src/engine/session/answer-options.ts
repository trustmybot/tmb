// Reads one text of an answer as the option it names or as typed text. It loses nothing of the text: what
// is neither one option alone nor a typed text as it stands is refused.
import { DETAIL, endsName, holdsMark, holdsMarkedNumber, markByMark, startsDetail, withoutMarks } from "./option-text.ts";
import { type Answer, AnswerError, type Question, type QuestionOption, refusedAnswer } from "./questionnaire.ts";

/** An option on offer. */
export type OfferedOption = {
  option: QuestionOption;
  /** Its label as a question UI that cuts long ones shows it, without its marks and with them. */
  cut?: string;
  label?: string;
};

const NUMBERED = /^(\d+)\.\s+(.*)$/s;

const inLowerCase = (text: string): string => text.toLowerCase();
const asWritten = (text: string): string => text;

/** `text`, and what is before the option's whole detail where it ends so. */
function headsOf(text: string, { detail }: QuestionOption, cased: (text: string) => string): string[] {
  const end = `${DETAIL}${detail}`;
  return detail !== "" && cased(text).endsWith(cased(end)) ? [text, text.slice(0, -end.length)] : [text];
}

/** The option's number in the numbered text; null for one only named there as an answer to type. */
function numberOf({ options }: Question, option: QuestionOption): number | null {
  const at = options.indexOf(option);
  return at < 0 ? null : at + 1;
}

/** How many of tmb's marks must come off `text` before it is one of the option's names, its own number and whole detail left out; Infinity where it never is. */
function marksOver(text: string, number: number | null, { option, cut, label }: OfferedOption, cased: (text: string) => string): number {
  const names = [option.value, option.label, cut, label].flatMap((name) => (name === undefined ? [] : cased(name)));
  const [, before, rest] = NUMBERED.exec(text) ?? [];
  const texts = before !== undefined && Number(before) === number ? [text, rest!] : [text];
  const counts = texts.flatMap((one) => headsOf(one, option, cased)).map((head) => markByMark(head).findIndex((bare) => names.includes(cased(bare))));
  return Math.min(...counts.map((count) => (count < 0 ? Infinity : count)));
}

/**
 * The option a text names, by its value or its label, with or without what tmb shows beside it: its marks, its
 * number and its whole detail. A text that matches exactly wins over one in another case, then the one with the
 * fewest marks taken off, as a label may end as a mark does. Throws AnswerError where it names two options alike.
 */
export function offeredOption(question: Question, text: string, offered: readonly OfferedOption[] = question.options.map((option) => ({ option }))): QuestionOption | undefined {
  const given = text.trim();
  // A value read once is read again as itself, whatever label another option has.
  const toType = question.toType ?? [];
  const byValue = [...question.options, ...toType].find(({ value }) => value === given);
  if (byValue !== undefined) return byValue;
  for (const cased of [asWritten, inLowerCase]) {
    const named = [...offered, ...toType.map((option) => ({ option }))];
    const among = cased === asWritten ? named : named.filter(({ option }) => !option.whole);
    const counts = among.map((one) => marksOver(given, numberOf(question, one.option), one, cased));
    const fewest = Math.min(...counts);
    if (fewest === Infinity) continue;
    if (counts.filter((count) => count === fewest).length > 1) throw refusedAnswer(question, "what was given names more than one option, so it does not answer");
    return among[counts.indexOf(fewest)]!.option;
  }
  return undefined;
}

/** Whether a text is an option's value or label, marked or not. */
export function namesOption(question: Question, text: string): boolean {
  return offeredOption(question, text) !== undefined;
}

const NUMBER = "[(#]*\\d+[.:)]*";
const JOINT = "(?:(?:\\s*(?:[,&+;]|and|or|to|plus))+\\s*|\\s+)";
/** A text of option numbers alone, with what joins them: `1`, `1.`, `1 and 2`, `1, 2`. */
const NUMBERS_ALONE = new RegExp(`^${NUMBER}(?:${JOINT}${NUMBER})*$`, "i");
/** A text that starts as a line of the numbered text does: `1. npm test`, `(1)`. */
const LISTED_NUMBER = /^\(?#?\d+(?:[.:)]+(?:\s|$)|\))/;
const NUMBER_AND_REST = /^[(#]*\d+(?:[.:)]+\s*|\s+)(.*)$/s;

/** Whether a text is only an attempt to pick by number, whatever numbers the options have. */
function isNumbersAlone({ options }: Question, text: string): boolean {
  return options.length > 0 && NUMBERS_ALONE.test(withoutMarks(text));
}

/** Whether a text starts with a number, marked or not, and then an option's name. */
function startsNumberedOption({ options, toType = [] }: Question, text: string): boolean {
  const names = [...options, ...toType].flatMap(({ value, label }) => [value, label]).map(inLowerCase);
  const rests = markByMark(text).flatMap((bare) => NUMBER_AND_REST.exec(bare)?.[1] ?? []);
  return rests.flatMap(markByMark).map(inLowerCase).some((rest) => names.some((name) => rest.startsWith(name) && endsName(rest.slice(name.length))));
}

/** Whether a text is an option's detail, or its name with what may be some of its detail. */
function isPartOfOption({ value, label, detail }: QuestionOption, text: string): boolean {
  if (detail === "") return false;
  const given = inLowerCase(text);
  return given === inLowerCase(detail) || [value, label].map(inLowerCase).some((name) => given.startsWith(name) && startsDetail(given.slice(name.length)));
}

/**
 * Whether a text that names no option is an attempt to name one: it starts as a line of the numbered text does,
 * or holds, at its start or after a comma, an option's name behind a number or a part of what tmb shows for one.
 */
function isAttemptAtOption(question: Question, text: string): boolean {
  if (LISTED_NUMBER.test(withoutMarks(text))) return true;
  const pieces = text.split(",");
  return (
    [text, ...pieces].map(withoutMarks).some((part) => question.options.some((option) => isPartOfOption(option, part))) ||
    // A name may hold commas, so it is looked for in all that follows the number.
    pieces.some((piece, at) => /\d/.test(piece) && startsNumberedOption(question, pieces.slice(at).join(",")))
  );
}

/**
 * The value of a text no option has: as typed. For one answer, a mark says that it was an option of a question
 * this session did not show, so it is that label; among several it may be typed. Throws AnswerError where the
 * label cannot be told from what stands beside it, and for a part of what tmb shows for an option.
 */
export function unofferedValue(question: Question, text: string): string {
  const typed = text.trim();
  const bare = withoutMarks(typed);
  if (bare === "" || holdsMarkedNumber(typed) || isAttemptAtOption(question, typed)) throw refusedAnswer(question);
  if (question.kind === "pick_several" || !holdsMark(typed)) return typed;
  if (holdsMark(bare) || bare.includes(DETAIL)) throw refusedAnswer(question);
  return bare;
}

function oneValue(question: Question, given: unknown): { value: string; clears: boolean } {
  if (typeof given !== "string" || given.trim() === "") throw refusedAnswer(question);
  const option = offeredOption(question, given);
  if (option !== undefined) return { value: option.value, clears: option.clears === true };
  if (question.other === null || isNumbersAlone(question, given)) throw refusedAnswer(question);
  return { value: unofferedValue(question, given), clears: false };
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
