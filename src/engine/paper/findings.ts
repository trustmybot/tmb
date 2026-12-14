// A defect of the paper or its registry, shaped like the rules scan's finding: its type, what it is
// about, a detail and its sites, here the paper's source lines (none for a defect in the registry).

export const FINDING_TYPES = [
  "invalid_registry",
  "duplicate_id",
  "unknown_id",
  "claim_cycle",
  "unresolved_citation",
  "uncited_reference",
  "unused_caption",
  "dangling_cross_reference",
  "latex_include",
  "latex_unread",
  "unknown_claim_tag",
  "untagged_claim",
  "untagged_claim_sentence",
  "invalid_predicate",
  "threshold_without_reason",
  "word_operator_mismatch",
  "number_mismatch",
  "unbound_number",
  "unlabelled_operand",
  "sentence_mismatch",
  "term_filter_mismatch",
  "stale_snapshot",
  "dead_data_key",
] as const;
export type FindingType = (typeof FINDING_TYPES)[number];

export type Finding = { type: FindingType; subject: string; detail: string; sites: number[] };

/** A finding and the claim ids it concerns: those claims are left out of the argument graph. */
export type Defect = Finding & { claims: string[] };

/** Collects defects, merging the sites and claims of one type, subject and detail. */
export class Defects {
  private readonly byId = new Map<string, Defect>();

  add(type: FindingType, subject: string, detail: string, sites: readonly number[] = [], claims: readonly string[] = []): void {
    const id = `${type}\0${subject}\0${detail}`;
    const defect = this.byId.get(id) ?? { type, subject, detail, sites: [], claims: [] };
    for (const site of sites) if (!defect.sites.includes(site)) defect.sites.push(site);
    for (const claim of claims) if (!defect.claims.includes(claim)) defect.claims.push(claim);
    this.byId.set(id, defect);
  }

  all(): Defect[] {
    const order = (defect: Defect) => FINDING_TYPES.indexOf(defect.type);
    return [...this.byId.values()]
      .map((defect) => ({ ...defect, sites: [...defect.sites].sort((a, b) => a - b), claims: [...defect.claims].sort() }))
      .sort((a, b) => order(a) - order(b) || compareText(a.subject, b.subject) || compareText(a.detail, b.detail));
  }
}

/** Code-point order, so the same input sorts the same on every machine and locale. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function findingOf(defect: Defect): Finding {
  return { type: defect.type, subject: defect.subject, detail: defect.detail, sites: defect.sites };
}
