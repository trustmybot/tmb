// The semantic layer in one call (PAPER_REVIEW.md sections 1 and 5): the structural layer's result and
// the paper's data files in; each claim's verdict, the verdicts propagated up the argument graph and
// every semantic finding out, with each tagged sentence's status (section 8). Code computes every verdict from the committed data; no model is called.
import { type ComparisonCheck, checkComparisons, describeDifferences, uncontrolledFactorId } from "./comparisons.ts";
import { checkDates } from "./date-prose.ts";
import type { DocumentGraph } from "./document.ts";
import { type DataFiles, type EvidenceValue, type ResolvedEvidence, resolveEvidence, type UnresolvedEvidence } from "./evidence.ts";
import { compareText, Defects, type Finding, findingOf } from "./findings.ts";
import type { ArgumentGraph } from "./graph.ts";
import { evaluateOverGroups } from "./groups.ts";
import { evaluatePredicate, operandTypeError, type Predicate, readPredicate } from "./predicate.ts";
import { type ClaimVerdict, type DefeaterInput, propagateVerdicts, type PropagatedVerdict, type WrongNumber } from "./propagation.ts";
import { asWritten, type BindingClause, checkNumbers, claimsByClause, type NumberMatch, type Operand, type SentenceClaim, valueDecimals, wordMismatches } from "./prose.ts";
import { type ClaimRegistry, defeaterDecision, type RegistryClaim, type RegistryEntry, referencedIds, uncheckedNumbers } from "./registry.ts";
import { reviewSentences, type SentenceReview } from "./sentences.ts";
import { describeFilter, termFilterMismatches, type TermMatch, termMatches } from "./term-filters.ts";

export type ClaimEvaluation = {
  evidence: EvidenceValue[];
  verdicts: ClaimVerdict[];
  propagation: PropagatedVerdict[];
  numbers: NumberMatch[];
  sentences: SentenceReview;
  /** Each comparison claim checked against norms.factors, with the factors its conditions differ in outside its varies. */
  comparisons: ComparisonCheck[];
  /** Each evidence entry held to a defined term. */
  terms: TermMatch[];
  findings: Finding[];
};

/** What evaluateClaims reads of the structural layer's result. */
export type StructuralResult = { document: DocumentGraph; registry: ClaimRegistry; graph: ArgumentGraph };

/** Every claim's verdict, its propagated verdict and the semantic findings, sorted, the same bytes for the same input. */
export function evaluateClaims(structure: StructuralResult, dataFiles: DataFiles): ClaimEvaluation {
  const { document, registry, graph } = structure;
  const defects = new Defects();
  const evidence = resolveEvidence(registry.evidence, dataFiles).sort((a, b) => compareText(a.id, b.id));
  const evidenceById = new Map(evidence.map((value) => [value.id, value]));
  const operands = new Map<string, Operand>(
    registry.evidence.map((entry) => {
      const value = evidenceById.get(entry.id)!;
      return [entry.id, { value: value.resolved ? value.value : null, label: typeof entry.label === "string" ? entry.label : null }];
    }),
  );

  const evidenceIds = new Set(evidenceById.keys());
  const graphClaims = graph.nodes.filter((node) => node.kind === "claim");
  const predicates = new Map<string, Predicate | { unreadable: string }>();
  for (const node of graphClaims) {
    if (node.entry.predicate === undefined) {
      predicates.set(node.id, { unreadable: "it has no predicate" });
      continue;
    }
    const read = readPredicate(node.entry.predicate, evidenceIds);
    if (read.ok) predicates.set(node.id, read.predicate);
    else {
      predicates.set(node.id, { unreadable: read.reason });
      defects.add(read.type, node.id, `the claim ${node.id}: ${read.reason}`, [], [node.id]);
    }
  }
  const predicateOf = (id: string): Predicate | null => {
    const held = predicates.get(id);
    return held && !("unreadable" in held) ? held : null;
  };

  const numbers: NumberMatch[] = [];
  const wrongNumbers = new Map<string, WrongNumber[]>();
  const equalsPrecision = new Map<string, number>();
  const claimEntries = new Map(registry.claims.map((claim) => [claim.id, claim]));
  const readableClaims = (ids: readonly string[]): SentenceClaim[] | null => {
    const read = [...new Set(ids)].flatMap((id) => {
      const predicate = predicateOf(id);
      return predicate ? [{ id, predicate }] : [];
    });
    return read.length === new Set(ids).size ? read : null;
  };
  /** A written number code knows is wrong: a finding, and no claim it names is accepted. */
  const wrong = (mismatch: { text: string; operand: string; value: number | string; claims: string[] }, detail: string, line: number) => {
    defects.add("number_mismatch", `${mismatch.text} for ${mismatch.operand}`, detail, [line], mismatch.claims);
    const { text, operand, value } = mismatch;
    for (const claim of mismatch.claims) wrongNumbers.set(claim, [...(wrongNumbers.get(claim) ?? []), { line, text, operand, value }]);
  };
  for (const [index, sentence] of document.sentences.entries()) {
    if (sentence.claims.length === 0) continue;
    const claims: SentenceClaim[] = [...new Set(sentence.claims)].flatMap((id) => {
      const predicate = predicateOf(id);
      return predicate ? [{ id, predicate }] : [];
    });
    if (claims.length === 0) continue;
    const clauses = claimsByClause(sentence.text, document.claimTags.filter((tag) => tag.sentence === index));
    const binding: BindingClause[] = [];
    for (const clause of clauses) {
      const clauseClaims = readableClaims(clause.claims);
      binding.push({ start: clause.start, end: clause.end, claims: clauseClaims, unchecked: new Set(clause.claims.flatMap((id) => uncheckedNumbers(claimEntries.get(id)))) });
      for (const mismatch of clauseClaims ? wordMismatches(clause.text, clauseClaims) : []) {
        const stated = mismatch.claims.map((claim) => `${claim.id} is ${claim.predicate.op}`).join(", ");
        defects.add("word_operator_mismatch", sentence.text, `the sentence says "${mismatch.word}", which the word table maps to ${alternatives(mismatch.ops)}, but its claim ${stated}`, [sentence.line], mismatch.claims.map((claim) => claim.id));
      }
    }
    const checked = checkNumbers(sentence.text, sentence.line, claims, operands, binding);
    numbers.push(...checked.matches);
    for (const match of checked.matches) {
      const decimals = valueDecimals(match);
      for (const claim of claims) {
        const stated = match.operands.filter((operand) => claim.predicate.operands.includes(operand));
        // "1 round" rounds 0.62 and 0.93 alike, but a whole number is not how the sentence writes a fraction.
        if (stated.length === 0 || (decimals === 0 && stated.some((id) => isFraction(operands.get(id)!.value)))) continue;
        equalsPrecision.set(claim.id, Math.min(equalsPrecision.get(claim.id) ?? decimals, decimals));
      }
    }
    for (const mismatch of checked.mismatches) {
      const detail = `the sentence writes ${mismatch.text} next to "${mismatch.label}", but ${mismatch.operand} is ${mismatch.value}, written ${asWritten(mismatch.value, mismatch)} at that precision`;
      wrong(mismatch, detail, sentence.line);
    }
    for (const mismatch of checkDates(sentence.text, claims, operands, binding)) {
      const detail = `the sentence writes ${mismatch.text} next to "${mismatch.label}", but ${mismatch.operand} is ${mismatch.value}, written ${mismatch.asWritten} at that precision`;
      wrong(mismatch, detail, sentence.line);
    }
    for (const number of checked.unbound) {
      const detail = `the sentence writes ${number.text}, which states no labelled operand of ${number.claims.join(", ")} at the precision written and is in none of their unchecked lists`;
      defects.add("unbound_number", sentence.text, detail, [sentence.line], number.claims);
    }
  }
  unlabelledOperands(document, registry.evidence, predicateOf, defects);

  const terms = termMatches(registry, document, numbers);
  for (const mismatch of termFilterMismatches(registry, terms)) {
    const where = mismatch.line === null ? `is labelled "${mismatch.label}", which holds` : `has a number written in the sentence on line ${mismatch.line}, "${mismatch.sentence}", which holds`;
    const detail = `the evidence ${mismatch.evidence} ${where} the term ${mismatch.term}, defined by ${describeFilter(mismatch.termWhere)}, but its query filters by ${describeFilter(mismatch.queryWhere)}, without ${describeFilter(mismatch.missing)}`;
    defects.add("term_filter_mismatch", `${mismatch.term} for ${mismatch.evidence}`, detail, mismatch.line === null ? [] : [mismatch.line]);
  }
  const comparisons = checkComparisons(registry, dataFiles);
  const uncheckable = new Map(comparisons.defects.map((defect) => [defect.claim, defect.detail]));
  for (const defect of comparisons.defects) defects.add("invalid_registry", defect.claim, defect.detail, [], [defect.claim]);

  const sentences = reviewSentences(registry, document);
  for (const sentence of sentences.sentences) {
    for (const mismatch of sentence.mismatches) {
      defects.add("sentence_mismatch", sentence.claim, `${mismatch.heuristic}: the sentence on line ${sentence.line}, tagged with the claim ${sentence.claim}, ${mismatch.reason}`, [sentence.line], [sentence.claim]);
    }
  }
  const sentencesByClaim = new Map<string, SentenceReview["sentences"]>();
  for (const sentence of sentences.sentences) sentencesByClaim.set(sentence.claim, [...(sentencesByClaim.get(sentence.claim) ?? []), sentence]);

  const verdicts: ClaimVerdict[] = [];
  for (const node of graphClaims) {
    const held = predicates.get(node.id)!;
    if ("unreadable" in held) {
      verdicts.push({ id: node.id, verdict: "untested", reasons: [held.unreadable] });
      continue;
    }
    const comparisonDefect = uncheckable.get(node.id);
    if (comparisonDefect !== undefined) {
      verdicts.push({ id: node.id, verdict: "untested", reasons: [comparisonDefect] });
      continue;
    }
    if (held.over !== undefined) {
      verdicts.push({ id: node.id, ...evaluateOverGroups(held, registry.evidence, dataFiles, equalsPrecision.get(node.id) ?? null) });
      continue;
    }
    const resolved = held.operands.map((id) => evidenceById.get(id)!);
    const unresolved = resolved.filter((value): value is UnresolvedEvidence => !value.resolved);
    if (unresolved.length > 0) {
      verdicts.push({ id: node.id, verdict: "untested", reasons: unresolved.map((value) => `the evidence ${value.id} is unresolved: ${value.reason}`) });
      continue;
    }
    const values = resolved.map((value) => (value as ResolvedEvidence).value);
    const typeError = operandTypeError(held, values);
    if (typeError !== null) {
      verdicts.push({ id: node.id, verdict: "untested", reasons: [typeError] });
      continue;
    }
    const { holds, detail } = evaluatePredicate(held, values, equalsPrecision.get(node.id) ?? null);
    verdicts.push({ id: node.id, verdict: holds ? "supported" : "refuted", reasons: [detail] });
  }
  for (const claim of graph.untested) {
    verdicts.push({ id: claim.id, verdict: "untested", reasons: [`the structural layer left it out of the argument graph: ${claim.reasons.join(", ")}`] });
  }
  verdicts.sort((a, b) => compareText(a.id, b.id));

  const subClaims = new Map<string, string[]>();
  for (const claim of registry.claims) for (const parent of claim.parents) subClaims.set(parent, [...(subClaims.get(parent) ?? []), claim.id]);
  const defeaterEntries = new Map(registry.defeaters.map((entry) => [entry.id, entry]));
  const registered = new Set(registry.claims.map((claim) => claim.id));
  const parentsOf = new Map(registry.claims.map((claim) => [claim.id, claim.parents]));
  const defeaters = new Map<string, DefeaterInput[]>();
  for (const claim of registry.claims) {
    const answering: AnsweringClaims = { registered, restingOn: claimAndAbove(claim.id, parentsOf) };
    defeaters.set(
      claim.id,
      referencedIds(claim, "defeaters").map((id) => defeaterStatus(id, defeaterEntries.get(id), claim.id, answering)),
    );
  }
  for (const check of comparisons.checks) {
    const claim = claimEntries.get(check.claim)!;
    const answering: AnsweringClaims = { registered, restingOn: claimAndAbove(claim.id, parentsOf) };
    defeaters.set(claim.id, [...(defeaters.get(claim.id) ?? []), ...check.uncontrolled.map((difference) => uncontrolledFactorStatus(claim, difference, answering))]);
  }
  const propagation = propagateVerdicts(verdicts, subClaims, defeaters, sentencesByClaim, wrongNumbers);
  for (const verdict of propagation) {
    const blocking = verdict.unansweredDefeaters.filter((defeater) => defeater.claim === verdict.id && comparisons.checks.some((check) => check.claim === verdict.id && check.uncontrolled.some((difference) => uncontrolledFactorId(difference.factor) === defeater.id)));
    if (blocking.length === 0) continue;
    verdict.chain = verdict.chain.map((link) => (link.claim === verdict.id ? { ...link, reasons: [...link.reasons, ...blocking.map((defeater) => defeater.reason)] } : link));
  }

  return {
    evidence,
    verdicts,
    propagation,
    numbers: numbers.sort((a, b) => a.line - b.line || compareText(a.text, b.text) || compareText(a.operands.join(), b.operands.join())),
    sentences,
    comparisons: comparisons.checks,
    terms,
    findings: defects.all().map(findingOf),
  };
}

/** A number strictly between -1 and 1 that is not zero: a proportion or a rate, written with decimals or as a percentage. */
const isFraction = (value: Operand["value"]): boolean => typeof value === "number" && value !== 0 && Math.abs(value) < 1;

const alternatives = (ops: readonly string[]): string => (ops.length === 1 ? ops[0]! : `${ops.slice(0, -1).join(", ")} or ${ops[ops.length - 1]}`);

/** One unlabelled_operand finding per evidence entry with no label that is an operand of a claim tagged on a sentence. */
function unlabelledOperands(document: DocumentGraph, evidence: readonly RegistryEntry[], predicateOf: (id: string) => Predicate | null, defects: Defects): void {
  const unlabelled = new Set(evidence.filter((entry) => typeof entry.label !== "string" || entry.label.trim() === "").map((entry) => entry.id));
  const claimsOf = new Map<string, string[]>();
  for (const id of new Set(document.sentences.flatMap((sentence) => sentence.claims))) {
    for (const operand of predicateOf(id)?.operands ?? []) if (unlabelled.has(operand)) claimsOf.set(operand, [...(claimsOf.get(operand) ?? []), id]);
  }
  for (const [entry, claims] of claimsOf) {
    const named = [...claims].sort(compareText);
    defects.add("unlabelled_operand", entry, `the evidence ${entry} has no label, but it is an operand of ${named.join(", ")}, tagged on a sentence: give it a label, the words the paper names it by`, [], named);
  }
}

/** The claim a defeater sits on and every claim that rests on it through its parents. */
function claimAndAbove(id: string, parentsOf: ReadonlyMap<string, readonly string[]>): Set<string> {
  const reached = new Set([id]);
  const pending = [id];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const parent of parentsOf.get(next) ?? []) {
      if (reached.has(parent)) continue;
      reached.add(parent);
      pending.push(parent);
    }
  }
  return reached;
}

type AnsweringClaims = { registered: ReadonlySet<string>; restingOn: ReadonlySet<string> };

/** Why the claim a defeater names in answeredBy can never answer it, or null when its acceptance decides. */
function answeredByError(id: string, answeredBy: string, claim: string, answering: AnsweringClaims): string | null {
  if (!answering.registered.has(answeredBy)) return `the defeater ${id} is answered by ${answeredBy}, which is no registered claim`;
  if (answeredBy === claim) return `the defeater ${id} is answered by the claim ${claim} it sits on`;
  if (answering.restingOn.has(answeredBy)) return `the defeater ${id} is answered by the claim ${answeredBy}, which rests on the claim ${claim} it sits on`;
  return null;
}

/**
 * A defeater's state on one claim: waiting on the claim it names in answeredBy, which answers it once accepted;
 * answered by a recorded decision; else responded or open.
 */
function defeaterStatus(id: string, entry: RegistryEntry | undefined, claim: string, answering: AnsweringClaims): DefeaterInput {
  const answeredBy = typeof entry?.answeredBy === "string" ? entry.answeredBy : null;
  const decision = entry === undefined ? null : defeaterDecision(entry);
  const claimError = answeredBy === null ? null : answeredByError(id, answeredBy, claim, answering);
  const answer = entry?.answer;
  const response = typeof answer === "string" && answer.trim() !== "" ? answer : null;
  if (answeredBy !== null && claimError === null) return { id, state: "answering", answeredBy, decision, response };
  if (decision !== null) return { id, state: "answered", answeredBy: null, decision };
  if (response === null) return { id, state: "open", reason: claimError ?? `the defeater ${id} has no answer`, response };
  return { id, state: "responded", reason: claimError ?? `the defeater ${id} has a response but no answer: an accepted claim in answeredBy or a recorded decision answers it`, response };
}

/**
 * A factor a comparison's conditions differ in outside its varies, as a defeater on its claim: answered by the
 * claim its controlledBy names for that factor once accepted, by the same rule as a defeater's answeredBy, or by
 * a recorded decision; open otherwise.
 */
function uncontrolledFactorStatus(claim: RegistryClaim, difference: ComparisonCheck["uncontrolled"][number], answering: AnsweringClaims): DefeaterInput {
  const id = uncontrolledFactorId(difference.factor);
  const control = (claim.controlledBy ?? []).find((held) => held.factor === difference.factor);
  const decision = control === undefined ? null : defeaterDecision({ id, decision: control.decision });
  const answeredBy = control?.answeredBy ?? null;
  const claimError = answeredBy === null ? null : answeredByError(id, answeredBy, claim.id, answering);
  if (answeredBy !== null && claimError === null) return { id, state: "answering", answeredBy, decision, response: null };
  if (decision !== null) return { id, state: "answered", answeredBy: null, decision };
  const uncontrolled = `the comparison's conditions differ in ${describeDifferences([difference])}, which its varies does not name and its controlledBy does not answer`;
  return { id, state: "open", reason: claimError === null ? uncontrolled : `${uncontrolled}: ${claimError}`, response: null };
}
