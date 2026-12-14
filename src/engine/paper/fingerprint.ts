// What the paper review keeps between runs (PAPER_REVIEW.md section 2): a fingerprint per claim, the
// SHA-256 of its registry entry, the text of its tagged sentences, its operands' resolved values and
// its sub-claims' fingerprints. Two runs' fingerprints say which claims changed; every claim is still
// evaluated each run.
import { createHash } from "node:crypto";
import type { DocumentGraph } from "./document.ts";
import type { EvidenceValue } from "./evidence.ts";
import { compareText } from "./findings.ts";
import { canonical } from "./graph.ts";
import type { ClaimRegistry, RegistryClaim, RegistryEntry } from "./registry.ts";

export type ClaimChanges = { changed: string[]; added: string[]; removed: string[] };

/** The ids a claim's predicate names as operands, as written; none when it has no readable list. */
export function predicateOperands(claim: RegistryEntry): string[] {
  const predicate = claim.predicate;
  if (typeof predicate !== "object" || predicate === null || !Array.isArray((predicate as { operands?: unknown }).operands)) return [];
  return ((predicate as { operands: unknown[] }).operands).filter((operand): operand is string => typeof operand === "string");
}

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");

/** Each registry claim's fingerprint, by id in id order. A sub-claim reached again on its own path stands as a cycle mark. */
export function claimFingerprints(document: DocumentGraph, registry: ClaimRegistry, evidence: readonly EvidenceValue[]): Record<string, string> {
  const claims = new Map<string, RegistryClaim>(registry.claims.map((claim) => [claim.id, claim]));
  const values = new Map(evidence.map((value) => [value.id, value.resolved ? { value: value.value } : { unresolved: value.reason }]));
  const subClaims = new Map<string, string[]>();
  for (const claim of registry.claims) for (const parent of claim.parents) subClaims.set(parent, [...(subClaims.get(parent) ?? []), claim.id]);
  const acyclic = new Map<string, string>();

  const fingerprint = (id: string, path: ReadonlySet<string>): { hash: string; cyclic: boolean } => {
    const known = acyclic.get(id);
    if (known !== undefined) return { hash: known, cyclic: false };
    if (path.has(id)) return { hash: `cycle:${id}`, cyclic: true };
    const claim = claims.get(id)!;
    const within = new Set(path).add(id);
    const subs = [...(subClaims.get(id) ?? [])].sort(compareText).map((sub) => ({ id: sub, ...fingerprint(sub, within) }));
    const hash = sha256({
      entry: claim,
      sentences: document.sentences.filter((sentence) => sentence.claims.includes(id)).map((sentence) => sentence.text),
      operands: predicateOperands(claim).map((operand) => ({ id: operand, ...(values.get(operand) ?? { unresolved: "no such evidence" }) })),
      subClaims: subs.map((sub) => ({ id: sub.id, fingerprint: sub.hash })),
    });
    const cyclic = subs.some((sub) => sub.cyclic);
    if (!cyclic) acyclic.set(id, hash);
    return { hash, cyclic };
  };

  return Object.fromEntries([...claims.keys()].sort(compareText).map((id) => [id, fingerprint(id, new Set()).hash]));
}

/** The claims whose fingerprint differs between two runs, and those only one run has, each in id order. */
export function claimChanges(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): ClaimChanges {
  const ids = (record: Readonly<Record<string, string>>) => Object.keys(record).sort(compareText);
  return {
    changed: ids(after).filter((id) => id in before && before[id] !== after[id]),
    added: ids(after).filter((id) => !(id in before)),
    removed: ids(before).filter((id) => !(id in after)),
  };
}
