// The structural checks over the document graph and the registry: every citation resolves, every
// reference is cited (unless norms.bibliography declares its uncited check, which reports it), every caption is referred to and every reference names a caption, every claim
// tag names a registry claim and every registry claim is tagged, and every prose sentence holding a
// claim marker carries a tag; for a LaTeX paper, every include is read and every construct has a rule.
// Each defect names the claims it concerns.
import type { DocumentGraph } from "./document.ts";
import { compareText, Defects, type Defect } from "./findings.ts";
import { claimMarkers } from "./markers.ts";
import type { RegistryValidation } from "./registry.ts";

const CAPTIONED_KINDS = ["table", "figure"] as const;

function capitalized(kind: string): string {
  return kind[0]!.toUpperCase() + kind.slice(1);
}

/** The defects of the document and its registry, the registry's own included, in type and subject order. */
export function structuralDefects(document: DocumentGraph, validation: RegistryValidation): Defect[] {
  const defects = new Defects();
  for (const defect of validation.defects) defects.add(defect.type, defect.subject, defect.detail, defect.sites, defect.claims);
  const claimsOf = (sentence: number | null) => (sentence === null ? [] : (document.sentences[sentence]?.claims ?? []));

  const entries = new Set(document.references.map((reference) => reference.number));
  const keys = new Set(document.references.flatMap((reference) => (reference.key === undefined ? [] : [reference.key])));
  const cited = new Set<number>();
  for (const citation of document.citations) {
    if (!document.latex?.bibliographyMissing) {
      for (const key of citation.keys ?? []) {
        if (!keys.has(key)) defects.add("unresolved_citation", key, `the citation key ${key} names no entry of the bibliography`, [citation.line], claimsOf(citation.sentence));
      }
    }
    for (const number of citation.numbers) {
      cited.add(number);
      if (!entries.has(number)) defects.add("unresolved_citation", `[${number}]`, `the citation [${number}] names no entry of the reference list`, [citation.line], claimsOf(citation.sentence));
    }
  }
  // One fault, one finding: a declared uncited check reports the entry as a norm (section 10.6).
  const uncitedByNorm = validation.registry.norms.bibliography?.checks.includes("uncited_entry") ?? false;
  for (const reference of uncitedByNorm ? [] : document.references) {
    if (!cited.has(reference.number)) defects.add("uncited_reference", `[${reference.number}]`, `the reference [${reference.number}] is never cited`, [reference.line]);
  }

  const captioned = new Set(document.captions.map((caption) => `${caption.kind} ${caption.number}`));
  const referred = new Set<string>();
  for (const reference of document.crossReferences) {
    if (reference.kind === "label") {
      defects.add("dangling_cross_reference", reference.target, `the text refers to the label ${reference.target}, which no \\label defines`, [reference.line], claimsOf(reference.sentence));
      continue;
    }
    if (!CAPTIONED_KINDS.includes(reference.kind as (typeof CAPTIONED_KINDS)[number])) continue;
    const label = `${reference.kind} ${reference.target}`;
    referred.add(label);
    const name = `${capitalized(reference.kind)} ${reference.target}`;
    if (!captioned.has(label)) defects.add("dangling_cross_reference", name, `the text refers to ${name}, which no caption labels`, [reference.line], claimsOf(reference.sentence));
  }
  for (const caption of document.captions) {
    const name = `${capitalized(caption.kind)} ${caption.number}`;
    if (!referred.has(`${caption.kind} ${caption.number}`)) defects.add("unused_caption", name, `${name} is captioned but never referred to in the text`, [caption.line]);
  }

  for (const include of document.latex?.includes ?? []) {
    const detail =
      include.problem === "missing"
        ? `the paper reads ${include.file}, which is not a file at the commit: commit it or fix the path`
        : `${include.file} includes itself through ${include.chain.join(" → ")}, so it is not read again`;
    defects.add("latex_include", include.file, detail, [include.line]);
  }
  for (const unread of document.latex?.unread ?? []) {
    const uses = unread.lines.length === 1 ? "once" : `${unread.lines.length} times`;
    defects.add("latex_unread", unread.name, `the LaTeX reader has no rule for ${unread.name}, used ${uses}: its content is in no sentence`, unread.lines);
  }

  const registered = new Set(validation.claimIds);
  const tagged = new Set<string>();
  for (const tag of document.claimTags) {
    tagged.add(tag.id);
    if (!registered.has(tag.id)) defects.add("unknown_claim_tag", tag.id, `the claim tag ${tag.id} names no claim of the registry`, [tag.line], [tag.id]);
  }
  for (const id of validation.claimIds) {
    if (!tagged.has(id)) defects.add("untagged_claim", id, `the registry claim ${id} is tagged on no sentence`, [], [id]);
  }

  const holdingNumbers = new Set(document.numbers.map((number) => number.sentence));
  for (const [index, sentence] of document.sentences.entries()) {
    if (sentence.kind !== "prose" || sentence.claims.length > 0) continue;
    const markers = claimMarkers(sentence.text, holdingNumbers.has(index));
    if (markers.length === 0) continue;
    defects.add("untagged_claim_sentence", sentence.text, `the sentence holds the claim markers ${markers.map((marker) => JSON.stringify(marker)).join(", ")} but carries no claim tag`, [sentence.line]);
  }
  return defects.all();
}

/** The claims each defect leaves out of the argument graph, with the types of the defects that concern it, in id order. */
export function untestedClaims(defects: readonly Defect[]): { id: string; reasons: Defect["type"][] }[] {
  const reasons = new Map<string, Set<Defect["type"]>>();
  for (const defect of defects) for (const claim of defect.claims) reasons.set(claim, (reasons.get(claim) ?? new Set()).add(defect.type));
  return [...reasons.entries()].sort(([a], [b]) => compareText(a, b)).map(([id, types]) => ({ id, reasons: [...types] }));
}
