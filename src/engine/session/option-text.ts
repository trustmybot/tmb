// How an option of a question is written for the user, with tmb's marks on its label, and that text read
// back as the option. The marks are worded here alone, so each form they are shown in is one that is read.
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

const STORED = "stored now";
const RECOMMENDED = "recommended";

type Marked = Pick<QuestionOption, "stored" | "recommended">;

const inBrackets = (words: readonly string[]): string => (words.length === 0 ? "" : `(${words.join(", ")})`);

/** An option's marks as the numbered text writes them; empty when it has none. */
export function marksOf({ stored, recommended }: Marked): string {
  return inBrackets([...(stored ? [STORED] : []), ...(recommended ? [RECOMMENDED] : [])]);
}

/** An option's marks as a host's card writes them: the recommended one alone is `(Recommended)`, as the hosts' own tools have it. */
export function cardMarksOf(option: Marked): string {
  return option.recommended && !option.stored ? "(Recommended)" : marksOf(option);
}

/** What stands between an option's label and its detail where one text holds both. */
export const DETAIL = ": ";

const WORD = `(?:${STORED}|${RECOMMENDED})`;
const MARK = `\\(${WORD}(?:, ${WORD})*\\)`;
const MARK_BEFORE = new RegExp(`^${MARK}`, "i");
const MARK_AFTER = new RegExp(`${MARK}$`, "i");
/** A mark beside a comma, an end of the text or a detail, where a label's would be. */
const MARK_IN_PLACE = new RegExp(`(?:^|,)\\s*${MARK}|${MARK}(?:\\s*(?:,|$)|${DETAIL})`, "i");
const NUMBER_BEFORE = /^\d+\.\s+/;

/** A text without the marks before and after it. */
export function withoutMarks(text: string): string {
  let bare = text.trim();
  for (let marked = ""; marked !== bare; ) {
    marked = bare;
    bare = marked.replace(MARK_BEFORE, "").replace(MARK_AFTER, "").trim();
  }
  return bare;
}

/** Whether a text may join a marked label, of an option offered no more, with another answer. */
export function mayJoinMarked(text: string): boolean {
  return MARK_IN_PLACE.test(text) && withoutMarks(text).includes(",");
}

/** An option on offer, and its label as a question UI that cuts long ones shows it. */
export type OfferedOption = { option: QuestionOption; cut?: string };

const inLowerCase = (text: string): string => text.toLowerCase();
const asWritten = (text: string): string => text;

/** The texts that may be the option's label in `text`: itself, and what is before the option's detail. */
function headsOf(text: string, { detail }: QuestionOption, cased: (text: string) => string): string[] {
  const end = `${DETAIL}${detail}`;
  return detail !== "" && cased(text).endsWith(cased(end)) ? [text, withoutMarks(text.slice(0, -end.length))] : [text];
}

/**
 * The option a text names, by its value or its label, as any host or the numbered text writes it: with or
 * without its marks, its number and its detail. The one it matches exactly as given wins, else exactly
 * without what tmb added, else one in another case.
 */
export function offeredOption(offered: readonly OfferedOption[], text: string): QuestionOption | undefined {
  const given = text.trim();
  const texts = [...new Set([given, withoutMarks(given), withoutMarks(given.replace(NUMBER_BEFORE, ""))])].filter((one) => one !== "");
  const byLabel = (among: readonly OfferedOption[], one: string, cased: (text: string) => string) =>
    among.find(({ option, cut }) => headsOf(one, option, cased).some((head) => [option.label, cut, option.value].some((name) => name !== undefined && cased(name) === cased(head))));
  const inAnyCase = offered.filter(({ option }) => !option.whole);
  const found =
    // A value read once is read again as itself, whatever label another option has.
    firstOf(texts, (one) => offered.find(({ option }) => option.value === one) ?? byLabel(offered, one, asWritten)) ??
    firstOf(texts, (one) => inAnyCase.find(({ option }) => inLowerCase(option.label) === inLowerCase(one)) ?? byLabel(inAnyCase, one, inLowerCase));
  return found?.option;
}

function firstOf<Found>(texts: readonly string[], find: (text: string) => Found | undefined): Found | undefined {
  for (const text of texts) {
    const found = find(text);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The option a text names of those the question has now. */
export function optionOf({ options }: { options: readonly QuestionOption[] }, text: string): QuestionOption | undefined {
  return offeredOption(options.map((option) => ({ option })), text);
}

/**
 * The value of a text no option has now: as typed. For one answer that has a mark it is the label alone, of an
 * option offered when the question was asked, as no value typed there ends so. Among several it may be typed.
 */
export function unofferedValue({ kind }: { kind: QuestionKind }, text: string): string {
  const typed = text.trim();
  if (kind === "pick_several") return typed;
  const head = typed.split(DETAIL, 1)[0]!.trim();
  const label = withoutMarks(head);
  return (label === head ? withoutMarks(typed) : label) || typed;
}
