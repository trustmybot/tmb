// The semantic layer end to end: each claim-language operator decided on CSV data, the word table and
// the numbers checked against the data at their written precision, verdicts propagated up the
// argument graph, and the same bytes for the same input.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ClaimEvaluation, evaluateClaims, propagateVerdicts, reviewStructure, type StructuralReview } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const RATES = ["model,effort,rate", "opus,low,0.7034", "opus,high,0.7134", "haiku,high,0.74", "sonnet,high,0.80", "gpt,high,0.715", "drop,high,-0.715"].join("\n");
const DATA = new Map([["data/rates.csv", RATES]]);

const rate = (id: string, model: string, effort: string, label?: string) => ({ id, ...(label ? { label } : {}), query: { file: "data/rates.csv", where: { model, effort }, column: "rate", aggregate: "value" } });
type Entry = Record<string, unknown>;

const EVIDENCE: Entry[] = [rate("opus_low", "opus", "low"), rate("opus", "opus", "high", "Opus"), rate("haiku", "haiku", "high", "Haiku"), rate("sonnet", "sonnet", "high", "Sonnet"), rate("gpt", "gpt", "high", "GPT"), rate("drop", "drop", "high", "Drop")];
/** The evidence with opus_low labelled too, for tests whose sentences name no number and that are about something else than labels. */
const LABELLED_EVIDENCE: Entry[] = EVIDENCE.map((entry) => (entry.id === "opus_low" ? { ...entry, label: "Opus at low effort" } : entry));

type Claim = { id: string; text?: string; fields?: Record<string, unknown> };

const confirmedAs = (sentence: string) => [{ sentence, by: "the Human", on: "2026-12-13" }];

/** Each claim's sentence is confirmed, so it is verified, unless the claim's fields give their own confirmed list. */
function paper(claims: Claim[], extra: Entry = {}): { markdown: string; registry: { claims: Entry[]; evidence: Entry[] } } {
  const markdown = ["# Results", "", ...claims.map((claim) => `${claim.text ?? "It holds."} <!-- claim: ${claim.id} -->`)].join("\n");
  const registry = {
    claims: claims.map((claim) => ({ id: claim.id, kind: "finding", scope: "at high effort", parents: [], evidence: [], confirmed: confirmedAs(claim.text ?? "It holds."), ...claim.fields })),
    evidence: EVIDENCE,
    ...extra,
  };
  return { markdown, registry };
}

function built(markdown: string, registry: unknown): Extract<StructuralReview, { ok: true }> {
  const review = reviewStructure(markdown, registry);
  if (!review.ok) throw new Error(`parse failed: ${review.error.reason}`);
  return review;
}

function evaluate(claims: Claim[], extra: Record<string, unknown> = {}, data: ReadonlyMap<string, string> = DATA): ClaimEvaluation {
  const { markdown, registry } = paper(claims, extra);
  return evaluateClaims(built(markdown, registry), data);
}

/** The same paper evaluated with the registry's claims and defeaters listed in reverse. */
function evaluateReversed(claims: Claim[], extra: { defeaters: Entry[] }): ClaimEvaluation {
  const { markdown, registry } = paper(claims, extra);
  return evaluateClaims(built(markdown, { ...registry, claims: [...registry.claims].reverse(), defeaters: [...extra.defeaters].reverse() }), DATA);
}

const predicate = (op: string, operands: string[], bounds: Record<string, unknown> = {}) => ({ predicate: { op, operands, ...bounds } });
const verdictOf = (evaluation: ClaimEvaluation, id: string) => evaluation.verdicts.find((verdict) => verdict.id === id);
const findingsOf = (evaluation: ClaimEvaluation) => evaluation.findings.map(({ type, subject, sites }) => ({ type, subject, sites }));

describe("the claim language", () => {
  const cases: [string, Claim, Claim][] = [
    ["equals with a tolerance", { id: "yes", fields: predicate("equals", ["opus", "haiku"], { tolerance: 0.03 }) }, { id: "no", fields: predicate("equals", ["opus", "haiku"], { tolerance: 0.01 }) }],
    ["less_than", { id: "yes", fields: predicate("less_than", ["opus", "haiku"]) }, { id: "no", fields: predicate("less_than", ["haiku", "opus"]) }],
    ["greater_than", { id: "yes", fields: predicate("greater_than", ["sonnet", "opus"]) }, { id: "no", fields: predicate("greater_than", ["opus", "sonnet"]) }],
    ["lowest_of", { id: "yes", fields: predicate("lowest_of", ["opus", "haiku", "sonnet"]) }, { id: "no", fields: predicate("lowest_of", ["haiku", "opus", "sonnet"]) }],
    ["highest_of", { id: "yes", fields: predicate("highest_of", ["sonnet", "opus", "haiku"]) }, { id: "no", fields: predicate("highest_of", ["haiku", "opus", "sonnet"]) }],
    ["within", { id: "yes", fields: predicate("within", ["opus"], { lower: 0.7, upper: 0.7134 }) }, { id: "no", fields: predicate("within", ["opus"], { lower: 0.72, upper: 0.8 }) }],
    [
      "changes_by_at_most",
      { id: "yes", fields: predicate("changes_by_at_most", ["opus_low", "opus"], { threshold: 0.01, reason: "below the sampling error of 300 runs" }) },
      { id: "no", fields: predicate("changes_by_at_most", ["opus_low", "opus"], { threshold: 0.005, reason: "half the sampling error" }) },
    ],
  ];
  for (const [name, supported, refuted] of cases) {
    test(`${name} decides supported and refuted on the data`, () => {
      const evaluation = evaluate([supported, refuted], { evidence: LABELLED_EVIDENCE });
      expect(evaluation.findings).toEqual([]);
      expect(evaluation.verdicts.map(({ id, verdict }) => ({ id, verdict }))).toEqual([
        { id: "no", verdict: "refuted" },
        { id: "yes", verdict: "supported" },
      ]);
    });
  }

  test("names the failing operands in a refuted verdict's reason", () => {
    const evaluation = evaluate([{ id: "low", fields: predicate("lowest_of", ["haiku", "opus", "sonnet"]) }]);
    expect(verdictOf(evaluation, "low")).toEqual({ id: "low", verdict: "refuted", reasons: ["haiku = 0.74 is not the lowest: opus = 0.7134"] });
  });

  test("equals with no tolerance compares at the precision its sentence writes, and exactly when it writes none", () => {
    const evaluation = evaluate([
      { id: "written", text: "Opus and Haiku both reached 0.7.", fields: predicate("equals", ["opus", "haiku"]) },
      { id: "unwritten", fields: predicate("equals", ["opus", "haiku"]) },
    ]);
    expect(verdictOf(evaluation, "written")).toMatchObject({ verdict: "supported", reasons: ["opus = 0.7134 and haiku = 0.74 are equal at 1 decimal places"] });
    expect(verdictOf(evaluation, "unwritten")).toMatchObject({ verdict: "refuted", reasons: ["opus = 0.7134 and haiku = 0.74 are not equal exactly"] });
  });

  test("a threshold without a written reason is a registry defect and leaves its claim untested", () => {
    const evaluation = evaluate([{ id: "flat", fields: predicate("changes_by_at_most", ["opus_low", "opus"], { threshold: 0.01 }) }]);
    expect(findingsOf(evaluation)).toEqual([{ type: "threshold_without_reason", subject: "flat", sites: [] }]);
    expect(verdictOf(evaluation, "flat")).toMatchObject({ verdict: "untested", reasons: [expect.stringContaining("has no written reason")] });
  });

  test("a malformed predicate is an invalid_predicate finding: an unknown op, a wrong arity, an operand naming no evidence, bad bounds", () => {
    const evaluation = evaluate([
      { id: "a", fields: predicate("about", ["opus", "haiku"]) },
      { id: "b", fields: predicate("less_than", ["opus"]) },
      { id: "c", fields: predicate("less_than", ["opus", "ghost"]) },
      { id: "d", fields: predicate("within", ["opus"], { lower: 0.9, upper: 0.1 }) },
      { id: "e", fields: predicate("lowest_of", ["opus"]) },
    ]);
    expect(findingsOf(evaluation)).toEqual(["a", "b", "c", "d", "e"].map((subject) => ({ type: "invalid_predicate", subject, sites: [] })));
    expect(evaluation.findings.find((finding) => finding.subject === "e")!.detail).toBe("the claim e: lowest_of takes at least 2 operands, got 1");
    expect(evaluation.verdicts.every((verdict) => verdict.verdict === "untested")).toBe(true);
  });

  test("a within whose bounds are equal is an invalid_predicate, inside for_all too, so its claim is untested with the fix in the reason", () => {
    const equal = { op: "within", operands: ["opus"], lower: 0.7134, upper: 0.7134 };
    const evaluation = evaluate([
      { id: "copied", fields: { predicate: equal } },
      { id: "grouped", fields: { predicate: { op: "for_all", over: { column: "model" }, predicate: equal } } },
    ]);
    const fix =
      "within with lower and upper both 0.7134 restates a number as bounds, so it holds whatever the sentence says: bound the value by what is known from outside the paper, such as a rate within 0 and 1 or a pre-registered limit, and give its evidence a label so the written number is checked";
    expect(findingsOf(evaluation)).toEqual(["copied", "grouped"].map((subject) => ({ type: "invalid_predicate", subject, sites: [] })));
    expect(verdictOf(evaluation, "copied")).toMatchObject({ verdict: "untested", reasons: [fix] });
    expect(verdictOf(evaluation, "grouped")).toMatchObject({ verdict: "untested", reasons: [`the inner predicate of for_all: ${fix}`] });
  });
});

describe("verdicts that are untested", () => {
  test("a claim with no predicate, an unresolved operand, or left out by the structural layer, each with its reason", () => {
    const { markdown, registry } = paper([
      { id: "bare" },
      { id: "missing", fields: predicate("less_than", ["opus", "absent"]) },
      { id: "cited", text: "As shown [9].", fields: predicate("less_than", ["opus", "haiku"]) },
    ]);
    registry.evidence = [...EVIDENCE, { id: "absent", query: { file: "data/gone.csv", where: {}, column: "rate", aggregate: "mean" } }];
    const evaluation = evaluateClaims(built(markdown, registry), DATA);
    expect(evaluation.verdicts).toEqual([
      { id: "bare", verdict: "untested", reasons: ["it has no predicate"] },
      { id: "cited", verdict: "untested", reasons: ["the structural layer left it out of the argument graph: unresolved_citation"] },
      { id: "missing", verdict: "untested", reasons: ["the evidence absent is unresolved: the data file data/gone.csv is missing"] },
    ]);
    expect(evaluation.evidence.find((value) => value.id === "absent")).toEqual({ id: "absent", resolved: false, reason: "the data file data/gone.csv is missing" });
  });
});

describe("the word-to-operator table", () => {
  test("a tagged sentence whose claim word maps to another operator gives word_operator_mismatch on its line", () => {
    const evaluation = evaluate([
      { id: "good", text: "Opus had the lowest rate of the three.", fields: predicate("lowest_of", ["opus", "haiku", "sonnet"]) },
      { id: "bad", text: "Opus had a lower rate than the others.", fields: predicate("lowest_of", ["opus", "haiku", "sonnet"]) },
      { id: "flat", text: "The rate barely changed with effort.", fields: predicate("less_than", ["opus_low", "opus"]) },
    ], { evidence: LABELLED_EVIDENCE });
    expect(evaluation.findings).toEqual([
      { type: "word_operator_mismatch", subject: "Opus had a lower rate than the others.", detail: 'the sentence says "lower", which the word table maps to less_than, but its claim bad is lowest_of', sites: [4] },
      { type: "word_operator_mismatch", subject: "The rate barely changed with effort.", detail: 'the sentence says "barely changed", which the word table maps to changes_by_at_most, but its claim flat is less_than', sites: [5] },
    ]);
  });

  test("a sentence tagged with two claims may use each claim's word", () => {
    const markdown = "Opus was lower than Haiku and the lowest of all. <!-- claim: pair, low -->";
    const registry = {
      claims: [
        { id: "pair", kind: "finding", scope: "all", parents: [], evidence: [], ...predicate("less_than", ["opus", "haiku"]) },
        { id: "low", kind: "finding", scope: "all", parents: [], evidence: [], ...predicate("lowest_of", ["opus", "haiku", "sonnet"]) },
      ],
      evidence: EVIDENCE,
    };
    expect(evaluateClaims(built(markdown, registry), DATA).findings).toEqual([]);
  });
});

describe("the word table by phrase and by clause", () => {
  const wordFindings = (claims: Claim[]) => findingsOf(evaluate(claims)).filter((finding) => finding.type === "word_operator_mismatch");
  const flat = predicate("changes_by_at_most", ["opus_low", "opus"], { threshold: 0.02, reason: "two points is within run-to-run noise" });
  const band = predicate("within", ["opus"], { lower: 0.6, upper: 0.8 });
  const same = predicate("equals", ["opus", "haiku"], { tolerance: 0.03 });

  test("a bound phrase is matched whole, so at most, at least, no more than, no fewer than, no less than and up to raise no mismatch on equals, changes_by_at_most or within", () => {
    expect(
      wordFindings([
        { id: "a", text: "Opus and Haiku differ by at most 1 point.", fields: same },
        { id: "b", text: "The rate moved by no more than 2 points with effort.", fields: flat },
        { id: "c", text: "Opus stayed at least .6 and up to .8.", fields: band },
        { id: "d", text: "Opus kept no fewer than 60 and no less than .6 of its rate.", fields: band },
      ]),
    ).toEqual([]);
  });

  test("a percentage before less, more, lower, higher or fewer is a relative change, and the comparative inside it is not read again alone", () => {
    expect(
      wordFindings([
        { id: "a", text: "Opus cost 20% less at high effort.", fields: band },
        { id: "b", text: "Opus took 20% more effort for a rate that barely changed.", fields: flat },
        { id: "c", text: "Opus was 3.5% lower than Haiku.", fields: predicate("less_than", ["opus", "haiku"]) },
      ]),
    ).toEqual([]);
  });

  test("a relative change still disagrees with an operator it does not state, and lowest on a greater_than claim still raises", () => {
    const evaluation = evaluate([
      { id: "pct", text: "Opus cost 20% less than the rest.", fields: predicate("lowest_of", ["opus", "haiku", "sonnet"]) },
      { id: "up", text: "Sonnet had the lowest cost of all.", fields: predicate("greater_than", ["sonnet", "opus"]) },
    ]);
    expect(evaluation.findings.filter((finding) => finding.type === "word_operator_mismatch")).toEqual([
      { type: "word_operator_mismatch", subject: "Opus cost 20% less than the rest.", detail: 'the sentence says "20% less", which the word table maps to within, changes_by_at_most, less_than or greater_than, but its claim pct is lowest_of', sites: [3] },
      { type: "word_operator_mismatch", subject: "Sonnet had the lowest cost of all.", detail: 'the sentence says "all", which the word table maps to for_all, but its claim up is greater_than', sites: [4] },
      { type: "word_operator_mismatch", subject: "Sonnet had the lowest cost of all.", detail: 'the sentence says "lowest", which the word table maps to lowest_of, but its claim up is greater_than', sites: [4] },
    ]);
  });

  test("a comparative outside a phrase stays as it is, even on a noun the claim is not about", () => {
    expect(wordFindings([{ id: "a", text: "Opus took more effort.", fields: band }]).map(({ subject }) => subject)).toEqual(["Opus took more effort."]);
  });

  const pair = (markdown: string) => {
    const registry = {
      claims: [
        { id: "low", kind: "finding", scope: "all", parents: [], evidence: [], ...predicate("lowest_of", ["opus", "haiku", "sonnet"]) },
        { id: "up", kind: "finding", scope: "all", parents: [], evidence: [], ...predicate("greater_than", ["sonnet", "haiku"]) },
      ],
      evidence: EVIDENCE,
    };
    return evaluateClaims(built(markdown, registry), DATA).findings.filter((finding) => finding.type === "word_operator_mismatch");
  };

  test("a word in one clause is not compared with a claim tagged on another clause of the same sentence", () => {
    expect(pair("Opus had the lowest rate <!-- claim: low -->; Sonnet was higher than Haiku. <!-- claim: up -->")).toEqual([]);
    expect(pair("Opus had the lowest rate <!-- claim: up -->, and Sonnet was higher than Haiku. <!-- claim: low -->")).toEqual([
      {
        type: "word_operator_mismatch",
        subject: "Opus had the lowest rate , and Sonnet was higher than Haiku.",
        detail: 'the sentence says "higher", which the word table maps to greater_than, but its claim low is lowest_of',
        sites: [1],
      },
      {
        type: "word_operator_mismatch",
        subject: "Opus had the lowest rate , and Sonnet was higher than Haiku.",
        detail: 'the sentence says "lowest", which the word table maps to lowest_of, but its claim up is greater_than',
        sites: [1],
      },
    ]);
  });

  test("tags at the end of a sentence bind to every clause before them, as for a sentence of one clause", () => {
    expect(pair("Opus had the lowest rate: Sonnet was higher than Haiku. <!-- claim: low, up -->")).toEqual([]);
  });

  test("a negation in another claim's clause does not flag the sentence for this claim", () => {
    const markdown = "Opus had the lowest rate <!-- claim: low -->; Sonnet was not lower than Haiku. <!-- claim: up -->";
    const registry = {
      claims: [
        { id: "low", kind: "finding", scope: "all", parents: [], evidence: [], ...predicate("lowest_of", ["opus", "haiku", "sonnet"]) },
        { id: "up", kind: "finding", scope: "all", parents: [], evidence: [], ...predicate("greater_than", ["sonnet", "haiku"]) },
      ],
      evidence: EVIDENCE,
    };
    const statuses = evaluateClaims(built(markdown, registry), DATA).sentences.sentences.map(({ claim, status }) => `${claim}:${status}`);
    expect(statuses).toEqual(["low:unverified", "up:mismatch"]);
  });

  test("the no of a bound phrase is no negation", () => {
    const evaluation = evaluate([{ id: "a", text: "Opus kept no more than .8 of its rate.", fields: { ...band, confirmed: [] } }]);
    expect(evaluation.sentences.sentences.map(({ status }) => status)).toEqual(["unverified"]);
  });
});

describe("every number of a tagged sentence is bound", () => {
  const lowest = predicate("lowest_of", ["opus", "haiku", "sonnet"]);
  const unbound = (evaluation: ClaimEvaluation) => evaluation.findings.filter((finding) => finding.type === "unbound_number");

  test("a number that is no labelled operand of the sentence's claims is unbound_number, naming the sentence, its line and the number", () => {
    const text = "Opus had the lowest rate, .71, over 2 + 9 runs.";
    expect(unbound(evaluate([{ id: "low", text, fields: lowest }]))).toEqual([
      { type: "unbound_number", subject: text, detail: "the sentence writes 2, which states no labelled operand of low at the precision written and is in none of their unchecked lists", sites: [3] },
      { type: "unbound_number", subject: text, detail: "the sentence writes 9, which states no labelled operand of low at the precision written and is in none of their unchecked lists", sites: [3] },
    ]);
  });

  test("a number listed in the claim's unchecked is no finding, and one not listed still is", () => {
    const fields = { ...lowest, unchecked: [{ text: "2", reason: "the number of seeds, a design choice" }] };
    expect(unbound(evaluate([{ id: "low", text: "Opus had the lowest rate, .71, over 2 + 9 runs.", fields }])).map(({ detail }) => detail.split(",")[0])).toEqual(["the sentence writes 9"]);
  });

  test("a number equal to an operand with no label is unbound", () => {
    const evaluation = evaluate([{ id: "rise", text: "The rate rose from .70 at low effort to .71 for Opus.", fields: predicate("less_than", ["opus_low", "opus"]) }]);
    expect(unbound(evaluation).map(({ detail }) => detail.split(",")[0])).toEqual(["the sentence writes .70"]);
  });

  test("a number is bound only by the claims of its own clause", () => {
    const markdown = "Opus had the lowest rate, .71 <!-- claim: low -->; Sonnet had .80, above Haiku. <!-- claim: up -->";
    const registry = {
      claims: [
        { id: "low", kind: "finding", scope: "all", parents: [], evidence: [], ...lowest },
        { id: "up", kind: "finding", scope: "all", parents: [], evidence: [], ...predicate("greater_than", ["haiku", "opus"]) },
      ],
      evidence: EVIDENCE,
    };
    expect(unbound(evaluateClaims(built(markdown, registry), DATA)).map(({ detail }) => detail)).toEqual([
      "the sentence writes .80, which states no labelled operand of up at the precision written and is in none of their unchecked lists",
    ]);
  });

  test("numbers of a citation, a table, figure or section reference and a claim tag are not numbers of the sentence", () => {
    expect(unbound(evaluate([{ id: "claim-7", text: "As in [3] and Table 2, Figure 4 and Section 5, Opus was lowest at .71.", fields: lowest }]))).toEqual([]);
  });

  test("the year of an author-year citation is part of the citation, not a number of the sentence", () => {
    for (const text of [
      "As (Lee, 2020) found, Opus was lowest at .71.",
      "As Lee (2020) found, Opus was lowest at .71.",
      "As Lee et al., 2020 found, Opus was lowest at .71.",
      "As Lee and Park (2019, 2021b) found, Opus was lowest at .71.",
      "Opus was lowest at .71 (Lee & Park, 2019; see Kim et al., 2021).",
    ]) {
      expect(unbound(evaluate([{ id: "low", text, fields: lowest }]))).toEqual([]);
    }
  });

  test("a year outside a citation is still a number of the sentence", () => {
    expect(unbound(evaluate([{ id: "low", text: "In 2020, Opus was lowest at .71.", fields: lowest }])).map(({ detail }) => detail.split(",")[0])).toEqual(["the sentence writes 2020"]);
  });

  test("a misstated labelled number is number_mismatch alone, not unbound too", () => {
    expect(findingsOf(evaluate([{ id: "low", text: "Opus had the lowest rate, .68.", fields: lowest }])).map(({ type }) => type)).toEqual(["number_mismatch"]);
  });

  test("a malformed unchecked list is a registry defect that leaves its claim untested", () => {
    for (const unchecked of [{ text: "2" }, [{ text: "2", reason: " " }], [{ text: "", reason: "a year" }], ["2"]]) {
      const evaluation = evaluate([{ id: "low", text: "Opus had the lowest rate.", fields: { ...lowest, unchecked } }]);
      expect(verdictOf(evaluation, "low")?.verdict).toBe("untested");
    }
  });
});

describe("an unlabelled operand of a tagged claim", () => {
  test("is unlabelled_operand once per evidence entry, naming the entry and its claims", () => {
    const evaluation = evaluate([
      { id: "rise", text: "Opus rose with effort.", fields: predicate("less_than", ["opus_low", "opus"]) },
      { id: "fall", text: "Opus rose with effort again.", fields: predicate("greater_than", ["opus", "opus_low"]) },
    ]);
    expect(evaluation.findings.filter((finding) => finding.type === "unlabelled_operand")).toEqual([
      { type: "unlabelled_operand", subject: "opus_low", detail: "the evidence opus_low has no label, but it is an operand of fall, rise, tagged on a sentence: give it a label, the words the paper names it by", sites: [] },
    ]);
  });

  test("an unlabelled entry that no tagged claim names is no finding", () => {
    expect(evaluate([{ id: "low", text: "Opus was lowest.", fields: predicate("lowest_of", ["opus", "haiku"]) }]).findings).toEqual([]);
  });
});

describe("numbers against the data", () => {
  const lowest = predicate("lowest_of", ["opus", "haiku", "sonnet"]);

  test("a labelled number that differs from its operand at the written precision gives number_mismatch: .68 against .71", () => {
    const evaluation = evaluate([{ id: "low", text: "Opus had the lowest rate, .68, of the 3 models.", fields: { ...lowest, unchecked: [{ text: "3", reason: "the number of models compared" }] } }]);
    expect(evaluation.findings).toEqual([{ type: "number_mismatch", subject: ".68 for opus", detail: 'the sentence writes .68 next to "Opus", but opus is 0.7134, written .71 at that precision', sites: [3] }]);
  });

  test("numbers agree at the precision written, percentages against the value times 100, and the matches are recorded", () => {
    const evaluation = evaluate([{ id: "low", text: "Opus had the lowest rate (.71; 71.3% of 120 runs), and Haiku had 74%.", fields: { ...lowest, unchecked: [{ text: "120", reason: "the number of runs, fixed by the design" }] } }]);
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.numbers).toEqual([
      { line: 3, text: ".71", format: "apa_decimal", operands: ["opus"] },
      { line: 3, text: "71.3%", format: "percentage", operands: ["opus"] },
      { line: 3, text: "74%", format: "percentage", operands: ["haiku"] },
    ]);
  });

  test("rounds half away from zero: .715 is written .72, and -.715 is written -.72", () => {
    const evaluation = evaluate([
      { id: "up", text: "GPT reached .72 here.", fields: predicate("greater_than", ["gpt", "opus"]) },
      { id: "down", text: "GPT reached .71 here.", fields: predicate("greater_than", ["gpt", "opus"]) },
      { id: "negative", text: "Drop reached -.72 here.", fields: predicate("less_than", ["drop", "opus"]) },
    ]);
    expect(findingsOf(evaluation)).toEqual([{ type: "number_mismatch", subject: ".71 for gpt", sites: [4] }]);
    expect(evaluation.numbers.map(({ text, operands }) => `${text}:${operands.join()}`)).toEqual([".72:gpt", ".71:opus", "-.72:drop"]);
  });

  test("an unlabelled number listed in unchecked is no finding, and a percentage written beside the wrong label is", () => {
    const evaluation = evaluate([{ id: "low", text: "Across 300 runs, Opus had the lowest rate at 72%.", fields: { ...lowest, unchecked: [{ text: "300", reason: "the number of runs, fixed by the design" }] } }]);
    expect(findingsOf(evaluation)).toEqual([{ type: "number_mismatch", subject: "72% for opus", sites: [3] }]);
    expect(evaluation.findings[0]!.detail).toContain("written 71% at that precision");
  });
});

describe("which operand a written number states", () => {
  const lowest = predicate("lowest_of", ["opus", "haiku", "sonnet"]);
  const mismatchesIn = (text: string) =>
    findingsOf(evaluate([{ id: "low", text, fields: lowest }]))
      .filter(({ type }) => type === "number_mismatch")
      .map(({ subject }) => subject);

  test("a label joined after the number by a preposition is its label: .71 for Opus and .74 for Haiku", () => {
    expect(mismatchesIn("We saw .71 for Opus and .74 for Haiku.")).toEqual([]);
    expect(mismatchesIn("We saw .71 for Opus and .78 for Haiku.")).toEqual([".78 for haiku"]);
    expect(mismatchesIn("We saw .68 for Opus and .74 for Haiku.")).toEqual([".68 for opus"]);
  });

  test("a preposition-joined label wins over a label before the number: an accuracy of .71 for Opus", () => {
    expect(mismatchesIn("Haiku beat an accuracy of .71 for Opus.")).toEqual([]);
    expect(mismatchesIn("Haiku beat an accuracy of .68 for Opus.")).toEqual([".68 for opus"]);
  });

  test("else the nearest label before the number: Opus reached .71", () => {
    expect(mismatchesIn("Opus reached .71.")).toEqual([]);
    expect(mismatchesIn("Opus reached .68.")).toEqual([".68 for opus"]);
  });

  test("else the nearest label after the number with no number between", () => {
    expect(mismatchesIn(".71 was the rate Opus had.")).toEqual([]);
    expect(mismatchesIn(".68 was the rate Opus had.")).toEqual([".68 for opus"]);
  });

  test("a label in another clause is not used", () => {
    expect(mismatchesIn("Opus led; .68 was the floor.")).toEqual([]);
    expect(mismatchesIn("The floor was .68: Opus led.")).toEqual([]);
  });

  test("an appositive number reads as part of the clause before it, never the clause after", () => {
    expect(mismatchesIn("Haiku trailed, and Opus had the lowest rate, .71, of the 3 models.")).toEqual([]);
    expect(mismatchesIn("Haiku trailed, and Opus had the lowest rate, .68, of the 3 models.")).toEqual([".68 for opus"]);
    expect(mismatchesIn("The lowest rate, .68, was Opus's.")).toEqual([]);
  });

  test("a respectively sentence pairs the nth number with the nth label", () => {
    expect(mismatchesIn("Opus and Haiku had .71 and .74, respectively.")).toEqual([]);
    expect(mismatchesIn("Opus and Haiku had .71 and .78, Respectively.")).toEqual([".78 for haiku"]);
  });

  test("a respectively sentence with unequal counts of labels and numbers labels no number", () => {
    expect(mismatchesIn("Opus, Haiku and Sonnet had .68 and .78, respectively.")).toEqual([]);
    expect(mismatchesIn("Opus and Haiku had .68, .78 and .99, respectively.")).toEqual([]);
  });

  test("a number inside a label stays unchecked", () => {
    const evaluation = evaluate([{ id: "low", text: "Opus 4.5 reached .71.", fields: lowest }], { evidence: [...EVIDENCE.filter((entry) => entry.id !== "opus"), rate("opus", "opus", "high", "Opus 4.5")] });
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.numbers.map(({ text }) => text)).toEqual([".71"]);
  });
});

describe("dependency propagation", () => {
  const chain = (leaf: Record<string, unknown>) =>
    evaluate([
      { id: "top", fields: predicate("less_than", ["opus", "sonnet"]) },
      { id: "mid", fields: { parents: ["top"], ...predicate("less_than", ["opus", "haiku"]) } },
      { id: "leaf", fields: { parents: ["mid"], ...leaf } },
      { id: "side", fields: { parents: ["top"], ...predicate("greater_than", ["sonnet", "haiku"]) } },
    ]);

  test("a refuted leaf makes every ancestor untested, naming the sub-claim, with the chain down to the leaf", () => {
    const evaluation = chain(predicate("less_than", ["sonnet", "opus"]));
    expect(evaluation.verdicts.map(({ id, verdict }) => `${id}:${verdict}`)).toEqual(["leaf:refuted", "mid:supported", "side:supported", "top:supported"]);
    const top = evaluation.propagation.find((verdict) => verdict.id === "top")!;
    expect(top).toEqual({
      id: "top",
      verdict: "untested",
      accepted: false,
      chain: [
        { claim: "top", verdict: "untested", reasons: ["the sub-claim mid is untested"] },
        { claim: "mid", verdict: "untested", reasons: ["the sub-claim leaf is refuted"] },
        { claim: "leaf", verdict: "refuted", reasons: ["sonnet = 0.8 is not less than opus = 0.7134"] },
      ],
      unansweredDefeaters: [],
      answeredDefeaters: [],
      sentencesNotVerified: [],
      wrongNumbers: [],
    });
    expect(evaluation.propagation.map(({ id, verdict, accepted }) => `${id}:${verdict}:${accepted}`)).toEqual(["leaf:refuted:false", "mid:untested:false", "side:supported:true", "top:untested:false"]);
  });

  test("an untested leaf makes its ancestors untested too, and a supported leaf leaves them supported", () => {
    expect(chain({}).propagation.map(({ id, verdict }) => `${id}:${verdict}`)).toEqual(["leaf:untested", "mid:untested", "side:supported", "top:untested"]);
    expect(chain(predicate("less_than", ["opus", "sonnet"])).propagation.every((verdict) => verdict.verdict === "supported" && verdict.accepted)).toBe(true);
  });

  test("a sub-claim left out by the structural layer makes its parent untested", () => {
    const { markdown, registry } = paper([{ id: "top", fields: predicate("less_than", ["opus", "sonnet"]) }]);
    registry.claims.push({ id: "ghost", kind: "finding", scope: "all", parents: ["top"], evidence: [] });
    const top = evaluateClaims(built(markdown, registry), DATA).propagation.find((verdict) => verdict.id === "top")!;
    expect(top.verdict).toBe("untested");
    expect(top.chain).toEqual([
      { claim: "top", verdict: "untested", reasons: ["the sub-claim ghost is untested"] },
      { claim: "ghost", verdict: "untested", reasons: ["the structural layer left it out of the argument graph: untagged_claim"] },
    ]);
  });

  const supported = predicate("less_than", ["opus", "sonnet"]);
  const refuted = predicate("less_than", ["sonnet", "opus"]);
  const DECISION = { by: "the Human", on: "2026-12-13", text: "the labels were checked twice" };
  const outcomes = (evaluation: ClaimEvaluation) => evaluation.propagation.map(({ id, verdict, accepted, unansweredDefeaters, answeredDefeaters }) => ({ id, verdict, accepted, unansweredDefeaters, answeredDefeaters }));
  const outcomeOf = (evaluation: ClaimEvaluation, id: string) => outcomes(evaluation).find((outcome) => outcome.id === id)!;

  test("a defeater with answer text alone, such as TODO, is responded: it stays open and blocks acceptance, its text reported", () => {
    const evaluation = evaluate(
      [
        { id: "placeholder", fields: { defeaters: ["blinding"], ...supported } },
        { id: "prose", fields: { defeaters: ["labels"], ...supported } },
        { id: "by_data", fields: { defeaters: ["recheck"], ...supported } },
        { id: "bare", fields: { defeaters: ["warm"], ...supported } },
      ],
      { defeaters: [{ id: "blinding", answer: "TODO" }, { id: "labels", answer: "two raters agreed on every label" }, { id: "recheck", answer: "haiku" }, { id: "warm", answer: "  " }] },
    );
    const responded = (id: string, claim: string, response: string) => ({ id, claim, state: "responded" as const, reason: `the defeater ${id} has a response but no answer: an accepted claim in answeredBy or a recorded decision answers it`, response });
    expect(outcomes(evaluation)).toEqual([
      { id: "bare", verdict: "supported", accepted: false, unansweredDefeaters: [{ id: "warm", claim: "bare", state: "open", reason: "the defeater warm has no answer", response: null }], answeredDefeaters: [] },
      { id: "by_data", verdict: "supported", accepted: false, unansweredDefeaters: [responded("recheck", "by_data", "haiku")], answeredDefeaters: [] },
      { id: "placeholder", verdict: "supported", accepted: false, unansweredDefeaters: [responded("blinding", "placeholder", "TODO")], answeredDefeaters: [] },
      { id: "prose", verdict: "supported", accepted: false, unansweredDefeaters: [responded("labels", "prose", "two raters agreed on every label")], answeredDefeaters: [] },
    ]);
  });

  test("a defeater answered by a supported claim or by a decision with by, on and text lets its claim be accepted", () => {
    const evaluation = evaluate(
      [
        { id: "main", fields: { defeaters: ["labels", "blinding"], ...supported } },
        { id: "check", fields: supported },
      ],
      { defeaters: [{ id: "labels", answeredBy: "check", answer: "see the recheck" }, { id: "blinding", decision: DECISION }] },
    );
    expect(outcomeOf(evaluation, "main")).toEqual({
      id: "main",
      verdict: "supported",
      accepted: true,
      unansweredDefeaters: [],
      answeredDefeaters: [
        { id: "blinding", answeredBy: null, decision: DECISION },
        { id: "labels", answeredBy: "check", decision: null },
      ],
    });
  });

  test("an answeredBy naming a missing, refuted or untested claim, the defeated claim or one resting on it leaves the defeater unanswered, saying which", () => {
    const evaluation = evaluate(
      [
        { id: "top", fields: supported },
        { id: "main", fields: { parents: ["top"], defeaters: ["ghost", "wrong", "unknown", "self", "above"], ...supported } },
        { id: "wrong_claim", fields: refuted },
        { id: "unknown_claim", fields: {} },
      ],
      {
        defeaters: [
          { id: "ghost", answeredBy: "nobody" },
          { id: "wrong", answeredBy: "wrong_claim", answer: "TODO" },
          { id: "unknown", answeredBy: "unknown_claim" },
          { id: "self", answeredBy: "main" },
          { id: "above", answeredBy: "top" },
        ],
      },
    );
    const main = outcomeOf(evaluation, "main");
    expect(main.accepted).toBe(false);
    expect(main.answeredDefeaters).toEqual([]);
    expect(main.unansweredDefeaters.map(({ id, state, reason, response }) => ({ id, state, reason, response }))).toEqual([
      { id: "above", state: "open", reason: "the defeater above is answered by the claim top, which rests on the claim main it sits on", response: null },
      { id: "ghost", state: "open", reason: "the defeater ghost is answered by nobody, which is no registered claim", response: null },
      { id: "self", state: "open", reason: "the defeater self is answered by the claim main it sits on", response: null },
      { id: "unknown", state: "open", reason: "the defeater unknown is answered by the claim unknown_claim, which is not accepted: it is untested", response: null },
      { id: "wrong", state: "responded", reason: "the defeater wrong is answered by the claim wrong_claim, which is not accepted: it is refuted", response: "TODO" },
    ]);
    expect(outcomeOf(evaluation, "top").accepted).toBe(false);
  });

  test("an answeredBy naming a claim whose own verdict holds but whose final verdict is untested does not answer", () => {
    const evaluation = evaluate(
      [
        { id: "main", fields: { defeaters: ["labels"], ...supported } },
        { id: "check", fields: supported },
        { id: "under", fields: { parents: ["check"], ...refuted } },
      ],
      { defeaters: [{ id: "labels", answeredBy: "check" }] },
    );
    expect(outcomeOf(evaluation, "main").unansweredDefeaters).toEqual([{ id: "labels", claim: "main", state: "open", reason: "the defeater labels is answered by the claim check, which is not accepted: it is untested", response: null }]);
  });

  test("a decision with an answeredBy that fails still answers the defeater", () => {
    const evaluation = evaluate([{ id: "main", fields: { defeaters: ["labels"], ...supported } }], { defeaters: [{ id: "labels", answeredBy: "nobody", decision: DECISION }] });
    expect(outcomeOf(evaluation, "main")).toMatchObject({ accepted: true, answeredDefeaters: [{ id: "labels", answeredBy: null, decision: DECISION }] });
  });

  test("an answeredBy naming a supported claim with an open defeater does not answer, and the reason names that claim and its defeater", () => {
    const evaluation = evaluate(
      [
        { id: "main", fields: { defeaters: ["labels"], ...supported } },
        { id: "check", fields: { defeaters: ["doubt"], ...supported } },
      ],
      { defeaters: [{ id: "labels", answeredBy: "check", answer: "see the recheck" }, { id: "doubt" }] },
    );
    expect(outcomeOf(evaluation, "main")).toEqual({
      id: "main",
      verdict: "supported",
      accepted: false,
      unansweredDefeaters: [{ id: "labels", claim: "main", state: "responded", reason: "the defeater labels is answered by the claim check, which is not accepted: the defeater doubt on the claim check is open", response: "see the recheck" }],
      answeredDefeaters: [],
    });
  });

  test("an answeredBy naming a supported claim with an open defeater beneath it does not answer, naming the claim the defeater sits on", () => {
    const evaluation = evaluate(
      [
        { id: "main", fields: { defeaters: ["labels"], ...supported } },
        { id: "check", fields: supported },
        { id: "check_leaf", fields: { parents: ["check"], defeaters: ["doubt"], ...supported } },
      ],
      { defeaters: [{ id: "labels", answeredBy: "check" }, { id: "doubt", answer: "TODO" }] },
    );
    expect(outcomeOf(evaluation, "main").unansweredDefeaters).toEqual([
      { id: "labels", claim: "main", state: "open", reason: "the defeater labels is answered by the claim check, which is not accepted: the defeater doubt on the claim check_leaf is responded", response: null },
    ]);
  });

  test("an answeredBy naming a supported claim with a sentence not verified does not answer, and the reason names the sentence", () => {
    const evaluation = evaluate(
      [
        { id: "main", fields: { defeaters: ["labels"], ...supported } },
        { id: "check", fields: { confirmed: [], ...supported } },
      ],
      { defeaters: [{ id: "labels", answeredBy: "check" }] },
    );
    expect(outcomeOf(evaluation, "main")).toMatchObject({
      accepted: false,
      unansweredDefeaters: [{ id: "labels", claim: "main", state: "open", reason: "the defeater labels is answered by the claim check, which is not accepted: the sentence on line 4, tagged with the claim check, is not verified (mismatch)", response: null }],
    });
  });

  test("an answeredBy naming a claim accepted through its own answered defeaters answers, whatever order the registry lists them in", () => {
    const claims: Claim[] = [
      { id: "main", fields: { defeaters: ["labels"], ...supported } },
      { id: "check", fields: { defeaters: ["doubt"], ...supported } },
      { id: "recheck", fields: { defeaters: ["blinding"], ...supported } },
    ];
    const defeaters = [{ id: "labels", answeredBy: "check" }, { id: "doubt", answeredBy: "recheck" }, { id: "blinding", decision: DECISION }];
    const evaluation = evaluate(claims, { defeaters });
    expect(outcomes(evaluation).map(({ id, accepted }) => ({ id, accepted }))).toEqual([
      { id: "check", accepted: true },
      { id: "main", accepted: true },
      { id: "recheck", accepted: true },
    ]);
    expect(outcomeOf(evaluation, "main").answeredDefeaters).toEqual([{ id: "labels", answeredBy: "check", decision: null }]);
    expect(JSON.stringify(evaluateReversed(claims, { defeaters }))).toBe(JSON.stringify(evaluation));
  });

  test("a decision answers a defeater whose answeredBy claim is not accepted", () => {
    const evaluation = evaluate(
      [
        { id: "main", fields: { defeaters: ["labels"], ...supported } },
        { id: "check", fields: { defeaters: ["doubt"], ...supported } },
      ],
      { defeaters: [{ id: "labels", answeredBy: "check", decision: DECISION }, { id: "doubt" }] },
    );
    expect(outcomeOf(evaluation, "main")).toMatchObject({ accepted: true, answeredDefeaters: [{ id: "labels", answeredBy: null, decision: DECISION }] });
    expect(outcomeOf(evaluation, "check").accepted).toBe(false);
  });

  test("answering claims in a cycle leave each defeater in it unanswered, naming the cycle, the same for any registry order", () => {
    const claims: Claim[] = [
      { id: "a", fields: { defeaters: ["a_doubt"], ...supported } },
      { id: "b", fields: { defeaters: ["b_doubt"], ...supported } },
      { id: "c", fields: supported },
      { id: "c_leaf", fields: { parents: ["c"], defeaters: ["c_doubt"], ...supported } },
      { id: "outside", fields: { defeaters: ["o_doubt"], ...supported } },
    ];
    const defeaters = [
      { id: "a_doubt", answeredBy: "b" },
      { id: "b_doubt", answeredBy: "c" },
      { id: "c_doubt", answeredBy: "a", answer: "see a" },
      { id: "o_doubt", answeredBy: "a" },
    ];
    const evaluation = evaluate(claims, { defeaters });
    const reasonsOf = (id: string) => outcomeOf(evaluation, id).unansweredDefeaters.filter((defeater) => defeater.claim === id || (id === "c" && defeater.claim === "c_leaf")).map(({ id, state, reason }) => ({ id, state, reason }));
    expect(outcomes(evaluation).map(({ id, accepted }) => ({ id, accepted }))).toEqual([
      { id: "a", accepted: false },
      { id: "b", accepted: false },
      { id: "c", accepted: false },
      { id: "c_leaf", accepted: false },
      { id: "outside", accepted: false },
    ]);
    expect(reasonsOf("a")).toEqual([
      { id: "a_doubt", state: "open", reason: "the defeater a_doubt is answered by the claim b, which is not accepted: the answering claims form a cycle: a_doubt on a answered by b, b_doubt on b answered by c, c_doubt on c_leaf answered by a" },
    ]);
    expect(reasonsOf("b")).toEqual([
      { id: "b_doubt", state: "open", reason: "the defeater b_doubt is answered by the claim c, which is not accepted: the answering claims form a cycle: b_doubt on b answered by c, c_doubt on c_leaf answered by a, a_doubt on a answered by b" },
    ]);
    expect(reasonsOf("c")).toEqual([
      { id: "c_doubt", state: "responded", reason: "the defeater c_doubt is answered by the claim a, which is not accepted: the answering claims form a cycle: c_doubt on c_leaf answered by a, a_doubt on a answered by b, b_doubt on b answered by c" },
    ]);
    expect(reasonsOf("outside")).toEqual([{ id: "o_doubt", state: "open", reason: "the defeater o_doubt is answered by the claim a, which is not accepted: the defeater a_doubt on the claim a is open" }]);
    expect(JSON.stringify(evaluateReversed(claims, { defeaters }))).toBe(JSON.stringify(evaluation));
  });

  test("two claims answering each other's defeaters are a cycle", () => {
    const evaluation = evaluate(
      [
        { id: "a", fields: { defeaters: ["a_doubt"], ...supported } },
        { id: "b", fields: { defeaters: ["b_doubt"], ...supported } },
      ],
      { defeaters: [{ id: "a_doubt", answeredBy: "b" }, { id: "b_doubt", answeredBy: "a" }] },
    );
    expect(outcomeOf(evaluation, "a").unansweredDefeaters.map(({ reason }) => reason)).toEqual([
      "the defeater a_doubt is answered by the claim b, which is not accepted: the answering claims form a cycle: a_doubt on a answered by b, b_doubt on b answered by a",
    ]);
  });

  test("in a cycle of answering claims where one is refuted, each reason names the refuted claim, not the cycle", () => {
    const claims: Claim[] = [
      { id: "a", fields: { defeaters: ["a_doubt"], ...refuted } },
      { id: "b", fields: { defeaters: ["b_doubt"], ...supported } },
      { id: "c", fields: { defeaters: ["c_doubt"], ...supported } },
    ];
    const defeaters = [
      { id: "a_doubt", answeredBy: "b" },
      { id: "b_doubt", answeredBy: "c" },
      { id: "c_doubt", answeredBy: "a" },
    ];
    const evaluation = evaluate(claims, { defeaters });
    const reasons = (id: string) => outcomeOf(evaluation, id).unansweredDefeaters.map(({ reason }) => reason);
    expect(reasons("c")).toEqual(["the defeater c_doubt is answered by the claim a, which is not accepted: it is refuted"]);
    expect(reasons("b")).toEqual(["the defeater b_doubt is answered by the claim c, which is not accepted: it waits on the claim a through c_doubt on c answered by a, and a is not accepted: it is refuted"]);
    expect(reasons("a")).toEqual(["the defeater a_doubt is answered by the claim b, which is not accepted: it waits on the claim a through b_doubt on b answered by c, c_doubt on c answered by a, and a is not accepted: it is refuted"]);
    for (const reason of [...reasons("a"), ...reasons("b"), ...reasons("c")]) expect(reason).not.toContain("cycle");
    expect(JSON.stringify(evaluateReversed(claims, { defeaters }))).toBe(JSON.stringify(evaluation));
  });

  test("in a cycle of answering claims where one has an open defeater outside the cycle, each reason names that defeater", () => {
    const evaluation = evaluate(
      [
        { id: "a", fields: { defeaters: ["a_doubt", "a_other"], ...supported } },
        { id: "b", fields: { defeaters: ["b_doubt"], ...supported } },
      ],
      { defeaters: [{ id: "a_doubt", answeredBy: "b" }, { id: "a_other" }, { id: "b_doubt", answeredBy: "a" }] },
    );
    expect(outcomeOf(evaluation, "b").unansweredDefeaters.map(({ reason }) => reason)).toEqual(["the defeater b_doubt is answered by the claim a, which is not accepted: the defeater a_other on the claim a is open"]);
    expect(outcomeOf(evaluation, "a").unansweredDefeaters.find((defeater) => defeater.id === "a_doubt")!.reason).toBe(
      "the defeater a_doubt is answered by the claim b, which is not accepted: it waits on the claim a through b_doubt on b answered by a, and a is not accepted: the defeater a_other on the claim a is open",
    );
  });

  test("a defeater the agent raised propagates like any other: open it blocks acceptance, answered it lets it through", () => {
    const open = evaluate(
      [
        { id: "main", fields: { parents: ["top"], defeaters: ["referent"], ...supported } },
        { id: "top", fields: supported },
      ],
      { defeaters: [{ id: "referent", text: "It is unclear which model 'it' names.", raisedBy: "agent" }] },
    );
    expect(outcomeOf(open, "main")).toMatchObject({ accepted: false, unansweredDefeaters: [{ id: "referent", claim: "main", state: "open", reason: "the defeater referent has no answer" }] });
    expect(outcomeOf(open, "top")).toMatchObject({ accepted: false, unansweredDefeaters: [{ id: "referent", claim: "main" }] });
    const answered = evaluate([{ id: "main", fields: { defeaters: ["referent"], ...supported } }], { defeaters: [{ id: "referent", raisedBy: "agent", decision: DECISION }] });
    expect(outcomeOf(answered, "main")).toMatchObject({ accepted: true, answeredDefeaters: [{ id: "referent", answeredBy: null, decision: DECISION }] });
  });

  test("raisedBy other than agent or author is a registry defect that leaves the claims naming the defeater untested", () => {
    const { markdown, registry } = paper([{ id: "main", fields: { defeaters: ["labels"], ...supported } }], { defeaters: [{ id: "labels", raisedBy: "reviewer" }, { id: "spare", raisedBy: "author" }] });
    const review = built(markdown, registry);
    expect(review.findings.map(({ type, subject, detail }) => ({ type, subject, detail }))).toEqual([{ type: "invalid_registry", subject: "labels", detail: 'the defeater labels: raisedBy must be "agent" or "author", got "reviewer"' }]);
    expect(evaluateClaims(review, DATA).propagation.find((verdict) => verdict.id === "main")).toMatchObject({ verdict: "untested", accepted: false });
  });

  test("a decision missing a field, or with on not an ISO date, is a registry defect that leaves the claims naming it untested", () => {
    const { markdown, registry } = paper([{ id: "main", fields: { defeaters: ["labels"], ...supported } }], { defeaters: [{ id: "labels", decision: { by: "the Human", on: "yesterday", text: "fine" } }] });
    const review = built(markdown, registry);
    expect(review.findings.map(({ type, subject, detail }) => ({ type, subject, detail }))).toEqual([{ type: "invalid_registry", subject: "labels", detail: 'the defeater labels: decision.on must be an ISO date such as 2026-12-13, got "yesterday"' }]);
    expect(evaluateClaims(review, DATA).propagation.find((verdict) => verdict.id === "main")).toMatchObject({ verdict: "untested", accepted: false });
  });

  test("an unanswered defeater beneath a claim at any depth blocks its acceptance and names the claim it sits on", () => {
    const evaluation = evaluate(
      [
        { id: "top", fields: { defeaters: ["labels"], ...supported } },
        { id: "mid", fields: { parents: ["top"], ...supported } },
        { id: "leaf", fields: { parents: ["mid"], defeaters: ["blinding"], ...supported } },
        { id: "calm", fields: supported },
        { id: "calm_leaf", fields: { parents: ["calm"], defeaters: ["labels"], ...supported } },
      ],
      { defeaters: [{ id: "blinding" }, { id: "labels", decision: DECISION }] },
    );
    const blinding = { id: "blinding", claim: "leaf", state: "open" as const, reason: "the defeater blinding has no answer", response: null };
    expect(evaluation.propagation.map(({ id, verdict, accepted, unansweredDefeaters }) => ({ id, verdict, accepted, unansweredDefeaters }))).toEqual([
      { id: "calm", verdict: "supported", accepted: true, unansweredDefeaters: [] },
      { id: "calm_leaf", verdict: "supported", accepted: true, unansweredDefeaters: [] },
      { id: "leaf", verdict: "supported", accepted: false, unansweredDefeaters: [blinding] },
      { id: "mid", verdict: "supported", accepted: false, unansweredDefeaters: [blinding] },
      { id: "top", verdict: "supported", accepted: false, unansweredDefeaters: [blinding] },
    ]);
  });

  test("a claim whose own predicate fails and whose sub-claim fails is untested, its own refuting reasons first in its chain", () => {
    const evaluation = evaluate([
      { id: "top", fields: predicate("less_than", ["sonnet", "opus"]) },
      { id: "sub", fields: { parents: ["top"], ...predicate("less_than", ["haiku", "opus"]) } },
    ]);
    const top = evaluation.propagation.find((verdict) => verdict.id === "top")!;
    expect(top.verdict).toBe("untested");
    expect(top.chain).toEqual([
      { claim: "top", verdict: "untested", reasons: ["sonnet = 0.8 is not less than opus = 0.7134", "the sub-claim sub is refuted"] },
      { claim: "sub", verdict: "refuted", reasons: ["haiku = 0.74 is not less than opus = 0.7134"] },
    ]);
  });

  test("a claim whose own predicate is unreadable and whose sub-claim is refuted reports both in its chain", () => {
    const evaluation = evaluate([
      { id: "top", fields: predicate("about", ["opus", "haiku"]) },
      { id: "sub", fields: { parents: ["top"], ...predicate("less_than", ["haiku", "opus"]) } },
    ]);
    const top = evaluation.propagation.find((verdict) => verdict.id === "top")!;
    expect(top.verdict).toBe("untested");
    expect(top.chain).toEqual([
      { claim: "top", verdict: "untested", reasons: [expect.stringContaining("the predicate's op must be one of"), "the sub-claim sub is refuted"] },
      { claim: "sub", verdict: "refuted", reasons: ["haiku = 0.74 is not less than opus = 0.7134"] },
    ]);
  });

  test("a claim resting on itself through its sub-claims stays untested, and its defeaters are gathered without looping", () => {
    const propagation = propagateVerdicts(
      [
        { id: "a", verdict: "supported", reasons: [] },
        { id: "b", verdict: "supported", reasons: [] },
      ],
      new Map([
        ["a", ["b"]],
        ["b", ["a"]],
      ]),
      new Map([["b", [{ id: "blinding", state: "open" as const, reason: "the defeater blinding has no answer", response: null }]]]),
      new Map(),
    );
    expect(propagation.map(({ id, verdict, accepted, unansweredDefeaters }) => ({ id, verdict, accepted, unansweredDefeaters }))).toEqual([
      { id: "a", verdict: "untested", accepted: false, unansweredDefeaters: [{ id: "blinding", claim: "b", state: "open", reason: "the defeater blinding has no answer", response: null }] },
      { id: "b", verdict: "untested", accepted: false, unansweredDefeaters: [{ id: "blinding", claim: "b", state: "open", reason: "the defeater blinding has no answer", response: null }] },
    ]);
  });
});

describe("evaluateClaims", () => {
  const claims: Claim[] = [
    { id: "top", fields: predicate("less_than", ["opus", "sonnet"]) },
    { id: "low", text: "Opus had a lower rate, .68, than Haiku (.74).", fields: { parents: ["top"], ...predicate("lowest_of", ["opus", "haiku", "sonnet"]) } },
    { id: "flat", fields: { parents: ["top"], ...predicate("changes_by_at_most", ["opus_low", "opus"], { threshold: 0.02 }) } },
  ];

  test("returns the same bytes for the same input, whatever order the registry and the data map list their entries in", () => {
    const { markdown, registry } = paper(claims);
    const first = JSON.stringify(evaluateClaims(built(markdown, registry), DATA));
    const again = JSON.stringify(evaluateClaims(built(markdown, structuredClone(registry)), new Map(DATA)));
    const shuffled = { ...registry, claims: [...registry.claims].reverse(), evidence: [...registry.evidence].reverse() };
    const data = new Map([["data/unused.csv", "a\n1\n"], ...DATA]);
    expect(again).toBe(first);
    expect(JSON.stringify(evaluateClaims(built(markdown, shuffled), data))).toBe(first);
    expect(JSON.parse(first).findings.map((finding: { type: string }) => finding.type)).toEqual(["threshold_without_reason", "word_operator_mismatch", "number_mismatch"]);
  });

  test("calls no model: the paper review's code imports nothing outside its own folder", () => {
    const folder = join(import.meta.dir, "../../../../src/engine/paper");
    const imports = readdirSync(folder)
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) => [...readFileSync(join(folder, file), "utf8").matchAll(/^\s*(?:import|export)[^"']*?from\s+["']([^"']+)["']/gm)].map((match) => match[1]!));
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((specifier) => !specifier.startsWith("./"))).toEqual([]);
  });
});

describe("dates as evidence", () => {
  const LOG = ["event,on", "rule,2026-03-01", "rule,2026-03-04", "score,2026-03-05T08:00:00Z", "score,2026-03-12", "pilot,2026-02-20"].join("\n");
  const DATED = new Map([...DATA, ["data/log.csv", LOG]]);
  const dated = (id: string, event: string, aggregate: string, label?: string) => ({ id, ...(label ? { label } : {}), query: { file: "data/log.csv", where: { event }, column: "on", aggregate } });
  const DATED_EVIDENCE = [...EVIDENCE, dated("last_rule", "rule", "max", "the last rule"), dated("first_score", "score", "min", "the first scoring"), dated("last_score", "score", "max", "the last scoring"), dated("pilot", "pilot", "value", "the pilot")];
  const evaluateDated = (claims: Claim[]) => evaluate(claims, { evidence: DATED_EVIDENCE }, DATED);

  test("before and after decide two dates by instant", () => {
    const evaluation = evaluateDated([
      { id: "fixed", fields: predicate("before", ["last_rule", "first_score"]) },
      { id: "late", fields: predicate("after", ["last_rule", "first_score"]) },
      { id: "ended", fields: predicate("after", ["last_score", "first_score"]) },
    ]);
    expect(evaluation.findings).toEqual([]);
    expect(verdictOf(evaluation, "fixed")).toEqual({ id: "fixed", verdict: "supported", reasons: ["last_rule = 2026-03-04 is before first_score = 2026-03-05T08:00:00Z"] });
    expect(verdictOf(evaluation, "late")).toMatchObject({ verdict: "refuted", reasons: ["last_rule = 2026-03-04 is not after first_score = 2026-03-05T08:00:00Z"] });
    expect(verdictOf(evaluation, "ended")).toMatchObject({ verdict: "supported" });
  });

  test("changes_by_at_most on two dates counts whole days, and equals compares the instant", () => {
    const evaluation = evaluateDated([
      { id: "week", fields: predicate("changes_by_at_most", ["first_score", "last_score"], { threshold: 6, reason: "the Human: scoring took at most a week" }) },
      { id: "days", fields: predicate("changes_by_at_most", ["first_score", "last_score"], { threshold: 5, reason: "the Human: five days" }) },
      { id: "near", fields: predicate("equals", ["last_rule", "first_score"], { tolerance: 1 }) },
    ]);
    expect(verdictOf(evaluation, "week")).toMatchObject({ verdict: "supported", reasons: ["first_score = 2026-03-05T08:00:00Z to last_score = 2026-03-12 changes by 6 whole days, at most the threshold 6"] });
    expect(verdictOf(evaluation, "days")).toMatchObject({ verdict: "refuted" });
    expect(verdictOf(evaluation, "near")).toMatchObject({ verdict: "supported", reasons: ["last_rule = 2026-03-04 and first_score = 2026-03-05T08:00:00Z are 1 whole days apart, within the tolerance 1"] });
  });

  test("equals on the same date written two ways holds", () => {
    const log = "event,on\nrule,2026-03-04\ncopy,2026-03-04T00:00:00+00:00\n";
    const data = new Map([...DATA, ["data/log.csv", log]]);
    const evaluation = evaluate([{ id: "same", fields: predicate("equals", ["a", "b"]) }], { evidence: [dated("a", "rule", "value"), dated("b", "copy", "value")] }, data);
    expect(verdictOf(evaluation, "same")).toMatchObject({ verdict: "supported", reasons: ["a = 2026-03-04 and b = 2026-03-04T00:00:00+00:00 are the same instant"] });
  });

  test("a predicate mixing a date with a number, or a date under a number operator, leaves the claim untested with the reason", () => {
    const evaluation = evaluateDated([
      { id: "mixed", fields: predicate("before", ["last_rule", "opus"]) },
      { id: "mixed_change", fields: predicate("changes_by_at_most", ["last_rule", "opus"], { threshold: 1, reason: "the Human" }) },
      { id: "numbers", fields: predicate("less_than", ["last_rule", "first_score"]) },
    ]);
    expect(verdictOf(evaluation, "mixed")).toEqual({ id: "mixed", verdict: "untested", reasons: ["before compares two dates, but opus = 0.7134 is a number"] });
    expect(verdictOf(evaluation, "mixed_change")).toMatchObject({ verdict: "untested", reasons: ["changes_by_at_most mixes the date last_rule = 2026-03-04 with the number opus = 0.7134"] });
    expect(verdictOf(evaluation, "numbers")).toMatchObject({ verdict: "untested", reasons: [expect.stringContaining("less_than compares numbers, but last_rule = 2026-03-04 is a date")] });
  });

  test("a written date beside a label that differs from its operand at the written precision is a finding; one that agrees is not", () => {
    const fixed = predicate("before", ["last_rule", "first_score"]);
    const evaluation = evaluateDated([
      { id: "iso", text: "The last rule was fixed on 2026-03-02, before the first scoring.", fields: fixed },
      { id: "named", text: "The last rule came on March 4, before the first scoring on 5 March 2026.", fields: fixed },
      { id: "year", text: "The last rule came on March 4, 2025, before the first scoring.", fields: fixed },
    ]);
    expect(findingsOf(evaluation)).toEqual([
      { type: "number_mismatch", subject: "2026-03-02 for last_rule", sites: [3] },
      { type: "number_mismatch", subject: "March 4, 2025 for last_rule", sites: [5] },
    ]);
    expect(evaluation.findings[0]!.detail).toBe('the sentence writes 2026-03-02 next to "the last rule", but last_rule is 2026-03-04, written 2026-03-04 at that precision');
    expect(evaluation.findings[1]!.detail).toContain("written March 4, 2026 at that precision");
    expect(evaluation.numbers.filter((match) => match.line === 4)).toEqual([]);
  });

  test("the word table maps before, earlier, after and later to the date operators", () => {
    const evaluation = evaluateDated([
      { id: "a", text: "The last rule came earlier than the first scoring.", fields: predicate("after", ["last_rule", "first_score"]) },
      { id: "b", text: "The last scoring came later than the first scoring.", fields: predicate("after", ["last_score", "first_score"]) },
      { id: "c", text: "The pilot ran before the last rule.", fields: predicate("before", ["pilot", "last_rule"]) },
    ]);
    expect(findingsOf(evaluation)).toEqual([{ type: "word_operator_mismatch", subject: "The last rule came earlier than the first scoring.", sites: [3] }]);
    expect(evaluation.findings[0]!.detail).toContain('says "earlier", which the word table maps to before');
  });
});

describe("a written number that is not its operand's value", () => {
  const WRONG = "Opus has the lowest rate, .68 for Opus.";
  const claims: Claim[] = [
    { id: "wrong", text: WRONG, fields: predicate("lowest_of", ["opus", "haiku"]) },
    { id: "above", fields: predicate("less_than", ["opus", "sonnet"]) },
    { id: "answered", fields: { ...predicate("less_than", ["opus", "haiku"]), defeaters: ["d1"] } },
  ];
  const extra = { defeaters: [{ id: "d1", text: "The rates may be noise.", answeredBy: "wrong" }] };
  const run = () => {
    const { markdown, registry } = paper(claims, extra);
    (registry.claims[0] as Entry).parents = ["above"];
    return evaluateClaims(built(markdown, registry), DATA);
  };
  const of = (id: string) => run().propagation.find((verdict) => verdict.id === id)!;
  const held = { claim: "wrong", line: 3, text: ".68", operand: "opus", value: 0.7134 };

  test("keeps its claim from being accepted, the verdict staying what the data gives, and says why", () => {
    expect(run().findings.map((finding) => finding.type)).toEqual(["number_mismatch"]);
    expect(of("wrong")).toMatchObject({ verdict: "supported", accepted: false, wrongNumbers: [held] });
  });

  test("keeps a claim resting on it from being accepted", () => {
    expect(of("above")).toMatchObject({ verdict: "supported", accepted: false, wrongNumbers: [held] });
  });

  test("leaves a defeater it is named to answer unanswered", () => {
    expect(of("answered")).toMatchObject({ accepted: false, wrongNumbers: [] });
    expect(of("answered").unansweredDefeaters[0]!.reason).toBe("the defeater d1 is answered by the claim wrong, which is not accepted: the sentence on line 3, tagged with the claim wrong, writes .68, but opus is 0.7134");
  });

  test("an unbound number and a word that does not fit its operator leave their claim accepted", () => {
    const evaluation = evaluate([{ id: "stray", text: "Opus is the highest, in 9000 runs.", fields: predicate("lowest_of", ["opus", "haiku"]) }]);
    expect(evaluation.findings.map((finding) => finding.type).sort()).toEqual(["unbound_number", "word_operator_mismatch"]);
    expect(evaluation.propagation[0]).toMatchObject({ accepted: true, wrongNumbers: [] });
  });
});

describe("a number listed in unchecked states no operand", () => {
  const seeds = [{ text: "3", reason: "the number of seeds, a design choice" }];
  const lower = predicate("less_than", ["opus", "haiku"]);
  const text = "Opus ran 3 seeds and is lower than Haiku.";

  test("its true, confirmed sentence is accepted, and without the entry it is number_mismatch", () => {
    const listed = evaluate([{ id: "low", text, fields: { ...lower, unchecked: seeds } }]);
    expect(listed.findings).toEqual([]);
    expect(listed.numbers).toEqual([]);
    expect(listed.propagation[0]).toMatchObject({ verdict: "supported", accepted: true, wrongNumbers: [] });

    const unlisted = evaluate([{ id: "low", text, fields: lower }]);
    expect(findingsOf(unlisted)).toEqual([{ type: "number_mismatch", subject: "3 for opus", sites: [3] }]);
    expect(unlisted.propagation[0]).toMatchObject({ accepted: false });
  });

  test("a wrong number for a labelled operand that is not listed still denies acceptance, and the listed one keeps its label", () => {
    const evaluation = evaluate([{ id: "low", text: "Opus ran 3 seeds and Haiku reached .68.", fields: { ...lower, unchecked: seeds } }]);
    expect(findingsOf(evaluation)).toEqual([{ type: "number_mismatch", subject: ".68 for haiku", sites: [3] }]);
    expect(evaluation.propagation[0]).toMatchObject({ accepted: false });
  });

  test("it is honoured when another claim of its clause cannot be read", () => {
    const evaluation = evaluate([
      { id: "low", text: "Opus ran 3 seeds and is lower than Haiku. <!-- claim: broken -->", fields: { ...lower, unchecked: seeds } },
      { id: "broken", text: "It holds.", fields: predicate("about", ["opus"]) },
    ]);
    expect(findingsOf(evaluation)).toEqual([{ type: "invalid_predicate", subject: "broken", sites: [] }]);
  });

  test("it sets no equality precision", () => {
    const fields = { ...predicate("equals", ["opus", "haiku"]), unchecked: [{ text: "0.7", reason: "the target set before the runs" }] };
    const evaluation = evaluate([{ id: "same", text: "Against the 0.7 target, Opus and Haiku were equal.", fields }]);
    expect(evaluation.numbers).toEqual([]);
    expect(verdictOf(evaluation, "same")).toMatchObject({ verdict: "refuted", reasons: ["opus = 0.7134 and haiku = 0.74 are not equal exactly"] });
  });

  test("a written date listed there is not checked, and one not listed still is", () => {
    const data = new Map([["data/log.csv", "event,on\nrule,2026-03-04\nscore,2026-03-05\n"]]);
    const dated = (id: string, label: string) => ({ id, label, query: { file: "data/log.csv", where: { event: id }, column: "on", aggregate: "value" } });
    const fields = { ...predicate("before", ["rule", "score"]), unchecked: [{ text: "2026-03-02", reason: "the day of the draft" }] };
    const run = (date: string) => evaluate([{ id: "fixed", text: `The rule of ${date} came before the score.`, fields }], { evidence: [dated("rule", "The rule"), dated("score", "the score")] }, data);
    expect(run("2026-03-02").findings).toEqual([]);
    expect(findingsOf(run("2026-03-01"))).toEqual([{ type: "number_mismatch", subject: "2026-03-01 for rule", sites: [3] }]);
  });
});

describe("the precision a sentence writes an equals to", () => {
  const data = new Map([["data/runs.csv", "model,recall,score\nAlpha,0.62,86.9\nBeta,0.93,87.2\n"]]);
  const held = (column: string) => ["Alpha", "Beta"].map((model) => ({ id: model.toLowerCase(), label: model, query: { file: "data/runs.csv", where: { model }, column, aggregate: "value" } }));
  const run = (text: string, column: string) => evaluate([{ id: "same", text, fields: predicate("equals", ["alpha", "beta"]) }], { evidence: held(column) }, data);

  test("a whole number written for fractions sets none, so they are compared exactly", () => {
    expect(verdictOf(run("Alpha and Beta reach the same recall in 1 round.", "recall"), "same")).toMatchObject({ verdict: "refuted", reasons: ["alpha = 0.62 and beta = 0.93 are not equal exactly"] });
  });

  test("a whole number written for values beyond 1 still sets it", () => {
    expect(verdictOf(run("Alpha and Beta both reach 87.", "score"), "same")).toMatchObject({ verdict: "supported", reasons: ["alpha = 86.9 and beta = 87.2 are equal at 0 decimal places"] });
  });

  test("a whole percentage written for fractions still sets it", () => {
    const close = new Map([["data/runs.csv", "model,recall\nAlpha,0.868\nBeta,0.872\n"]]);
    const evaluation = evaluate([{ id: "same", text: "Alpha and Beta both reach 87%.", fields: predicate("equals", ["alpha", "beta"]) }], { evidence: held("recall") }, close);
    expect(verdictOf(evaluation, "same")).toMatchObject({ verdict: "supported", reasons: ["alpha = 0.868 and beta = 0.872 are equal at 2 decimal places"] });
  });
});

test("a predicate op that only the object prototype holds is an invalid_predicate", () => {
  const evaluation = evaluate([{ id: "a", fields: predicate("constructor", ["opus", "haiku"]) }]);
  expect(findingsOf(evaluation)).toEqual([{ type: "invalid_predicate", subject: "a", sites: [] }]);
  expect(verdictOf(evaluation, "a")).toMatchObject({ verdict: "untested" });
});
