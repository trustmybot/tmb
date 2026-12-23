// Each tagged sentence's status: verified by a person's confirmation of its exact text, a mismatch when a
// heuristic fires on a negation, the claim's subject or its scope, else unverified; only a claim whose
// sentences, and those of the claims beneath it, are all verified is accepted, and no verdict changes.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { evaluateClaims, negationWords, reviewSentences, reviewStructure, type StructuralReview } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const DATA = new Map([["data/rates.csv", ["model,rate", "opus,0.7134", "haiku,0.74", "sonnet,0.80"].join("\n")]]);
const rate = (id: string, label: string) => ({ id, label, query: { file: "data/rates.csv", where: { model: id }, column: "rate", aggregate: "value" } });
const EVIDENCE = [rate("opus", "Opus"), rate("haiku", "Haiku"), rate("sonnet", "Sonnet")];
const ON = "2026-12-13";
const confirmation = (sentence: string) => ({ sentence, by: "the Human", on: ON });

type Entry = Record<string, unknown>;
const claim = (id: string, fields: Entry = {}): Entry => ({ id, kind: "finding", scope: "at high effort", parents: [], evidence: [], predicate: { op: "less_than", operands: ["opus", "haiku"] }, ...fields });

function built(lines: string[], claims: Entry[]): Extract<StructuralReview, { ok: true }> {
  const review = reviewStructure(["# Results", "", ...lines].join("\n"), { claims, evidence: EVIDENCE });
  if (!review.ok) throw new Error(`parse failed: ${review.error.reason}`);
  return review;
}

const statusesOf = (review: Extract<StructuralReview, { ok: true }>) => reviewSentences(review.registry, review.document).sentences.map(({ claim, line, status }) => ({ claim, line, status }));

describe("acceptance waits for every tagged sentence to be verified", () => {
  const TOP = "Opus was lower than Sonnet. <!-- claim: top -->";
  const SUB = "Opus was lower than Haiku. <!-- claim: sub -->";
  const claims = (confirmed: { top?: string[]; sub?: string[] }) => [
    claim("top", { predicate: { op: "less_than", operands: ["opus", "sonnet"] }, ...(confirmed.top ? { confirmed: confirmed.top.map(confirmation) } : {}) }),
    claim("sub", { parents: ["top"], ...(confirmed.sub ? { confirmed: confirmed.sub.map(confirmation) } : {}) }),
  ];
  const outcomes = (review: Extract<StructuralReview, { ok: true }>) => evaluateClaims(review, DATA).propagation.map(({ id, verdict, accepted }) => ({ id, verdict, accepted }));

  test("a supported claim with an unconfirmed sentence is unverified and not accepted, and so is every claim resting on it", () => {
    const review = built([TOP, SUB], claims({ top: ["Opus was lower than Sonnet."] }));
    expect(statusesOf(review)).toEqual([
      { claim: "sub", line: 4, status: "unverified" },
      { claim: "top", line: 3, status: "verified" },
    ]);
    const evaluation = evaluateClaims(review, DATA);
    expect(outcomes(review)).toEqual([
      { id: "sub", verdict: "supported", accepted: false },
      { id: "top", verdict: "supported", accepted: false },
    ]);
    expect(evaluation.propagation.find((verdict) => verdict.id === "top")!.sentencesNotVerified).toEqual([
      { claim: "sub", line: 4, text: "Opus was lower than Haiku.", status: "unverified", reason: "no person has confirmed it and no heuristic fires: a person confirms it in the claim's confirmed list" },
    ]);
    expect(evaluation.findings).toEqual([]);
  });

  test("with every sentence confirmed, each claim is accepted", () => {
    const review = built([TOP, SUB], claims({ top: ["Opus was lower than Sonnet."], sub: ["Opus was lower than Haiku."] }));
    expect(outcomes(review)).toEqual([
      { id: "sub", verdict: "supported", accepted: true },
      { id: "top", verdict: "supported", accepted: true },
    ]);
  });

  test("a status changes no verdict: an unverified refuted claim stays refuted, and one sentence of two unconfirmed blocks acceptance", () => {
    const refuted = built(["Haiku was lower than Opus. <!-- claim: wrong -->"], [claim("wrong", { predicate: { op: "less_than", operands: ["haiku", "opus"] } })]);
    expect(outcomes(refuted)).toEqual([{ id: "wrong", verdict: "refuted", accepted: false }]);
    const twice = built([SUB, "Again, Opus was lower than Haiku. <!-- claim: sub -->"], [claim("sub", { confirmed: [confirmation("Opus was lower than Haiku.")] })]);
    expect(statusesOf(twice).map(({ status }) => status)).toEqual(["verified", "unverified"]);
    expect(outcomes(twice)).toEqual([{ id: "sub", verdict: "supported", accepted: false }]);
  });
});

describe("the mismatch heuristics", () => {
  const mismatchFindings = (lines: string[], claims: Entry[]) => evaluateClaims(built(lines, claims), DATA).findings.filter((finding) => finding.type === "sentence_mismatch");

  test("a negation word, from the fixed list or ending in n't, is a mismatch finding naming the claim, the line and the word", () => {
    const findings = mismatchFindings(["Opus was not lower than Haiku. <!-- claim: neg -->", "Opus wasn't lower than Haiku. <!-- claim: contracted -->"], [claim("neg"), claim("contracted")]);
    expect(findings).toEqual([
      { type: "sentence_mismatch", subject: "contracted", detail: 'negation: the sentence on line 4, tagged with the claim contracted, holds the negation word "wasn\'t"', sites: [4] },
      { type: "sentence_mismatch", subject: "neg", detail: 'negation: the sentence on line 3, tagged with the claim neg, holds the negation word "not"', sites: [3] },
    ]);
    expect(negationWords("Neither Opus nor Haiku, without a doubt, cannot and never did; it’s no doubt they don’t.")).toEqual(["neither", "nor", "without", "cannot", "never", "no", "don’t"]);
    expect(negationWords("Opus noted a notable nonzero rate.")).toEqual([]);
  });

  test("a sentence lacking the subject's label, or naming another operand before the claim word and the subject only after it, is a mismatch", () => {
    const findings = mismatchFindings(
      ["Haiku had a higher rate. <!-- claim: absent -->", "Haiku was higher than opus. <!-- claim: swapped -->", "Opus was lower than Haiku. <!-- claim: right -->"],
      [claim("absent"), claim("swapped", { predicate: { op: "less_than", operands: ["opus", "haiku"] } }), claim("right")],
    );
    expect(findings.map(({ subject, detail, sites }) => ({ subject, detail, sites }))).toEqual([
      { subject: "absent", detail: 'subject: the sentence on line 3, tagged with the claim absent, does not name the claim\'s subject "Opus"', sites: [3] },
    ]);
    const swapped = mismatchFindings(["Haiku was lower than Opus here. <!-- claim: swapped -->"], [claim("swapped")]);
    expect(swapped.map(({ detail }) => detail)).toEqual(['subject: the sentence on line 3, tagged with the claim swapped, names "Haiku" before the claim word "lower" and the claim\'s subject "Opus" only after it']);
  });

  test("the subject heuristic reads the first operand of lowest_of and highest_of, and skips other operators and an unlabelled subject", () => {
    const lowest = { predicate: { op: "lowest_of", operands: ["opus", "haiku", "sonnet"] } };
    expect(mismatchFindings(["Sonnet and Haiku trailed; the lowest was Opus. <!-- claim: low -->"], [claim("low", lowest)]).map(({ detail }) => detail)).toEqual([
      'subject: the sentence on line 3, tagged with the claim low, names "Sonnet" before the claim word "lowest" and the claim\'s subject "Opus" only after it',
    ]);
    expect(mismatchFindings(["The rate stayed in its band. <!-- claim: band -->"], [claim("band", { predicate: { op: "within", operands: ["opus"], lower: 0.7, upper: 0.72 } })])).toEqual([]);
  });

  test("a claim's scopeWords must each be in its sentences, as whole words with case ignored", () => {
    const findings = mismatchFindings(["Opus was lower than Haiku at High Effort. <!-- claim: scoped -->", "Opus was lower than Haiku on easy tasks. <!-- claim: unscoped -->"], [
      claim("scoped", { scopeWords: ["high effort"] }),
      claim("unscoped", { scopeWords: ["high effort", "tasks"] }),
    ]);
    expect(findings.map(({ subject, detail }) => ({ subject, detail }))).toEqual([{ subject: "unscoped", detail: 'scope: the sentence on line 4, tagged with the claim unscoped, lacks the scope word "high effort"' }]);
  });

  test("a mismatched sentence keeps its claim unaccepted and gives its reason", () => {
    const review = built(["Opus was not lower than Haiku. <!-- claim: neg -->"], [claim("neg")]);
    expect(reviewSentences(review.registry, review.document).sentences).toEqual([
      { claim: "neg", line: 3, text: "Opus was not lower than Haiku.", status: "mismatch", reason: 'holds the negation word "not"', mismatches: [{ heuristic: "negation", word: "not", reason: 'holds the negation word "not"' }] },
    ]);
    expect(evaluateClaims(review, DATA).propagation[0]).toMatchObject({ verdict: "supported", accepted: false });
  });
});

describe("confirmations", () => {
  test("a confirmed sentence is verified even when a heuristic would fire, and whitespace differences still match", () => {
    const review = built(["Opus was not lower than Haiku. <!-- claim: neg -->"], [claim("neg", { scopeWords: ["tasks"], confirmed: [confirmation("  Opus was   not lower than Haiku. ")] })]);
    expect(reviewSentences(review.registry, review.document).sentences).toEqual([{ claim: "neg", line: 3, text: "Opus was not lower than Haiku.", status: "verified", reason: `confirmed by the Human on ${ON}`, mismatches: [] }]);
    const evaluation = evaluateClaims(review, DATA);
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.propagation[0]).toMatchObject({ verdict: "supported", accepted: true });
  });

  test("editing a confirmed sentence makes its confirmation lapse, and the old confirmation is reported as stale", () => {
    const review = built(["Opus was lower than Haiku overall. <!-- claim: edited -->"], [claim("edited", { confirmed: [confirmation("Opus was lower than Haiku.")] })]);
    const sentences = reviewSentences(review.registry, review.document);
    expect(sentences.sentences.map(({ status }) => status)).toEqual(["unverified"]);
    expect(sentences.stale).toEqual([{ claim: "edited", sentence: "Opus was lower than Haiku.", by: "the Human", on: ON }]);
    expect(evaluateClaims(review, DATA).propagation[0]).toMatchObject({ verdict: "supported", accepted: false });
  });

  test("a malformed confirmed or scopeWords is a registry defect that leaves its claim untested", () => {
    const review = built(
      ["Opus was lower than Haiku. <!-- claim: no_date -->", "Opus was lower than Haiku again. <!-- claim: blank_by -->", "Opus was lower than Haiku twice. <!-- claim: bad_scope -->", "Opus was lower than Haiku thrice. <!-- claim: not_list -->"],
      [
        claim("no_date", { confirmed: [{ sentence: "Opus was lower than Haiku.", by: "the Human", on: "today" }] }),
        claim("blank_by", { confirmed: [{ sentence: "Opus was lower than Haiku again.", by: " ", on: ON }] }),
        claim("bad_scope", { scopeWords: ["high", ""] }),
        claim("not_list", { confirmed: "yes" }),
      ],
    );
    expect(review.findings.map(({ type, subject, detail }) => ({ type, subject, detail }))).toEqual([
      { type: "invalid_registry", subject: "bad_scope", detail: 'the claim bad_scope: scopeWords must be a list of non-blank words, got ["high",""]' },
      { type: "invalid_registry", subject: "blank_by", detail: "the claim blank_by: confirmed[0] needs sentence, by, on, each non-blank text; by is missing or blank" },
      { type: "invalid_registry", subject: "no_date", detail: 'the claim no_date: confirmed[0].on must be an ISO date such as 2026-12-13, got "today"' },
      { type: "invalid_registry", subject: "not_list", detail: 'the claim not_list: confirmed must be a list of objects with sentence, by, on, each non-blank text, got "yes"' },
    ]);
    expect(evaluateClaims(review, DATA).propagation.map(({ verdict }) => verdict)).toEqual(["untested", "untested", "untested", "untested"]);
  });
});
