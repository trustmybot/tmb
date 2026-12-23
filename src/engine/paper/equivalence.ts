// No-difference wording needs an interval inside a margin (PAPER_REVIEW.md section 10.2): absence of
// evidence is not evidence of absence (Altman & Bland, 1995), and equivalence is shown by an interval
// inside a margin (Lakens, 2017). A tagged clause that words no difference while none of its claims is
// equivalent_within or changes_by_at_most is a violation, naming the sentence, its line and the phrase.
import type { DocumentGraph } from "./document.ts";
import { claimsByClause, claimWords } from "./prose.ts";
import type { ClaimRegistry } from "./registry.ts";

const ANSWERING = ["equivalent_within", "changes_by_at_most"];

export type AbsenceViolation = { subject: string; detail: string; sites: number[]; nodes: string[]; span: { sentence: number; start: number; end: number } };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The operators a registry claim's predicate names, its inner predicate's included, as written. */
function writtenOperators(predicate: unknown): string[] {
  if (!isObject(predicate)) return [];
  return [predicate.op, isObject(predicate.predicate) ? predicate.predicate.op : undefined].filter((op): op is string => typeof op === "string");
}

/** Each no-difference phrase in a tagged clause whose claims state neither equivalent_within nor changes_by_at_most. */
export function absenceNotEquivalence(document: DocumentGraph, registry: ClaimRegistry): AbsenceViolation[] {
  const operators = new Map(registry.claims.map((claim) => [claim.id, writtenOperators(claim.predicate)]));
  const violations: AbsenceViolation[] = [];
  for (const [index, sentence] of document.sentences.entries()) {
    if (sentence.claims.length === 0) continue;
    for (const clause of claimsByClause(sentence.text, document.claimTags.filter((tag) => tag.sentence === index))) {
      if (clause.claims.length === 0 || clause.claims.some((id) => (operators.get(id) ?? []).some((op) => ANSWERING.includes(op)))) continue;
      for (const word of claimWords(clause.text).filter((held) => held.noDifference)) {
        const claims = [...clause.claims].sort();
        violations.push({
          subject: sentence.text,
          detail: `the sentence says "${word.word}", wording of no difference, but its claim ${claims.join(", ")} is neither equivalent_within nor changes_by_at_most: a difference not found is not shown absent until an interval lies inside a margin`,
          sites: [sentence.line],
          nodes: claims,
          span: { sentence: index, start: clause.start + word.start, end: clause.start + word.end },
        });
      }
    }
  }
  return violations;
}
