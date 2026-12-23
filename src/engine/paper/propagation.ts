// Dependency propagation (PAPER_REVIEW.md section 2, Edge case 2, and section 5, Edge case 2): once
// every claim has its own verdict, verdicts flow up the argument graph. A claim resting on a refuted or
// untested sub-claim is untested; a supported claim is accepted only when each defeater on it and on every
// claim beneath it is answered (section 2, Edge case 4) and each sentence tagged with it or with a claim
// beneath it is verified (section 8). A number written wrong, on it or beneath it, keeps it from being accepted
// too, whatever its verdict's data says, since the paper is what is compared with the data. A defeater naming a claim in answeredBy is answered only when that
// claim is accepted, so acceptance is the least fixed point over those edges: a cycle of them answers nothing,
// and a reason names the cycle only when no claim in it fails for a cause of its own.
import { compareText } from "./findings.ts";
import type { DefeaterDecision } from "./registry.ts";
import type { SentenceStatus } from "./sentences.ts";

export const VERDICTS = ["supported", "refuted", "untested"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** A claim's verdict from its own predicate and evidence, with why. */
export type ClaimVerdict = { id: string; verdict: Verdict; reasons: string[] };
/**
 * A defeater's state: answered by an accepted claim or a recorded decision; responded, with answer text
 * alone, which stays open; or open. Only answered lets acceptance through.
 */
export const DEFEATER_STATES = ["answered", "responded", "open"] as const;
export type DefeaterState = (typeof DEFEATER_STATES)[number];
/** A defeater on a claim: its state, why it is not answered, its response text, and what answers it. */
export type DefeaterStatus =
  | { id: string; state: "answered"; answeredBy: string | null; decision: DefeaterDecision | null }
  | { id: string; state: "responded" | "open"; reason: string; response: string | null };
/**
 * A defeater naming in answeredBy a claim the structure allows: answered when that claim is accepted, or by
 * its decision whatever that claim's state. Otherwise it is responded or open, by whether it has a response.
 */
export type AnsweringDefeater = { id: string; state: "answering"; answeredBy: string; decision: DefeaterDecision | null; response: string | null };
/** A defeater as propagation reads it: its state settled, or waiting on the acceptance of the claim answering it. */
export type DefeaterInput = DefeaterStatus | AnsweringDefeater;
/** One claim on the chain from a claim down to the claims its verdict comes from. */
export type ChainLink = { claim: string; verdict: Verdict; reasons: string[] };
/** An unanswered defeater, with the claim it sits on: the claim itself or one beneath it. */
export type UnansweredDefeater = { id: string; claim: string; state: "responded" | "open"; reason: string; response: string | null };
/** A defeater answered on the claim itself, by an accepted claim or a recorded decision. */
export type AnsweredDefeater = { id: string; answeredBy: string | null; decision: DefeaterDecision | null };
/** A sentence tagged with a claim, the claim itself or one beneath it, that no person has confirmed. */
export type SentenceNotVerified = { claim: string; line: number; text: string; status: Exclude<SentenceStatus, "verified">; reason: string };
/** A tagged sentence's status as acceptance reads it. */
export type SentenceStatusOf = { line: number; text: string; status: SentenceStatus; reason: string };
/** A number a tagged sentence writes that is not the value of the operand whose label it stands beside. */
export type WrongNumber = { line: number; text: string; operand: string; value: number | string };
/** A wrong number with the claim named by it: the claim itself or one beneath it. */
export type WrongNumberOn = WrongNumber & { claim: string };
export type PropagatedVerdict = {
  id: string;
  verdict: Verdict;
  accepted: boolean;
  chain: ChainLink[];
  unansweredDefeaters: UnansweredDefeater[];
  answeredDefeaters: AnsweredDefeater[];
  sentencesNotVerified: SentenceNotVerified[];
  wrongNumbers: WrongNumberOn[];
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
    const failing = [...(subClaims.get(id) ?? [])]
      .sort(compareText)
      .map((sub) => ({ sub, ...finalOf(sub) }))
      .filter((sub) => sub.verdict !== "supported");
    if (failing.length === 0) result = { verdict: base.verdict, chain: [{ claim: id, verdict: base.verdict, reasons: base.reasons }] };
    else {
      const ownFailure = base.verdict === "supported" ? [] : base.reasons;
      const chain: ChainLink[] = [{ claim: id, verdict: "untested", reasons: [...ownFailure, ...failing.map((sub) => `the sub-claim ${sub.sub} is ${sub.verdict}`)] }];
      for (const sub of failing) for (const link of sub.chain) if (!chain.some((held) => held.claim === link.claim)) chain.push(link);
      result = { verdict: "untested", chain };
    }
    resolving.delete(id);
    final.set(id, result);
    return result;
  };
  return new Map([...own.keys()].sort(compareText).map((id) => [id, finalOf(id)]));
}

type Answering = { claim: string; defeater: AnsweringDefeater };

const wrongNumberOrder = (a: WrongNumber, b: WrongNumber) => a.line - b.line || compareText(a.text, b.text) || compareText(a.operand, b.operand);

/**
 * Each claim's final verdict, in id order. `subClaims` maps a claim to the claims whose parents name it;
 * `defeaters` maps a claim to the defeaters on it; `sentences` maps a claim to its tagged sentences' statuses;
 * `wrongNumbers` maps a claim to the numbers written wrong that name it.
 */
export function propagateVerdicts(
  verdicts: readonly ClaimVerdict[],
  subClaims: ReadonlyMap<string, readonly string[]>,
  defeaters: ReadonlyMap<string, readonly DefeaterInput[]>,
  sentences: ReadonlyMap<string, readonly SentenceStatusOf[]>,
  wrongNumbers: ReadonlyMap<string, readonly WrongNumber[]> = new Map(),
): PropagatedVerdict[] {
  const final = finalVerdicts(verdicts, subClaims);
  const beneathOf = new Map([...final.keys()].map((id) => [id, claimAndBeneath(id, subClaims)]));
  const keyOf = (claim: string, id: string) => `${claim}\n${id}`;

  const answering: Answering[] = [...defeaters]
    .flatMap(([claim, list]) => list.flatMap((defeater) => (defeater.state === "answering" ? [{ claim, defeater }] : [])))
    .sort((a, b) => compareText(a.claim, b.claim) || compareText(a.defeater.id, b.defeater.id));
  const answeredByClaim = new Set<string>();
  const answeredNow = (claim: string, defeater: DefeaterInput) =>
    defeater.state === "answered" || (defeater.state === "answering" && (defeater.decision !== null || answeredByClaim.has(keyOf(claim, defeater.id))));
  const acceptedNow = (id: string) => {
    const beneath = beneathOf.get(id);
    return (
      beneath !== undefined &&
      final.get(id)!.verdict === "supported" &&
      beneath.every((claim) => (defeaters.get(claim) ?? []).every((defeater) => answeredNow(claim, defeater))) &&
      beneath.every((claim) => (sentences.get(claim) ?? []).every((sentence) => sentence.status === "verified")) &&
      beneath.every((claim) => !wrongNumbers.has(claim))
    );
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const { claim, defeater } of answering) {
      if (answeredByClaim.has(keyOf(claim, defeater.id)) || !acceptedNow(defeater.answeredBy)) continue;
      answeredByClaim.add(keyOf(claim, defeater.id));
      changed = true;
    }
  }

  const unansweredState = (defeater: AnsweringDefeater) => (defeater.response === null ? "open" : "responded");
  const failing = answering.filter(({ claim, defeater }) => !answeredNow(claim, defeater));
  const failingOn = (claims: readonly string[]) => failing.filter((held) => claims.includes(held.claim));

  const cycleThrough = (start: Answering): Answering[] | null => {
    const cameFrom = new Map<Answering, Answering>();
    const queue = [start];
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      for (const next of failingOn(beneathOf.get(at.defeater.answeredBy) ?? [])) {
        if (next.claim === start.claim && next.defeater.id === start.defeater.id) {
          const path = [at];
          for (let back = cameFrom.get(at); back !== undefined; back = cameFrom.get(back)) path.unshift(back);
          return path;
        }
        if (cameFrom.has(next)) continue;
        cameFrom.set(next, at);
        queue.push(next);
      }
    }
    return null;
  };

  const keyOfAnswering = (held: Answering) => keyOf(held.claim, held.defeater.id);
  /** Each failing answering defeater `start` reaches through the claims they wait on, with the path to it, nearest first. */
  const reached = new Map<string, Map<string, Answering[]>>();
  const reachedFrom = (start: Answering): Map<string, Answering[]> => {
    const known = reached.get(keyOfAnswering(start));
    if (known !== undefined) return known;
    const paths = new Map([[keyOfAnswering(start), [start]]]);
    const queue = [start];
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      for (const next of failingOn(beneathOf.get(at.defeater.answeredBy) ?? [])) {
        if (paths.has(keyOfAnswering(next))) continue;
        paths.set(keyOfAnswering(next), [...paths.get(keyOfAnswering(at))!, next]);
        queue.push(next);
      }
    }
    reached.set(keyOfAnswering(start), paths);
    return paths;
  };

  /** Why a claim is not accepted, in one step, leaving out the answering defeaters in `excluded`; null when nothing else keeps it. */
  const causeOf = (id: string, excluded: ReadonlySet<string>): string | null => {
    const beneath = beneathOf.get(id);
    if (beneath === undefined) return "it has no verdict";
    const verdict = final.get(id)!.verdict;
    if (verdict !== "supported") return `it is ${verdict}`;
    const sorted = [...beneath].sort(compareText);
    for (const claim of sorted) {
      const blocking = [...(defeaters.get(claim) ?? [])]
        .sort((a, b) => compareText(a.id, b.id))
        .find((defeater) => !answeredNow(claim, defeater) && !excluded.has(keyOf(claim, defeater.id)));
      if (blocking !== undefined) return `the defeater ${blocking.id} on the claim ${claim} is ${blocking.state === "answering" ? unansweredState(blocking) : blocking.state}`;
    }
    for (const claim of sorted) {
      const unverified = [...(sentences.get(claim) ?? [])].sort((a, b) => a.line - b.line || compareText(a.text, b.text)).find((sentence) => sentence.status !== "verified");
      if (unverified !== undefined) return `the sentence on line ${unverified.line}, tagged with the claim ${claim}, is not verified (${unverified.status})`;
    }
    for (const claim of sorted) {
      const wrong = [...(wrongNumbers.get(claim) ?? [])].sort(wrongNumberOrder)[0];
      if (wrong !== undefined) return `the sentence on line ${wrong.line}, tagged with the claim ${claim}, writes ${wrong.text}, but ${wrong.operand} is ${wrong.value}`;
    }
    return null;
  };

  /**
   * Why the claim a defeater in a cycle waits on is not accepted: the first claim of the cycle, nearest first, that
   * fails for a cause of its own, refuted, untested, a defeater outside the cycle, a sentence not verified or a
   * number written wrong; the cycle only when nothing else keeps its claims unaccepted.
   */
  const cycleCause = (start: Answering, cycle: readonly Answering[]): string => {
    const members = [...reachedFrom(start).values()].filter((path) => reachedFrom(path[path.length - 1]!).has(keyOfAnswering(start)));
    const inCycle = new Set(members.map((path) => keyOfAnswering(path[path.length - 1]!)));
    for (const path of members) {
      const waitedOn = path[path.length - 1]!.defeater.answeredBy;
      const cause = causeOf(waitedOn, inCycle);
      if (cause === null) continue;
      if (path.length === 1) return cause;
      const through = path.slice(1).map((held) => `${held.defeater.id} on ${held.claim} answered by ${held.defeater.answeredBy}`);
      return `it waits on the claim ${waitedOn} through ${through.join(", ")}, and ${waitedOn} is not accepted: ${cause}`;
    }
    return `the answering claims form a cycle: ${cycle.map((held) => `${held.defeater.id} on ${held.claim} answered by ${held.defeater.answeredBy}`).join(", ")}`;
  };

  const settled = (claim: string, defeater: DefeaterInput): DefeaterStatus => {
    if (defeater.state !== "answering") return defeater;
    const answeredBy = answeredByClaim.has(keyOf(claim, defeater.id)) ? defeater.answeredBy : null;
    if (answeredBy !== null || defeater.decision !== null) return { id: defeater.id, state: "answered", answeredBy, decision: defeater.decision };
    const cycle = cycleThrough({ claim, defeater });
    const cause = cycle === null ? (causeOf(defeater.answeredBy, new Set()) ?? "it is accepted") : cycleCause({ claim, defeater }, cycle);
    return { id: defeater.id, state: unansweredState(defeater), reason: `the defeater ${defeater.id} is answered by the claim ${defeater.answeredBy}, which is not accepted: ${cause}`, response: defeater.response };
  };
  const settledDefeaters = new Map([...defeaters].map(([claim, list]) => [claim, list.map((defeater) => settled(claim, defeater))]));

  return [...final].map(([id, { verdict, chain }]) => {
    const beneath = beneathOf.get(id)!;
    const unansweredDefeaters = beneath
      .flatMap((claim) =>
        (settledDefeaters.get(claim) ?? []).flatMap((defeater) => (defeater.state === "answered" ? [] : [{ id: defeater.id, claim, state: defeater.state, reason: defeater.reason, response: defeater.response }])),
      )
      .sort((a, b) => compareText(a.claim, b.claim) || compareText(a.id, b.id));
    const answeredDefeaters = (settledDefeaters.get(id) ?? [])
      .flatMap((defeater) => (defeater.state === "answered" ? [{ id: defeater.id, answeredBy: defeater.answeredBy, decision: defeater.decision }] : []))
      .sort((a, b) => compareText(a.id, b.id));
    const sentencesNotVerified = beneath
      .flatMap((claim) => (sentences.get(claim) ?? []).flatMap((sentence) => (sentence.status === "verified" ? [] : [{ claim, line: sentence.line, text: sentence.text, status: sentence.status, reason: sentence.reason }])))
      .sort((a, b) => compareText(a.claim, b.claim) || a.line - b.line || compareText(a.text, b.text));
    const wrong = beneath
      .flatMap((claim) => (wrongNumbers.get(claim) ?? []).map((number) => ({ claim, ...number })))
      .sort((a, b) => compareText(a.claim, b.claim) || wrongNumberOrder(a, b));
    const accepted = verdict === "supported" && unansweredDefeaters.length === 0 && sentencesNotVerified.length === 0 && wrong.length === 0;
    return { id, verdict, accepted, chain, unansweredDefeaters, answeredDefeaters, sentencesNotVerified, wrongNumbers: wrong };
  });
}

/** A claim and every claim beneath it through its sub-claims, without looping on a cycle. */
function claimAndBeneath(id: string, subClaims: ReadonlyMap<string, readonly string[]>): string[] {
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
}
