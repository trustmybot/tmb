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

/** The operand whose label the number is written next to: the last label before it, with no other number between them. */
function labelledOperand(number: InlineNumber, numbers: readonly InlineNumber[], spans: readonly LabelSpan[]): LabelSpan | null {
  const before = spans.filter((span) => span.end <= number.offset).sort((a, b) => b.end - a.end || b.start - a.start);
  const nearest = before[0];
  if (!nearest) return null;
  const between = numbers.some((other) => other !== number && other.offset >= nearest.end && other.offset < number.offset);
  return between ? null : nearest;
}

/** Each number of the sentence with the operands it states, and each labelled number that misstates its operand. */
export function checkNumbers(text: string, line: number, claims: readonly SentenceClaim[], operands: ReadonlyMap<string, Operand>): { matches: NumberMatch[]; mismatches: NumberMismatch[] } {
  const own = new Map<string, Operand>();
  for (const claim of claims) for (const id of claim.predicate.operands) own.set(id, operands.get(id) ?? { value: null, label: null });
  const spans = labelSpans(text, own);
  const numbers = scanInline(text, true).numbers.filter((number) => !spans.some((span) => span.start <= number.offset && number.offset < span.end));
  const matches: NumberMatch[] = [];
  const mismatches: NumberMismatch[] = [];
  for (const number of numbers) {
    const stated = [...own.entries()].filter(([, operand]) => operand.value !== null && agreesAtWrittenPrecision(number, operand.value)).map(([id]) => id);
    matches.push({ line, text: number.text, format: number.format, operands: stated.sort() });
    const labelled = labelledOperand(number, numbers, spans);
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
