// The semantic layer in one call (PAPER_REVIEW.md sections 1 and 5): the structural layer's result and
// the paper's data files in; each claim's verdict, the verdicts propagated up the argument graph and
// every semantic finding out. Code computes every verdict from the committed data; no model is called.
import type { DocumentGraph } from "./document.ts";
import { type DataFiles, type EvidenceValue, type ResolvedEvidence, resolveEvidence, type UnresolvedEvidence } from "./evidence.ts";
import { compareText, Defects, type Finding, findingOf } from "./findings.ts";
import type { ArgumentGraph } from "./graph.ts";
import { evaluatePredicate, type Predicate, readPredicate } from "./predicate.ts";
import { type ClaimVerdict, type DefeaterStatus, propagateVerdicts, type PropagatedVerdict } from "./propagation.ts";
import { asWritten, checkNumbers, type NumberMatch, type Operand, type SentenceClaim, valueDecimals, wordMismatches } from "./prose.ts";
import { type ClaimRegistry, referencedIds } from "./registry.ts";

export type ClaimEvaluation = {
  evidence: EvidenceValue[];
  verdicts: ClaimVerdict[];
  propagation: PropagatedVerdict[];
  numbers: NumberMatch[];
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
  const equalsPrecision = new Map<string, number>();
  for (const sentence of document.sentences) {
    if (sentence.claims.length === 0) continue;
    const claims: SentenceClaim[] = [...new Set(sentence.claims)].flatMap((id) => {
      const predicate = predicateOf(id);
      return predicate ? [{ id, predicate }] : [];
    });
    if (claims.length === 0) continue;
    if (claims.length === new Set(sentence.claims).size) {
      for (const mismatch of wordMismatches(sentence.text, claims)) {
        const stated = mismatch.claims.map((claim) => `${claim.id} is ${claim.predicate.op}`).join(", ");
        defects.add("word_operator_mismatch", sentence.text, `the sentence says "${mismatch.word}", which the word table maps to ${mismatch.op}, but its claim ${stated}`, [sentence.line], mismatch.claims.map((claim) => claim.id));
      }
    }
    const checked = checkNumbers(sentence.text, sentence.line, claims, operands);
    numbers.push(...checked.matches);
    for (const match of checked.matches) {
      for (const claim of claims) {
        if (!match.operands.some((operand) => claim.predicate.operands.includes(operand))) continue;
        const decimals = valueDecimals(match);
        equalsPrecision.set(claim.id, Math.min(equalsPrecision.get(claim.id) ?? decimals, decimals));
      }
    }
    for (const mismatch of checked.mismatches) {
      const detail = `the sentence writes ${mismatch.text} next to "${mismatch.label}", but ${mismatch.operand} is ${mismatch.value}, written ${asWritten(mismatch.value, mismatch)} at that precision`;
      defects.add("number_mismatch", `${mismatch.text} for ${mismatch.operand}`, detail, [sentence.line], mismatch.claims);
    }
  }

  const verdicts: ClaimVerdict[] = [];
  for (const node of graphClaims) {
    const held = predicates.get(node.id)!;
    if ("unreadable" in held) {
      verdicts.push({ id: node.id, verdict: "untested", reasons: [held.unreadable] });
      continue;
    }
    const resolved = held.operands.map((id) => evidenceById.get(id)!);
    const unresolved = resolved.filter((value): value is UnresolvedEvidence => !value.resolved);
    if (unresolved.length > 0) {
      verdicts.push({ id: node.id, verdict: "untested", reasons: unresolved.map((value) => `the evidence ${value.id} is unresolved: ${value.reason}`) });
      continue;
    }
    const values = resolved.map((value) => (value as ResolvedEvidence).value);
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
  const defeaters = new Map<string, DefeaterStatus[]>();
  for (const claim of registry.claims) {
    defeaters.set(
      claim.id,
      referencedIds(claim, "defeaters").map((id) => defeaterStatus(id, defeaterEntries.get(id)?.answer, evidenceById)),
    );
  }

  return {
    evidence,
    verdicts,
    propagation: propagateVerdicts(verdicts, subClaims, defeaters),
    numbers: numbers.sort((a, b) => a.line - b.line || compareText(a.text, b.text) || compareText(a.operands.join(), b.operands.join())),
    findings: defects.all().map(findingOf),
  };
}

function defeaterStatus(id: string, answer: unknown, evidence: ReadonlyMap<string, EvidenceValue>): DefeaterStatus {
  if (typeof answer !== "string" || answer.trim() === "") return { id, answered: false, reason: `the defeater ${id} has no answer` };
  const answeringEvidence = evidence.get(answer);
  if (answeringEvidence && !answeringEvidence.resolved) return { id, answered: false, reason: `the defeater ${id} is answered by the evidence ${answer}, which is unresolved: ${answeringEvidence.reason}` };
  return { id, answered: true, reason: null };
}
