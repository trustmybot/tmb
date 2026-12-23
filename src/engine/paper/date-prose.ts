// A date written in a tagged sentence checked against the date operand whose label it is written
// beside (PAPER_REVIEW.md section 10.8), the way a written number is checked against a number operand:
// a date takes its label from its own clause, and is compared at the precision it is written to.
import { dateAgreesAsWritten, dateAsWritten, scanWrittenDates } from "./dates.ts";
import type { InlineNumber } from "./inline.ts";
import { type BindingClause, isUnchecked, labelSpans, numberLabels, type Operand, type SentenceClaim } from "./prose.ts";

export type DateMismatch = { text: string; operand: string; label: string; value: string; asWritten: string; claims: string[] };

/** Each date of the sentence written beside a date operand's label that states another day than the operand's; a date in its clause's unchecked lists is not checked. */
export function checkDates(text: string, claims: readonly SentenceClaim[], operands: ReadonlyMap<string, Operand>, clauses: readonly BindingClause[] = []): DateMismatch[] {
  const own = new Map<string, Operand>();
  for (const claim of claims) for (const id of claim.predicate.operands) own.set(id, operands.get(id) ?? { value: null, label: null });
  const spans = labelSpans(text, own);
  const dates = scanWrittenDates(text).filter((date) => !spans.some((span) => span.start < date.offset + date.text.length && date.offset < span.end));
  const positioned = dates.map((date): InlineNumber => ({ offset: date.offset, text: date.text, value: Number.NaN, format: "integer", inInterval: false }));
  const labels = numberLabels(text, positioned, spans);
  const mismatches: DateMismatch[] = [];
  for (const [index, date] of dates.entries()) {
    const labelled = labels.get(positioned[index]!);
    if (!labelled || isUnchecked(clauses, date.offset, date.text)) continue;
    const value = own.get(labelled.operand)!.value;
    if (typeof value !== "string" || dateAgreesAsWritten(date, value)) continue;
    const concerned = claims.filter((claim) => claim.predicate.operands.includes(labelled.operand)).map((claim) => claim.id);
    mismatches.push({ text: date.text, operand: labelled.operand, label: labelled.label, value, asWritten: dateAsWritten(value, date), claims: concerned });
  }
  return mismatches;
}
