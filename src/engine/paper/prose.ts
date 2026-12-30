// A tagged sentence checked against its claims: its claim words against the claims' operators
// (PAPER_REVIEW.md section 5, Example 2) and its numbers against the operands' values (section 1,
// Example 1). A number that states no operand is no defect, since sentences also carry sample sizes;
// a number written next to an operand's label must state that operand.
import { type InlineNumber, type NumberFormat, scanInline } from "./inline.ts";
import { agreesAtWrittenPrecision, inWrittenUnits, roundedAt, writtenDecimals } from "./precision.ts";
import type { Operator, Predicate } from "./predicate.ts";

/** The claim words a sentence may use, and the operator each one means. */
export const WORD_OPERATORS: readonly { words: string; op: Operator }[] = [
  { words: "lowest", op: "lowest_of" },
  { words: "fewest", op: "lowest_of" },
  { words: "highest", op: "highest_of" },
  { words: "most", op: "highest_of" },
  { words: "lower", op: "less_than" },
  { words: "less", op: "less_than" },
  { words: "fewer", op: "less_than" },
  { words: "higher", op: "greater_than" },
  { words: "more", op: "greater_than" },
  { words: "greater", op: "greater_than" },
  { words: "little change", op: "changes_by_at_most" },
  { words: "barely changed", op: "changes_by_at_most" },
];

const WORD_PATTERNS = WORD_OPERATORS.map(({ words, op }) => ({ words, op, pattern: new RegExp(`(?<![\\p{L}\\p{N}-])${words.replace(/ /g, "\\s+")}(?![\\p{L}\\p{N}-])`, "iu") }));

/** A claim of the sentence with its readable predicate. */
export type SentenceClaim = { id: string; predicate: Predicate };
/** An operand's value when its evidence resolved, and its label when the evidence entry gives one. */
export type Operand = { value: number | null; label: string | null };

/** A number of a tagged sentence and the operands it states at its written precision. */
export type NumberMatch = { line: number; text: string; format: NumberFormat; operands: string[] };

export type WordMismatch = { word: string; op: Operator; claims: SentenceClaim[] };
export type NumberMismatch = { text: string; format: NumberFormat; operand: string; label: string; value: number; claims: string[] };

/** The claim words of the sentence whose operator is none of its claims' operators. */
export function wordMismatches(text: string, claims: readonly SentenceClaim[]): WordMismatch[] {
  const operators = new Set(claims.map((claim) => claim.predicate.op));
  return WORD_PATTERNS.filter(({ op, pattern }) => !operators.has(op) && pattern.test(text)).map(({ words, op }) => ({ word: words, op, claims: [...claims] }));
}

type LabelSpan = { operand: string; label: string; start: number; end: number };

function labelSpans(text: string, operands: ReadonlyMap<string, Operand>): LabelSpan[] {
  const spans: LabelSpan[] = [];
  const lower = text.toLowerCase();
  for (const [operand, { label }] of operands) {
    if (label === null || label.trim() === "") continue;
    const needle = label.toLowerCase();
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + 1)) {
      const before = text[at - 1] ?? " ";
      const after = text[at + needle.length] ?? " ";
      if (/[\p{L}\p{N}]/u.test(before) || /[\p{L}\p{N}]/u.test(after)) continue;
      spans.push({ operand, label, start: at, end: at + needle.length });
    }
  }
  return spans.filter((span) => !spans.some((other) => other !== span && other.start <= span.start && span.end <= other.end && other.end - other.start > span.end - span.start));
}

/** The punctuation that ends a clause: a number takes a label only from its own clause. */
const CLAUSE_DELIMITERS = /[,;:()]|[.!?](?=\s|$)/gu;
/** The prepositions that join a number to the label written right after it, as in ".75 for Haiku". */
const LABEL_PREPOSITIONS = ["for", "of", "in", "on", "at", "by", "with"];
const PREPOSITION_THEN_LABEL = new RegExp(`^\\s+(?:${LABEL_PREPOSITIONS.join("|")})\\s+`, "iu");
const RESPECTIVELY = /(?<![\p{L}\p{N}])respectively(?![\p{L}\p{N}])/iu;
const PARENTHETICAL_RESPECTIVELY = /^\s*,\s*respectively\s*,\s*/iu;
const CLAUSE_CONJUNCTION = /^(?:and|but|or|nor|yet|so|while|whereas|although|though|because|since|when|after|before|if|unless)\b/iu;
const LABEL_LIST_PREPOSITION = new RegExp(`\\b(?:${LABEL_PREPOSITIONS.join("|")}|to)\\s+$`, "iu");

const TRAILING_COUNT = /\b(?:across|among|from|on|over|using|based\s+on)\s+$/iu;
const ON_VALUE = /\bon\s+$/iu;
const COORDINATED_ON = /^\s*,?\s*and\s+on\s+$/iu;

const numberEnd = (number: InlineNumber): number => number.offset + number.text.length;

function clauseDelimiters(text: string, numbers: readonly InlineNumber[], spans: readonly LabelSpan[]): number[] {
  const masked = (at: number) => numbers.some((number) => number.offset <= at && at < numberEnd(number)) || spans.some((span) => span.start <= at && at < span.end);
  return [...text.matchAll(CLAUSE_DELIMITERS)].map((match) => match.index).filter((at) => !masked(at));
}

/** The number's clause, where a clause holding nothing but the number reads as part of the clause before it. */
function clauseOf(number: InlineNumber, text: string, delimiters: readonly number[]): { start: number; end: number } {
  const previous = delimiters.filter((at) => at < number.offset);
  const end = delimiters.find((at) => at >= numberEnd(number)) ?? text.length;
  const start = previous.length > 0 ? previous[previous.length - 1]! + 1 : 0;
  const appositive = previous.length > 0 && text.slice(start, end).trim() === number.text;
  if (!appositive) return { start, end };
  return { start: previous.length > 1 ? previous[previous.length - 2]! + 1 : 0, end };
}

/** The operand label each number states: by written order in a "respectively" sentence, else from the number's own clause. */
function numberLabels(text: string, numbers: readonly InlineNumber[], spans: readonly LabelSpan[]): Map<InlineNumber, LabelSpan> {
  const labels = new Map<InlineNumber, LabelSpan>();
  const respectively = RESPECTIVELY.exec(text);
  if (respectively) {
    const ordered = [...spans].sort((a, b) => a.start - b.start);
    if (ordered.length === 0) return labels;

    const beforeRespectively = numbers.filter((number) => numberEnd(number) <= respectively.index);
    const countStart = numbers.findIndex((number, index) => {
      const previous = numbers[index - 1];
      if (previous === undefined || number.offset <= respectively.index) return false;
      const separator = text.slice(numberEnd(previous), number.offset);
      const repeatsOn = COORDINATED_ON.test(separator) && ON_VALUE.test(text.slice(0, previous.offset));
      return TRAILING_COUNT.test(separator) && !repeatsOn &&
        numbers.slice(index).every((count) => count.format === "integer" && count.value >= 0);
    });
    const paired = beforeRespectively.length === ordered.length ? beforeRespectively
      : countStart >= 0 ? numbers.slice(0, countStart)
      : numbers;
    if (paired.length !== ordered.length) return labels;

    const delimiters = clauseDelimiters(text, numbers, spans);
    const crossesClause = paired.some((number, nth) => {
      if (numberEnd(number) > ordered[nth]!.start) return false;
      const nextLabel = ordered.find((span) => numberEnd(number) <= span.start)!;
      const lastValue = paired.findLast((value) => numberEnd(value) <= nextLabel.start)!;
      const bridge = text.slice(numberEnd(lastValue), nextLabel.start);
      const parenthetical = PARENTHETICAL_RESPECTIVELY.exec(bridge);
      const continuation = bridge.slice(parenthetical?.[0].length ?? 0);
      const joinsLabelList = parenthetical && !CLAUSE_CONJUNCTION.test(continuation) && LABEL_LIST_PREPOSITION.test(continuation);
      const start = joinsLabelList ? numberEnd(lastValue) + parenthetical[0].length : numberEnd(lastValue);
      return delimiters.some((at) => start <= at && at < nextLabel.start);
    });
    if (!crossesClause) paired.forEach((number, nth) => labels.set(number, ordered[nth]!));
    return labels;
  }
  const delimiters = clauseDelimiters(text, numbers, spans);
  for (const number of numbers) {
    const labelled = clauseLabel(number, text, numbers, spans, clauseOf(number, text, delimiters));
    if (labelled) labels.set(number, labelled);
  }
  return labels;
}

function clauseLabel(number: InlineNumber, text: string, numbers: readonly InlineNumber[], spans: readonly LabelSpan[], clause: { start: number; end: number }): LabelSpan | null {
  const inClause = spans.filter((span) => clause.start <= span.start && span.end <= clause.end);
  const noNumberBetween = (from: number, to: number) => !numbers.some((other) => other !== number && from <= other.offset && other.offset < to);
  const joined = PREPOSITION_THEN_LABEL.exec(text.slice(numberEnd(number), clause.end));
  const following = joined && inClause.find((span) => span.start === numberEnd(number) + joined[0].length);
  if (following) return following;
  const before = inClause.filter((span) => span.end <= number.offset && noNumberBetween(span.end, number.offset)).sort((a, b) => b.end - a.end || b.start - a.start);
  if (before[0]) return before[0];
  const after = inClause.filter((span) => span.start >= numberEnd(number) && noNumberBetween(numberEnd(number), span.start)).sort((a, b) => a.start - b.start || b.end - a.end);
  return after[0] ?? null;
}

/** Each number of the sentence with the operands it states, and each labelled number that misstates its operand. */
export function checkNumbers(text: string, line: number, claims: readonly SentenceClaim[], operands: ReadonlyMap<string, Operand>): { matches: NumberMatch[]; mismatches: NumberMismatch[] } {
  const own = new Map<string, Operand>();
  for (const claim of claims) for (const id of claim.predicate.operands) own.set(id, operands.get(id) ?? { value: null, label: null });
  const spans = labelSpans(text, own);
  const numbers = scanInline(text, true).numbers.filter((number) => !spans.some((span) => span.start <= number.offset && number.offset < span.end));
  const matches: NumberMatch[] = [];
  const mismatches: NumberMismatch[] = [];
  const labels = numberLabels(text, numbers, spans);
  for (const number of numbers) {
    const stated = [...own.entries()].filter(([, operand]) => operand.value !== null && agreesAtWrittenPrecision(number, operand.value)).map(([id]) => id);
    matches.push({ line, text: number.text, format: number.format, operands: stated.sort() });
    const labelled = labels.get(number);
    if (!labelled) continue;
    const value = own.get(labelled.operand)!.value;
    if (value === null || stated.includes(labelled.operand)) continue;
    const concerned = claims.filter((claim) => claim.predicate.operands.includes(labelled.operand)).map((claim) => claim.id);
    mismatches.push({ text: number.text, format: number.format, operand: labelled.operand, label: labelled.label, value, claims: concerned });
  }
  return { matches, mismatches };
}

/** The decimal places, in the data's own units, a number is written to: 71.3% is written to three. */
export function valueDecimals(number: { text: string; format: NumberFormat }): number {
  return writtenDecimals(number.text) + (number.format === "percentage" ? 2 : 0);
}

/** The data value as the sentence would write it at the number's precision, for a finding's detail. */
export function asWritten(value: number, number: { text: string; format: NumberFormat }): string {
  const decimals = writtenDecimals(number.text);
  const written = (roundedAt(inWrittenUnits(value, number.format), decimals) / 10 ** decimals).toFixed(decimals);
  if (number.format === "percentage") return `${written}%`;
  return number.format === "apa_decimal" ? written.replace(/^(-?)0\./, "$1.") : written;
}
