// Dependency propagation (PAPER_REVIEW.md section 2, Edge case 2, and section 5, Edge case 2): once
// every claim has its own verdict, verdicts flow up the argument graph. A claim resting on a refuted or
// untested sub-claim is untested; a supported claim is accepted only when each defeater on it and on every
// claim beneath it is answered (section 2, Edge case 4) and each sentence tagged with it or with a claim
// beneath it is verified (section 8).
import { compareText } from "./findings.ts";
import type { DefeaterDecision } from "./registry.ts";
import type { SentenceStatus } from "./sentences.ts";

export const VERDICTS = ["supported", "refuted", "untested"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** A claim's verdict from its own predicate and evidence, with why. */
export type ClaimVerdict = { id: string; verdict: Verdict; reasons: string[] };
/**
 * A defeater's state: answered by a supported claim or a recorded decision; responded, with answer text
 * alone, which stays open; or open. Only answered lets acceptance through.
 */
export const DEFEATER_STATES = ["answered", "responded", "open"] as const;
export type DefeaterState = (typeof DEFEATER_STATES)[number];
/** A defeater on a claim: its state, why it is not answered, its response text, and what answers it. */
export type DefeaterStatus =
  | { id: string; state: "answered"; answeredBy: string | null; decision: DefeaterDecision | null }
  | { id: string; state: "responded" | "open"; reason: string; response: string | null };
/** One claim on the chain from a claim down to the claims its verdict comes from. */
export type ChainLink = { claim: string; verdict: Verdict; reasons: string[] };
/** An unanswered defeater, with the claim it sits on: the claim itself or one beneath it. */
export type UnansweredDefeater = { id: string; claim: string; state: "responded" | "open"; reason: string; response: string | null };
/** A defeater answered on the claim itself, by a supported claim or a recorded decision. */
export type AnsweredDefeater = { id: string; answeredBy: string | null; decision: DefeaterDecision | null };
/** A sentence tagged with a claim, the claim itself or one beneath it, that no person has confirmed. */
export type SentenceNotVerified = { claim: string; line: number; text: string; status: Exclude<SentenceStatus, "verified">; reason: string };
/** A tagged sentence's status as acceptance reads it. */
export type SentenceStatusOf = { line: number; text: string; status: SentenceStatus; reason: string };
export type PropagatedVerdict = {
  id: string;
  verdict: Verdict;
  accepted: boolean;
  chain: ChainLink[];
  unansweredDefeaters: UnansweredDefeater[];
  answeredDefeaters: AnsweredDefeater[];
  sentencesNotVerified: SentenceNotVerified[];
};
type FinalVerdict = { verdict: Verdict; chain: ChainLink[] };

/**
 * Each claim's verdict once its sub-claims' verdicts are carried up, with its reason chain, by id. Defeaters
 * play no part: they decide acceptance only. `subClaims` maps a claim to the claims whose parents name it.
 */
export function finalVerdicts(verdicts: readonly ClaimVerdict[], subClaims: ReadonlyMap<string, readonly string[]>): Map<string, FinalVerdict> {
  const own = new Map(verdicts.map((verdict) => [verdict.id, verdict]));
  const final = new Map<string, FinalVerdict>();
  const resolving = new Set<string>();

  const finalOf = (id: string): FinalVerdict => {
    const known = final.get(id);
    if (known) return known;
    const base = own.get(id);
    if (!base || resolving.has(id)) {
      const reasons = [base ? `the claim ${id} rests on itself through its sub-claims` : `the claim ${id} has no verdict`];
      return { verdict: "untested", chain: [{ claim: id, verdict: "untested", reasons }] };
    }
    resolving.add(id);
    let result: FinalVerdict;
    if (base.verdict === "untested") result = { verdict: "untested", chain: [{ claim: id, verdict: "untested", reasons: base.reasons }] };
    else {
      const failing = [...(subClaims.get(id) ?? [])]
        .sort(compareText)
        .map((sub) => ({ sub, ...finalOf(sub) }))
        .filter((sub) => sub.verdict !== "supported");
      if (failing.length === 0) result = { verdict: base.verdict, chain: [{ claim: id, verdict: base.verdict, reasons: base.reasons }] };
      else {
        const ownFailure = base.verdict === "refuted" ? base.reasons : [];
        const chain: ChainLink[] = [{ claim: id, verdict: "untested", reasons: [...ownFailure, ...failing.map((sub) => `the sub-claim ${sub.sub} is ${sub.verdict}`)] }];
        for (const sub of failing) for (const link of sub.chain) if (!chain.some((held) => held.claim === link.claim)) chain.push(link);
        result = { verdict: "untested", chain };
      }
    }
    resolving.delete(id);
    final.set(id, result);
    return result;
  };
  return new Map([...own.keys()].sort(compareText).map((id) => [id, finalOf(id)]));
}

/**
 * Each claim's final verdict, in id order. `subClaims` maps a claim to the claims whose parents name it;
 * `defeaters` maps a claim to the defeaters on it; `sentences` maps a claim to its tagged sentences' statuses.
 */
export function propagateVerdicts(
  verdicts: readonly ClaimVerdict[],
  subClaims: ReadonlyMap<string, readonly string[]>,
  defeaters: ReadonlyMap<string, readonly DefeaterStatus[]>,
  sentences: ReadonlyMap<string, readonly SentenceStatusOf[]>,
): PropagatedVerdict[] {
  const final = finalVerdicts(verdicts, subClaims);

  const claimAndBeneath = (id: string): string[] => {
    const reached = new Set([id]);
    const pending = [id];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      for (const sub of subClaims.get(next) ?? []) {
        if (reached.has(sub)) continue;
        reached.add(sub);
        pending.push(sub);
      }
    }
    return [...reached];
  };

  return [...final].map(([id, { verdict, chain }]) => {
    const beneath = claimAndBeneath(id);
    const unansweredDefeaters = beneath
      .flatMap((claim) =>
        (defeaters.get(claim) ?? []).flatMap((defeater) => (defeater.state === "answered" ? [] : [{ id: defeater.id, claim, state: defeater.state, reason: defeater.reason, response: defeater.response }])),
      )
      .sort((a, b) => compareText(a.claim, b.claim) || compareText(a.id, b.id));
    const answeredDefeaters = (defeaters.get(id) ?? [])
      .flatMap((defeater) => (defeater.state === "answered" ? [{ id: defeater.id, answeredBy: defeater.answeredBy, decision: defeater.decision }] : []))
      .sort((a, b) => compareText(a.id, b.id));
    const sentencesNotVerified = beneath
      .flatMap((claim) => (sentences.get(claim) ?? []).flatMap((sentence) => (sentence.status === "verified" ? [] : [{ claim, line: sentence.line, text: sentence.text, status: sentence.status, reason: sentence.reason }])))
      .sort((a, b) => compareText(a.claim, b.claim) || a.line - b.line || compareText(a.text, b.text));
    const accepted = verdict === "supported" && unansweredDefeaters.length === 0 && sentencesNotVerified.length === 0;
    return { id, verdict, accepted, chain, unansweredDefeaters, answeredDefeaters, sentencesNotVerified };
  });
}
