// Dependency propagation (PAPER_REVIEW.md section 2, Edge case 2, and section 5, Edge case 2): once
// every claim has its own verdict, verdicts flow up the argument graph. A claim resting on a refuted or
// untested sub-claim is untested; a supported claim is accepted only when each defeater on it is answered.
import { compareText } from "./findings.ts";

export const VERDICTS = ["supported", "refuted", "untested"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** A claim's verdict from its own predicate and evidence, with why. */
export type ClaimVerdict = { id: string; verdict: Verdict; reasons: string[] };
/** A defeater on a claim, whether it is answered, and why not when it is not. */
export type DefeaterStatus = { id: string; answered: boolean; reason: string | null };
/** One claim on the chain from a claim down to the claims its verdict comes from. */
export type ChainLink = { claim: string; verdict: Verdict; reasons: string[] };
export type PropagatedVerdict = { id: string; verdict: Verdict; accepted: boolean; chain: ChainLink[]; unansweredDefeaters: { id: string; reason: string }[] };

/**
 * Each claim's final verdict, in id order. `subClaims` maps a claim to the claims whose parents name it;
 * `defeaters` maps a claim to the defeaters on it.
 */
export function propagateVerdicts(verdicts: readonly ClaimVerdict[], subClaims: ReadonlyMap<string, readonly string[]>, defeaters: ReadonlyMap<string, readonly DefeaterStatus[]>): PropagatedVerdict[] {
  const own = new Map(verdicts.map((verdict) => [verdict.id, verdict]));
  const final = new Map<string, { verdict: Verdict; chain: ChainLink[] }>();
  const resolving = new Set<string>();

  const finalOf = (id: string): { verdict: Verdict; chain: ChainLink[] } => {
    const known = final.get(id);
    if (known) return known;
    const base = own.get(id);
    if (!base || resolving.has(id)) {
      const reasons = [base ? `the claim ${id} rests on itself through its sub-claims` : `the claim ${id} has no verdict`];
      return { verdict: "untested", chain: [{ claim: id, verdict: "untested", reasons }] };
    }
    resolving.add(id);
    let result: { verdict: Verdict; chain: ChainLink[] };
    if (base.verdict === "untested") result = { verdict: "untested", chain: [{ claim: id, verdict: "untested", reasons: base.reasons }] };
    else {
      const failing = [...(subClaims.get(id) ?? [])]
        .sort(compareText)
        .map((sub) => ({ sub, ...finalOf(sub) }))
        .filter((sub) => sub.verdict !== "supported");
      if (failing.length === 0) result = { verdict: base.verdict, chain: [{ claim: id, verdict: base.verdict, reasons: base.reasons }] };
      else {
        const chain: ChainLink[] = [{ claim: id, verdict: "untested", reasons: failing.map((sub) => `the sub-claim ${sub.sub} is ${sub.verdict}`) }];
        for (const sub of failing) for (const link of sub.chain) if (!chain.some((held) => held.claim === link.claim)) chain.push(link);
        result = { verdict: "untested", chain };
      }
    }
    resolving.delete(id);
    final.set(id, result);
    return result;
  };

  return [...own.keys()].sort(compareText).map((id) => {
    const { verdict, chain } = finalOf(id);
    const unansweredDefeaters = (defeaters.get(id) ?? [])
      .filter((defeater) => !defeater.answered)
      .map((defeater) => ({ id: defeater.id, reason: defeater.reason ?? `the defeater ${defeater.id} is unanswered` }))
      .sort((a, b) => compareText(a.id, b.id));
    return { id, verdict, accepted: verdict === "supported" && unansweredDefeaters.length === 0, chain, unansweredDefeaters };
  });
}
