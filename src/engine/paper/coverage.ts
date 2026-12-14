// The registry's coverage of the paper (PAPER_REVIEW.md section 7): counts, each with the ids it counts,
// of what the registry leaves thin, such as claims with no defeater, evidence with no label and the
// bounds a person typed in. Read from the registry and the structural result alone, so the scan has it
// too; only the claims with no written number compared need the data. It never changes a verdict. It
// also counts the tagged sentences by status and the stale confirmations (section 8).
import { claimsLabelledWithoutAnalysis } from "./analyses.ts";
import { comparedOperands } from "./comparisons.ts";
import type { DocumentGraph } from "./document.ts";
import { compareText } from "./findings.ts";
import type { NumberMatch } from "./prose.ts";
import { CLAIM_KINDS, type ClaimKind, type ClaimRegistry, defeaterDecision, defeaterRaiser, type RegistryEntry, referencedIds } from "./registry.ts";
import type { CoverageCount, RegistryCoverage, ThresholdToConfirm } from "./review-model.ts";
import { reviewSentences, type SentenceStatus } from "./sentences.ts";

const counted = (ids: Iterable<string>): CoverageCount => {
  const sorted = [...new Set(ids)].sort(compareText);
  return { count: sorted.length, ids: sorted };
};

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const asObject = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** The predicate that holds a claim's operands and bounds: for_all's inner predicate, else the claim's own. */
function predicateOf(claim: RegistryEntry): Record<string, unknown> | null {
  const predicate = asObject(claim.predicate);
  return predicate?.op === "for_all" ? asObject(predicate.predicate) : predicate;
}

/** The ids a claim's predicate names as operands, as written, for_all's from its inner predicate; none when it has no readable list. */
export function predicateOperands(claim: RegistryEntry): string[] {
  const operands = predicateOf(claim)?.operands;
  return Array.isArray(operands) ? operands.filter((operand): operand is string => typeof operand === "string") : [];
}

const BOUND_FIELDS: Readonly<Record<string, readonly string[]>> = { within: ["lower", "upper"], changes_by_at_most: ["threshold"], equals: ["tolerance"], equivalent_within: ["margin"] };
const SUPERLATIVES = new Set(["lowest_of", "highest_of"]);

/** A lowest_of or highest_of whose comparison set is typed by hand, with no over to derive its groups from the data (section 10.3). */
function superlativeWithoutOver(claim: RegistryEntry): boolean {
  const predicate = asObject(claim.predicate);
  return predicate !== null && typeof predicate.op === "string" && SUPERLATIVES.has(predicate.op) && predicate.over === undefined;
}
const COMPARED_OPERATORS = new Set(["equals", "less_than", "greater_than"]);

function thresholdsOf(claim: RegistryEntry): ThresholdToConfirm[] {
  const predicate = predicateOf(claim);
  if (predicate === null || typeof predicate.op !== "string") return [];
  const op = predicate.op;
  const bounds: ThresholdToConfirm[] = [];
  for (const field of BOUND_FIELDS[op] ?? []) {
    const value = predicate[field];
    if (isNumber(value)) bounds.push({ claim: claim.id, op, field, value });
  }
  if (COMPARED_OPERATORS.has(op) && Array.isArray(predicate.operands)) {
    for (const [position, value] of predicate.operands.entries()) if (isNumber(value)) bounds.push({ claim: claim.id, op, field: `operands[${position}]`, value });
  }
  return bounds;
}

type DefeaterCoverage = Pick<RegistryCoverage, "defeatersNamingAnsweredBy" | "defeatersAnsweredByDecision" | "defeatersResponded" | "defeatersOpen">;

/**
 * Each defeater in one of four counts: a recorded decision answers it; else it names a claim in answeredBy,
 * counted unjudged since whether that claim answers it needs the verdicts; else it has answer text alone;
 * else it is open.
 */
function defeatersByAnswer(defeaters: readonly RegistryEntry[]): DefeaterCoverage {
  const decided = defeaters.filter((defeater) => defeaterDecision(defeater) !== null);
  const naming = defeaters.filter((defeater) => !decided.includes(defeater) && typeof defeater.answeredBy === "string");
  const rest = defeaters.filter((defeater) => !decided.includes(defeater) && !naming.includes(defeater));
  const responded = rest.filter((defeater) => typeof defeater.answer === "string" && defeater.answer.trim() !== "");
  const ids = (entries: readonly RegistryEntry[]) => counted(entries.map((entry) => entry.id));
  return {
    defeatersNamingAnsweredBy: ids(naming),
    defeatersAnsweredByDecision: ids(decided),
    defeatersResponded: ids(responded),
    defeatersOpen: ids(rest.filter((defeater) => !responded.includes(defeater))),
  };
}

/**
 * The registry's coverage of the paper. Given the written numbers paper_evaluate compared, it also
 * lists the claims none of whose tagged sentences holds a number that states one of its operands.
 */
export function registryCoverage(registry: ClaimRegistry, document: DocumentGraph, numbers?: readonly NumberMatch[]): RegistryCoverage {
  const { claims } = registry;
  const parents = new Set(claims.flatMap((claim) => claim.parents));
  const taggedLines = new Map<string, number[]>();
  const sentenceCounts = new Map<string, number>();
  for (const sentence of document.sentences) {
    for (const id of new Set(sentence.claims)) {
      sentenceCounts.set(id, (sentenceCounts.get(id) ?? 0) + 1);
      taggedLines.set(id, [...(taggedLines.get(id) ?? []), sentence.line]);
    }
  }
  const bounds = claims.flatMap(thresholdsOf).sort((a, b) => compareText(a.claim, b.claim));
  const sentences = reviewSentences(registry, document);
  const comparisons = claims.filter((claim) => comparedOperands(claim) !== null);
  const factorsDeclared = registry.norms.factors !== null;
  const withStatus = (status: SentenceStatus) => {
    const held = sentences.sentences.filter((sentence) => sentence.status === status);
    return { ...counted(held.map((sentence) => sentence.claim)), count: held.length };
  };
  const coverage: RegistryCoverage = {
    claimsByKind: Object.fromEntries(CLAIM_KINDS.map((kind) => [kind, counted(claims.filter((claim) => claim.kind === kind).map((claim) => claim.id))])) as Record<ClaimKind, CoverageCount>,
    withSubClaims: counted(claims.filter((claim) => parents.has(claim.id)).map((claim) => claim.id)),
    withoutDefeaters: counted(claims.filter((claim) => referencedIds(claim, "defeaters").length === 0).map((claim) => claim.id)),
    defeaters: counted(registry.defeaters.map((defeater) => defeater.id)),
    defeatersRaisedByAuthor: counted(registry.defeaters.filter((defeater) => defeaterRaiser(defeater) === "author").map((defeater) => defeater.id)),
    defeatersRaisedByAgent: counted(registry.defeaters.filter((defeater) => defeaterRaiser(defeater) === "agent").map((defeater) => defeater.id)),
    ...defeatersByAnswer(registry.defeaters),
    unlabelledEvidence: counted(registry.evidence.filter((entry) => typeof entry.label !== "string" || entry.label.trim() === "").map((entry) => entry.id)),
    taggedOnNoSentence: counted(claims.filter((claim) => !sentenceCounts.has(claim.id)).map((claim) => claim.id)),
    taggedOnSeveralSentences: counted(claims.filter((claim) => (sentenceCounts.get(claim.id) ?? 0) > 1).map((claim) => claim.id)),
    superlativesWithoutOver: counted(claims.filter(superlativeWithoutOver).map((claim) => claim.id)),
    sentencesVerified: withStatus("verified"),
    sentencesMismatched: withStatus("mismatch"),
    sentencesUnverified: withStatus("unverified"),
    staleConfirmations: { ...counted(sentences.stale.map((confirmation) => confirmation.claim)), count: sentences.stale.length },
    comparisonsWithoutVaries: counted(comparisons.filter((claim) => claim.varies === undefined).map((claim) => claim.id)),
    comparisonsWithoutFactors: { ...counted(factorsDeclared ? [] : comparisons.map((claim) => claim.id)), declared: factorsDeclared },
    terms: { ...counted((registry.terms ?? []).map((term) => term.id)), declared: (registry.terms ?? []).length > 0 },
    labelledWithoutAnalysis: { ...counted(claimsLabelledWithoutAnalysis(registry, document)), declared: registry.norms.analyses !== null },
    thresholdsToConfirm: { ...counted(bounds.map((bound) => bound.claim)), count: bounds.length, bounds },
  };
  if (numbers === undefined) return coverage;
  const compared = (claim: RegistryEntry) => {
    const lines = new Set(taggedLines.get(claim.id) ?? []);
    const operands = new Set(predicateOperands(claim));
    return numbers.some((match) => lines.has(match.line) && match.operands.some((operand) => operands.has(operand)));
  };
  const { thresholdsToConfirm, ...counts } = coverage;
  return { ...counts, noNumberCompared: counted(claims.filter((claim) => !compared(claim)).map((claim) => claim.id)), thresholdsToConfirm };
}
