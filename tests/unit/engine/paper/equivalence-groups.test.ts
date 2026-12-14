// Two checks on a paper's reasoning (PAPER_REVIEW.md sections 10.2 and 10.3): no-difference wording
// needs an interval inside a margin, and a superlative or universal claim holds in every group the
// data holds. The papers and data are made up.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ClaimEvaluation, checkNorms, evaluateClaims, type NormFinding, registryCoverage, reviewStructure, type StructuralReview } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Entry = Record<string, unknown>;
type Built = Extract<StructuralReview, { ok: true }>;

const INTERVALS = ["contrast,lower,upper,logged", "tight,-0.04,0.06,2026-01-02", "wide,-0.05,0.19,2026-01-02", "far,0.2,0.4,2026-01-02", "below,-0.4,-0.2,2026-01-02", "swapped,0.06,-0.04,2026-01-02"].join("\n");
const COSTS = [
  "system,site,cost,score",
  "alpha,north,1,5",
  "beta,north,3,4",
  "gamma,north,4,3",
  "alpha,south,4,5",
  "beta,south,3,4",
  "gamma,south,3.5,6",
  "alpha,east,1,5",
  "beta,east,1,2",
  "gamma,east,2,1",
].join("\n");
const DATA = new Map([
  ["data/intervals.csv", INTERVALS],
  ["data/costs.csv", COSTS],
]);

const bound = (id: string, contrast: string, column: string) => ({ id, label: `${contrast} ${column}`, query: { file: "data/intervals.csv", where: { contrast }, column, aggregate: "value" } });
const cost = (system: string) => ({ id: system, label: system[0]!.toUpperCase() + system.slice(1), query: { file: "data/costs.csv", where: { system }, column: "cost", aggregate: "mean" } });
const score = (system: string) => ({ id: `${system}_score`, label: `${system} score`, query: { file: "data/costs.csv", where: { system }, column: "score", aggregate: "mean" } });

const EVIDENCE: Entry[] = [
  ...["tight", "wide", "far", "below", "swapped"].flatMap((contrast) => [bound(`${contrast}_lower`, contrast, "lower"), bound(`${contrast}_upper`, contrast, "upper")]),
  { id: "logged", label: "the log date", query: { file: "data/intervals.csv", where: { contrast: "tight" }, column: "logged", aggregate: "value" } },
  { id: "missing", label: "the missing bound", query: { file: "data/intervals.csv", where: { contrast: "none" }, column: "upper", aggregate: "value" } },
  cost("alpha"),
  cost("beta"),
  cost("gamma"),
  score("alpha"),
  score("beta"),
  score("gamma"),
];

type Claim = { id: string; text: string; predicate: Entry };

function built(claims: Claim[]): Built {
  const markdown = ["# Results", "", ...claims.map((claim) => claim.text).filter((text) => text !== "")].join("\n");
  const registry = {
    claims: claims.map((claim) => ({ id: claim.id, kind: "finding", scope: "in the trial", parents: [], evidence: [], predicate: claim.predicate })),
    evidence: EVIDENCE,
  };
  const review = reviewStructure(markdown, registry);
  if (!review.ok) throw new Error(`parse failed: ${review.error.reason}`);
  return review;
}

const evaluate = (claims: Claim[]): ClaimEvaluation => evaluateClaims(built(claims), DATA);
const verdictOf = (evaluation: ClaimEvaluation, id: string) => evaluation.verdicts.find((verdict) => verdict.id === id)!;
const predicateFindings = (evaluation: ClaimEvaluation) => evaluation.findings.filter((finding) => finding.type !== "sentence_mismatch").map((finding) => [finding.type, finding.subject]);
const MARGIN = { margin: 0.1, reason: "the smallest difference the clinic would act on" };
const equivalence = (contrast: string, extra: Entry = MARGIN) => ({ op: "equivalent_within", operands: [`${contrast}_lower`, `${contrast}_upper`], ...extra });
const tagged = (text: string, id: string) => `${text} <!-- claim: ${id} -->`;

describe("equivalent_within", () => {
  test("is supported only when both bounds of the interval lie inside plus and minus the margin", () => {
    const evaluation = evaluate([
      { id: "tight", text: tagged("It holds.", "tight"), predicate: equivalence("tight") },
      { id: "wide", text: tagged("It holds.", "wide"), predicate: equivalence("wide") },
      { id: "far", text: tagged("It holds.", "far"), predicate: equivalence("far") },
      { id: "below", text: tagged("It holds.", "below"), predicate: equivalence("below") },
    ]);
    expect(verdictOf(evaluation, "tight").verdict).toBe("supported");
    expect(verdictOf(evaluation, "wide")).toEqual({ id: "wide", verdict: "refuted", reasons: [expect.stringContaining("wide_upper = 0.19")] });
    expect(verdictOf(evaluation, "far").verdict).toBe("refuted");
    expect(verdictOf(evaluation, "below").verdict).toBe("refuted");
    expect(verdictOf(evaluation, "wide").reasons[0]).toContain("[-0.1, 0.1]");
  });

  test("a bound on the margin's edge lies inside it", () => {
    const evaluation = evaluate([{ id: "edge", text: tagged("It holds.", "edge"), predicate: equivalence("tight", { margin: 0.06, reason: "the clinic's margin" }) }]);
    expect(verdictOf(evaluation, "edge").verdict).toBe("supported");
  });

  test("a missing operand, a date or bounds in the wrong order leave the claim untested with the reason", () => {
    const evaluation = evaluate([
      { id: "unread", text: tagged("It holds.", "unread"), predicate: { op: "equivalent_within", operands: ["tight_lower", "missing"], ...MARGIN } },
      { id: "dated", text: tagged("It holds.", "dated"), predicate: { op: "equivalent_within", operands: ["tight_lower", "logged"], ...MARGIN } },
      { id: "swapped", text: tagged("It holds.", "swapped"), predicate: equivalence("swapped") },
    ]);
    expect(verdictOf(evaluation, "unread")).toEqual({ id: "unread", verdict: "untested", reasons: [expect.stringContaining("the evidence missing is unresolved")] });
    expect(verdictOf(evaluation, "dated")).toEqual({ id: "dated", verdict: "untested", reasons: [expect.stringContaining("logged = 2026-01-02 is a date")] });
    expect(verdictOf(evaluation, "swapped")).toEqual({ id: "swapped", verdict: "untested", reasons: [expect.stringContaining("lower bound swapped_lower = 0.06 is above its upper bound swapped_upper = -0.04")] });
  });

  test("a margin with no reason is threshold_without_reason, and a negative or missing margin is invalid_predicate", () => {
    const evaluation = evaluate([
      { id: "unreasoned", text: tagged("It holds.", "unreasoned"), predicate: equivalence("tight", { margin: 0.1 }) },
      { id: "negative", text: tagged("It holds.", "negative"), predicate: equivalence("tight", { margin: -0.1, reason: "r" }) },
      { id: "none", text: tagged("It holds.", "none"), predicate: equivalence("tight", {}) },
    ]);
    expect(evaluation.findings.map((finding) => [finding.type, finding.subject])).toEqual([
      ["invalid_predicate", "negative"],
      ["invalid_predicate", "none"],
      ["threshold_without_reason", "unreasoned"],
    ]);
    for (const id of ["unreasoned", "negative", "none"]) expect(verdictOf(evaluation, id).verdict).toBe("untested");
  });

  test("the margin is a threshold to confirm in the coverage", () => {
    const structure = built([{ id: "tight", text: tagged("It holds.", "tight"), predicate: equivalence("tight") }]);
    expect(registryCoverage(structure.registry, structure.document).thresholdsToConfirm.bounds).toEqual([{ claim: "tight", op: "equivalent_within", field: "margin", value: 0.1 }]);
  });
});

describe("absence_not_equivalence", () => {
  const findings = (claims: Claim[]): NormFinding[] => {
    const structure = built(claims);
    return checkNorms(structure, evaluateClaims(structure, DATA)).findings.filter((finding) => finding.norm === "reporting_standard.absence_not_equivalence");
  };

  test("a tagged sentence with no-difference wording and no equivalent_within or changes_by_at_most claim names the sentence, the line and the phrase", () => {
    const text = tagged("The two doses worked as good as each other.", "lt");
    const raised = findings([{ id: "lt", text, predicate: { op: "less_than", operands: ["alpha", "beta"] } }]);
    expect(raised).toEqual([{ norm: "reporting_standard.absence_not_equivalence", source: "reporting_standard", kind: "prohibition", subject: expect.stringContaining("The two doses worked as good as each other."), detail: expect.stringContaining('"as good as"'), sites: [3], nodes: ["lt"] }]);
  });

  test("each no-difference phrase is matched as a phrase, case ignored", () => {
    for (const words of ["There was no difference between doses.", "The doses did not differ.", "The dose had no effect.", "The new dose brought no gain.", "The doses were Equivalent.", "Beta was as good as Alpha."]) {
      expect(findings([{ id: "lt", text: tagged(words, "lt"), predicate: { op: "less_than", operands: ["alpha", "beta"] } }])).toHaveLength(1);
    }
  });

  test("words that do not by themselves assert no difference raise nothing", () => {
    for (const words of ["The run stopped after the first dose.", "Both doses were weighted equally.", "Beta used the same sites as Alpha.", "Alpha and Beta are comparable designs."]) {
      expect(findings([{ id: "lt", text: tagged(words, "lt"), predicate: { op: "less_than", operands: ["alpha", "beta"] } }])).toEqual([]);
    }
  });

  test("an equivalent_within or a changes_by_at_most claim on the clause answers the wording", () => {
    expect(findings([{ id: "eq", text: tagged("The doses did not differ.", "eq"), predicate: equivalence("tight") }])).toEqual([]);
    expect(findings([{ id: "cb", text: tagged("The doses did not differ.", "cb"), predicate: { op: "changes_by_at_most", operands: ["alpha", "beta"], threshold: 2, reason: "noise" } }])).toEqual([]);
  });

  test("the phrase is read against the claims of its own clause only, and an untagged sentence is left alone", () => {
    const text = `Alpha cost less than Beta <!-- claim: lt -->, and the scores did not differ <!-- claim: eq -->.`;
    const claims = [
      { id: "lt", text, predicate: { op: "less_than", operands: ["alpha", "beta"] } },
      { id: "eq", text: "", predicate: equivalence("tight") },
    ];
    expect(findings(claims)).toEqual([]);
    const reversed = `The scores did not differ <!-- claim: lt -->, and Alpha cost less than Beta <!-- claim: eq -->.`;
    expect(findings([{ ...claims[0]!, text: reversed }, claims[1]!]).map((finding) => finding.nodes)).toEqual([["lt"]]);
    expect(findings([{ id: "lt", text: "The doses did not differ.", predicate: { op: "less_than", operands: ["alpha", "beta"] } }])).toEqual([]);
  });

  test("a no-difference phrase raises no word_operator_mismatch of its own", () => {
    const evaluation = evaluate([{ id: "lt", text: tagged("The doses did not differ.", "lt"), predicate: { op: "less_than", operands: ["alpha", "beta"] } }]);
    expect(evaluation.findings.filter((finding) => finding.type === "word_operator_mismatch")).toEqual([]);
  });
});

const LOWEST = { op: "lowest_of", operands: ["alpha", "beta", "gamma"] };

describe("lowest_of and highest_of over the groups of a column", () => {
  test("lowest_of with over is refuted when one group breaks it, and the reason names that group", () => {
    const evaluation = evaluate([{ id: "low", text: tagged("Alpha cost the lowest at every site.", "low"), predicate: { ...LOWEST, over: { column: "site" }, ties: "allow" } }]);
    const verdict = verdictOf(evaluation, "low");
    expect(verdict.verdict).toBe("refuted");
    expect(verdict.reasons[0]).toContain("fails in 1 of 3 groups of site: south");
    expect(verdict.reasons).toContainEqual(expect.stringContaining("site = south: alpha = 4 is not the lowest: beta = 3"));
    expect(verdict.reasons.join(" ")).not.toContain("site = north:");
  });

  test("the same claim on pooled data without over is supported, and the coverage counts it as a superlative with no over", () => {
    const claims = [{ id: "low", text: tagged("Alpha cost the lowest.", "low"), predicate: LOWEST }];
    expect(verdictOf(evaluate(claims), "low").verdict).toBe("supported");
    const structure = built(claims);
    expect(registryCoverage(structure.registry, structure.document).superlativesWithoutOver).toEqual({ count: 1, ids: ["low"] });
  });

  test("a universal word agrees with a superlative, grouped or not, and with for_all, but not with a comparison of two", () => {
    const text = tagged("Alpha cost less than Gamma at every site.", "lt");
    const without = evaluate([{ id: "lt", text, predicate: { op: "less_than", operands: ["alpha", "gamma"] } }]);
    expect(without.findings.map((finding) => [finding.type, finding.detail])).toEqual([["word_operator_mismatch", expect.stringContaining('"every"')]]);
    const grouped = evaluate([{ id: "lt", text, predicate: { op: "for_all", over: { column: "site" }, predicate: { op: "less_than", operands: ["alpha", "gamma"] } } }]);
    expect(grouped.findings).toEqual([]);
    for (const predicate of [LOWEST, { ...LOWEST, over: { column: "site" } }]) {
      expect(evaluate([{ id: "low", text: tagged("Alpha cost the lowest of all.", "low"), predicate }]).findings).toEqual([]);
    }
  });

  test("highest_of with over holds when it holds in every group, and over may narrow the rows with a filter", () => {
    const evaluation = evaluate([
      { id: "high", text: tagged("It holds.", "high"), predicate: { op: "highest_of", operands: ["gamma", "alpha", "beta"], over: { column: "site", where: { site: "north" } } } },
      { id: "all", text: tagged("It holds.", "all"), predicate: { op: "highest_of", operands: ["gamma", "alpha", "beta"], over: { column: "site" } } },
    ]);
    expect(verdictOf(evaluation, "high")).toEqual({ id: "high", verdict: "supported", reasons: [expect.stringContaining("holds in every group of site: north")] });
    expect(verdictOf(evaluation, "all").reasons[0]).toContain("fails in 1 of 3 groups of site: south");
  });

  test("a group where an operand has no rows leaves the claim untested, naming the group", () => {
    const data = new Map([...DATA, ["data/costs.csv", `${COSTS}\nalpha,west,1,1\nbeta,west,2,1`]]);
    const evaluation = evaluateClaims(built([{ id: "low", text: tagged("It holds.", "low"), predicate: { ...LOWEST, over: { column: "site" } } }]), data);
    expect(verdictOf(evaluation, "low").verdict).toBe("refuted");
    const allowed = evaluateClaims(built([{ id: "low", text: tagged("It holds.", "low"), predicate: { ...LOWEST, operands: ["beta", "gamma"], over: { column: "site" }, ties: "allow" } }]), data);
    expect(verdictOf(allowed, "low")).toEqual({ id: "low", verdict: "untested", reasons: [expect.stringContaining("site = west")] });
    expect(verdictOf(allowed, "low").reasons[0]).toContain("gamma");
  });

  test("over naming a column the file does not have, or a JSON file, is untested or invalid with the reason", () => {
    const evaluation = evaluate([
      { id: "nocol", text: tagged("It holds.", "nocol"), predicate: { ...LOWEST, over: { column: "region" } } },
      { id: "json", text: tagged("It holds.", "json"), predicate: { ...LOWEST, over: { column: "site", file: "data/costs.json" } } },
      { id: "bad", text: tagged("It holds.", "bad"), predicate: { op: "less_than", operands: ["alpha", "beta"], over: { column: "site" } } },
    ]);
    expect(verdictOf(evaluation, "nocol")).toEqual({ id: "nocol", verdict: "untested", reasons: [expect.stringContaining('no column "region"')] });
    expect(predicateFindings(evaluation)).toEqual([
      ["invalid_predicate", "bad"],
      ["invalid_predicate", "json"],
    ]);
  });
});

describe("for_all and ties", () => {
  test("for_all decides its inner predicate in every group, naming each group where it fails", () => {
    const evaluation = evaluate([
      { id: "cheaper", text: tagged("Beta cost less than Gamma at each site.", "cheaper"), predicate: { op: "for_all", over: { column: "site" }, predicate: { op: "less_than", operands: ["beta", "gamma"] } } },
      { id: "scores", text: tagged("Alpha scored higher than Gamma at each site.", "scores"), predicate: { op: "for_all", over: { column: "site" }, predicate: { op: "greater_than", operands: ["alpha_score", "gamma_score"] } } },
    ]);
    expect(verdictOf(evaluation, "cheaper")).toEqual({ id: "cheaper", verdict: "supported", reasons: [expect.stringContaining("holds in every group of site: east, north, south")] });
    const scores = verdictOf(evaluation, "scores");
    expect(scores.verdict).toBe("refuted");
    expect(scores.reasons[0]).toContain("fails in 1 of 3 groups of site: south");
    expect(evaluation.findings).toEqual([]);
  });

  test("for_all without over, with an inner for_all or with a malformed inner predicate is invalid_predicate", () => {
    const evaluation = evaluate([
      { id: "noover", text: tagged("It holds.", "noover"), predicate: { op: "for_all", predicate: { op: "less_than", operands: ["alpha", "gamma"] } } },
      { id: "nested", text: tagged("It holds.", "nested"), predicate: { op: "for_all", over: { column: "site" }, predicate: { op: "for_all", over: { column: "system" }, predicate: { op: "less_than", operands: ["alpha", "gamma"] } } } },
      { id: "inner", text: tagged("It holds.", "inner"), predicate: { op: "for_all", over: { column: "site" }, predicate: { op: "less_than", operands: ["alpha"] } } },
    ]);
    expect(evaluation.findings.map((finding) => [finding.type, finding.subject])).toEqual([
      ["invalid_predicate", "inner"],
      ["invalid_predicate", "nested"],
      ["invalid_predicate", "noover"],
    ]);
  });

  test("ties fail by default and under fail refuse an equal value, where ties allow accepts it", () => {
    const east = { column: "site", where: { site: "east" } };
    const evaluation = evaluate([
      { id: "default", text: tagged("It holds.", "default"), predicate: { ...LOWEST, over: east } },
      { id: "fail", text: tagged("It holds.", "fail"), predicate: { op: "for_all", over: east, predicate: { ...LOWEST, ties: "fail" } } },
      { id: "allow", text: tagged("It holds.", "allow"), predicate: { op: "for_all", over: east, predicate: { ...LOWEST, ties: "allow" } } },
      { id: "pooled", text: tagged("It holds.", "pooled"), predicate: { op: "highest_of", operands: ["alpha_score", "beta_score"], ties: "allow" } },
      { id: "badties", text: tagged("It holds.", "badties"), predicate: { ...LOWEST, ties: "sometimes" } },
    ]);
    expect(verdictOf(evaluation, "default").verdict).toBe("refuted");
    expect(verdictOf(evaluation, "default").reasons.join(" ")).toContain("site = east: alpha = 1 is not the lowest: beta = 1");
    expect(verdictOf(evaluation, "fail").verdict).toBe("refuted");
    expect(verdictOf(evaluation, "allow").verdict).toBe("supported");
    expect(verdictOf(evaluation, "pooled").verdict).toBe("supported");
    expect(predicateFindings(evaluation)).toEqual([["invalid_predicate", "badties"]]);
  });

  test("the coverage reads the margin and bounds of a for_all's inner predicate, and its operands bind the sentence's numbers", () => {
    const claims = [{ id: "band", text: tagged("Alpha cost 2 on average.", "band"), predicate: { op: "for_all", over: { column: "site" }, predicate: { op: "within", operands: ["alpha"], lower: 0, upper: 5 } } }];
    const structure = built(claims);
    expect(registryCoverage(structure.registry, structure.document).thresholdsToConfirm.bounds).toEqual([
      { claim: "band", op: "within", field: "lower", value: 0 },
      { claim: "band", op: "within", field: "upper", value: 5 },
    ]);
    const evaluation = evaluate(claims);
    expect(evaluation.findings).toEqual([]);
    expect(verdictOf(evaluation, "band").verdict).toBe("supported");
  });
});
