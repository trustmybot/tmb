// How an option of a question is written for the user, with tmb's marks on its label. The marks are worded
// here alone, so each form they are shown in is one that answer-options.ts reads.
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

const ANY_MARK = new RegExp(MARK, "i");
const MARKED_NUMBER = new RegExp(`(?:^|,)\\s*\\d+\\.?\\s*${MARK}|${MARK}\\s*\\d+\\.?\\s*(?:,|$)`, "i");

/** Whether a text holds one of tmb's marks anywhere. */
export function holdsMark(text: string): boolean {
  return ANY_MARK.test(text);
}

/** Whether a mark stands beside a number alone, as beside an option's number in the numbered text. */
export function holdsMarkedNumber(text: string): boolean {
  return MARKED_NUMBER.test(text);
}

const DETAIL_AFTER = new RegExp(`^(?:\\s*${MARK})*\\s*:(?:\\s|$)`, "i");

/** Whether what follows an option's name starts its detail, a mark before it or not. */
export function startsDetail(text: string): boolean {
  return DETAIL_AFTER.test(text);
}

const NAME_END = new RegExp(`^(?:\\s*${MARK})*\\s*(?:,|:(?:\\s|$)|$)`, "i");

/** Whether an option's name may end where `text` follows it: at a comma, its detail or the end, a mark before it or not. */
export function endsName(text: string): boolean {
  return NAME_END.test(text);
}

/** A text, then the same with one mark less each time: those before it first, then those after it. */
export function markByMark(text: string): string[] {
  const texts = [text.trim()];
  for (;;) {
    const last = texts.at(-1)!;
    const bare = last.replace(MARK_BEFORE.test(last) ? MARK_BEFORE : MARK_AFTER, "").trim();
    if (bare === last) return texts;
    texts.push(bare);
  }
}

/** A text without the marks before and after it. */
export function withoutMarks(text: string): string {
  return markByMark(text).at(-1)!;
}

/** Whether a text may join a marked label, of an option offered no more, with another answer. */
export function mayJoinMarked(text: string): boolean {
  return MARK_IN_PLACE.test(text) && withoutMarks(text).includes(",");
}
