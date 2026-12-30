// The semantic layer end to end: each claim-language operator decided on CSV data, the word table and
// the numbers checked against the data at their written precision, verdicts propagated up the
// argument graph, and the same bytes for the same input.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ClaimEvaluation, evaluateClaims } from "../../../../src/engine/paper/index.ts";
import { reviewed as built } from "./paper-fixtures.ts";

setDefaultTimeout(30_000);

const RATES = ["model,effort,rate", "opus,low,0.7034", "opus,high,0.7134", "haiku,high,0.74", "sonnet,high,0.80", "gpt,high,0.715", "drop,high,-0.715"].join("\n");
const DATA = new Map([["data/rates.csv", RATES]]);

const rate = (id: string, model: string, effort: string, label?: string) => ({ id, ...(label ? { label } : {}), query: { file: "data/rates.csv", where: { model, effort }, column: "rate", aggregate: "value" } });
type Entry = Record<string, unknown>;

const EVIDENCE: Entry[] = [rate("opus_low", "opus", "low"), rate("opus", "opus", "high", "Opus"), rate("haiku", "haiku", "high", "Haiku"), rate("sonnet", "sonnet", "high", "Sonnet"), rate("gpt", "gpt", "high", "GPT"), rate("drop", "drop", "high", "Drop")];

type Claim = { id: string; text?: string; fields?: Record<string, unknown> };

function paper(claims: Claim[], extra: Entry = {}): { markdown: string; registry: { claims: Entry[]; evidence: Entry[] } } {
  const markdown = ["# Results", "", ...claims.map((claim) => `${claim.text ?? "It holds."} <!-- claim: ${claim.id} -->`)].join("\n");
  const registry = {
    claims: claims.map((claim) => ({ id: claim.id, kind: "finding", scope: "at high effort", parents: [], evidence: [], ...claim.fields })),
    evidence: EVIDENCE,
    ...extra,
  };
  return { markdown, registry };
}

function evaluate(claims: Claim[], extra: Record<string, unknown> = {}, data: ReadonlyMap<string, string> = DATA): ClaimEvaluation {
  const { markdown, registry } = paper(claims, extra);
  return evaluateClaims(built(markdown, registry), data);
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
      const evaluation = evaluate([supported, refuted]);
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
    ]);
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

describe("numbers against the data", () => {
  const lowest = predicate("lowest_of", ["opus", "haiku", "sonnet"]);

  test("a labelled number that differs from its operand at the written precision gives number_mismatch: .68 against .71", () => {
    const evaluation = evaluate([{ id: "low", text: "Opus had the lowest rate, .68, of the 3 models.", fields: lowest }]);
    expect(evaluation.findings).toEqual([{ type: "number_mismatch", subject: ".68 for opus", detail: 'the sentence writes .68 next to "Opus", but opus is 0.7134, written .71 at that precision', sites: [3] }]);
  });

  test("numbers agree at the precision written, percentages against the value times 100, and the matches are recorded", () => {
    const evaluation = evaluate([{ id: "low", text: "Opus had the lowest rate (.71; 71.3% of 120 runs), and Haiku had 74%.", fields: lowest }]);
    expect(evaluation.findings).toEqual([]);
    expect(evaluation.numbers).toEqual([
      { line: 3, text: ".71", format: "apa_decimal", operands: ["opus"] },
      { line: 3, text: "120", format: "integer", operands: [] },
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

  test("an unlabelled number that matches no operand is no finding, and a percentage written beside the wrong label is", () => {
    const evaluation = evaluate([{ id: "low", text: "Across 300 runs, Opus had the lowest rate at 72%.", fields: lowest }]);
    expect(findingsOf(evaluation)).toEqual([{ type: "number_mismatch", subject: "72% for opus", sites: [3] }]);
    expect(evaluation.findings[0]!.detail).toContain("written 71% at that precision");
  });
});

describe("which operand a written number states", () => {
  const lowest = predicate("lowest_of", ["opus", "haiku", "sonnet"]);
  const mismatchesIn = (text: string) => findingsOf(evaluate([{ id: "low", text, fields: lowest }])).map(({ subject }) => subject);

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
    expect(mismatchesIn("Rates of .71 and .78 were observed for Opus and Haiku, respectively.")).toEqual([".78 for haiku"]);
  });

  test("commas around respectively preserve a values-first list in the same clause", () => {
    expect(mismatchesIn("Rates of .71 and .78, respectively, were observed for Opus and Haiku.")).toEqual([".78 for haiku"]);
    expect(mismatchesIn("Rates of .71 and .74, respectively, were observed for Opus and Haiku.")).toEqual([]);
    expect(mismatchesIn("Rates of .71 and .78, respectively, were observed for Opus and Haiku over 3 seeds.")).toEqual([".78 for haiku"]);
    expect(mismatchesIn("Rates of .68 and .78, respectively, were observed for Opus, Haiku and Sonnet over 3 seeds.")).toEqual([]);
  });

  test.each(["for", "on", "were measured on", "were observed for"])("respectively introduces a values-first label list with %s", (introduction) => {
    expect(mismatchesIn(`Rates of .71 and .78, respectively, ${introduction} Opus and Haiku.`)).toEqual([".78 for haiku"]);
    expect(mismatchesIn(`Rates of .71 and .74, respectively, ${introduction} Opus and Haiku over 3 seeds.`)).toEqual([]);
  });

  test("respectively pairs integers coordinated by and on", () => {
    const counts = new Map([["data/rates.csv", "model,effort,rate\nopus,high,7\nhaiku,high,8\nsonnet,high,10"]]);
    const countMismatches = (text: string) => findingsOf(evaluate([{ id: "low", text, fields: lowest }], {}, counts)).map(({ subject }) => subject);
    expect(countMismatches("Opus and Haiku respectively finished on 7 and on 9.")).toEqual(["9 for haiku"]);
    expect(countMismatches("Opus and Haiku respectively finished on 7 and on 8.")).toEqual([]);
    expect(countMismatches("Opus and Haiku respectively finished on 7 and on 9 over 3 trials.")).toEqual(["9 for haiku"]);
    expect(countMismatches("Opus and Haiku respectively finished on 7 and on 8 over 3 trials.")).toEqual([]);
    expect(countMismatches("Opus, Haiku and Sonnet respectively finished on 7 and on 9.")).toEqual([]);
    expect(countMismatches("Opus, Haiku and Sonnet respectively finished on 7 and on 9 over 3 trials.")).toEqual([]);
    expect(countMismatches("Opus, Haiku and Sonnet respectively finished on 7 and on 9 on 3 trials.")).toEqual([]);
  });

  test("respectively before the values still pairs complete lists", () => {
    expect(mismatchesIn("Opus and Haiku respectively had .71 and .78.")).toEqual([".78 for haiku"]);
    expect(mismatchesIn("Opus and Haiku respectively had .71 and .74.")).toEqual([]);
    expect(mismatchesIn("Opus and Haiku respectively had .71 and .78 over 3 seeds.")).toEqual([".78 for haiku"]);
    expect(mismatchesIn("Opus and Haiku respectively had .71 and .74 over 3 seeds.")).toEqual([]);
    expect(mismatchesIn("Opus, Haiku and Sonnet respectively had .68 and .78.")).toEqual([]);
    expect(mismatchesIn("Opus, Haiku and Sonnet respectively had .68 and .78 over 3 seeds.")).toEqual([]);
    expect(mismatchesIn("Opus and Haiku respectively had .68, .78 and .99.")).toEqual([]);
    expect(mismatchesIn("Opus and Haiku respectively had .68, .78 and .99 over 3 seeds.")).toEqual([]);
    expect(mismatchesIn("Opus and Haiku respectively had .68 and .78 on .99.")).toEqual([]);
  });

  test("respectively does not assign trial counts in an earlier clause to later labels", () => {
    expect(mismatchesIn("Across 3 and 4 trials, respectively, Opus and Haiku posted rates of .71 and .74.")).toEqual([]);
    expect(mismatchesIn("Across 3 and 4 trials, respectively, Opus and Haiku posted rates.")).toEqual([]);
    expect(mismatchesIn("Across 3 and 4 trials, Opus and Haiku posted rates, respectively.")).toEqual([]);
    expect(mismatchesIn("Opus reported .71 and .78, respectively, while Haiku led.")).toEqual([]);
    expect(mismatchesIn("We saw .71 and .78, respectively, while Opus and Haiku led.")).toEqual([]);
    expect(mismatchesIn("We saw .71 and .78, respectively, Opus and Haiku led.")).toEqual([]);
  });

  test.each([
    "The training and validation counts were 3 and 4, respectively, supporting later tests on Opus and Haiku.",
    "The training and validation counts were 3 and 4, respectively, supporting later tests on Opus and Haiku over 5 seeds.",
    "The training and validation counts were 3 and 4, respectively, the team ran later tests on Opus and Haiku.",
    "The training and validation counts were 3 and 4, respectively, were used for later trials on Opus and Haiku over 5 seeds.",
    "The training and validation counts were 3 and 4, respectively, were measured on later trials for Opus and Haiku.",
  ])("respectively leaves unrelated values unpaired in %s", (sentence) => {
    expect(mismatchesIn(sentence)).toEqual([]);
  });

  test("a respectively sentence with unequal counts of labels and numbers labels no number", () => {
    expect(mismatchesIn("Opus, Haiku and Sonnet had .68 and .78, respectively.")).toEqual([]);
    expect(mismatchesIn("Opus and Haiku had .68, .78 and .99, respectively.")).toEqual([]);
  });

  test("a count after respectively stays outside the pairing", () => {
    expect(mismatchesIn("Opus and Haiku had .71 and .78, respectively over 3 seeds.")).toEqual([".78 for haiku"]);
    expect(mismatchesIn("Opus and Haiku had .71 and .74, respectively over 3 seeds.")).toEqual([]);
    expect(mismatchesIn("Opus, Haiku and Sonnet had .68 and .78, respectively over 3 seeds.")).toEqual([]);
    expect(mismatchesIn("Opus and Haiku had .68, .78 and .99, respectively over 3 seeds.")).toEqual([]);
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

  test("a supported claim is accepted only when each defeater on it is answered", () => {
    const supported = predicate("less_than", ["opus", "sonnet"]);
    const evaluation = evaluate(
      [
        { id: "open", fields: { defeaters: ["blinding"], ...supported } },
        { id: "closed", fields: { defeaters: ["labels"], ...supported } },
        { id: "by_data", fields: { defeaters: ["recheck"], ...supported } },
        { id: "by_missing", fields: { defeaters: ["rerun"], ...supported } },
      ],
      {
        defeaters: [{ id: "blinding" }, { id: "labels", answer: "two raters agreed on every label" }, { id: "recheck", answer: "haiku" }, { id: "rerun", answer: "absent" }],
        evidence: [...EVIDENCE, { id: "absent", query: { file: "data/gone.csv", column: "rate", aggregate: "mean" } }],
      },
    );
    expect(evaluation.propagation.map(({ id, verdict, accepted, unansweredDefeaters }) => ({ id, verdict, accepted, unansweredDefeaters }))).toEqual([
      { id: "by_data", verdict: "supported", accepted: true, unansweredDefeaters: [] },
      { id: "by_missing", verdict: "supported", accepted: false, unansweredDefeaters: [{ id: "rerun", reason: "the defeater rerun is answered by the evidence absent, which is unresolved: the data file data/gone.csv is missing" }] },
      { id: "closed", verdict: "supported", accepted: true, unansweredDefeaters: [] },
      { id: "open", verdict: "supported", accepted: false, unansweredDefeaters: [{ id: "blinding", reason: "the defeater blinding has no answer" }] },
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

  test("calls no model: the paper review's code imports its own folder and the engine's platform helpers only", () => {
    const folder = join(import.meta.dir, "../../../../src/engine/paper");
    const imports = readdirSync(folder)
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) => [...readFileSync(join(folder, file), "utf8").matchAll(/^\s*(?:import|export)[^"']*?from\s+["']([^"']+)["']/gm)].map((match) => match[1]!));
    expect(imports.length).toBeGreaterThan(0);
    // The platform folder holds git, GitHub and plain value helpers such as isObject: no model.
    expect(imports.filter((specifier) => !specifier.startsWith("./") && specifier !== "../platform/index.ts")).toEqual([]);
  });
});
