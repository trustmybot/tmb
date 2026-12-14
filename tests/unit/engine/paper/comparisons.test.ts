// A comparison differs only in the factor it names (PAPER_REVIEW.md section 10.1): a made-up dose trial
// whose arms also differ in clinic and season. A factor that differs outside the claim's varies is the
// norm finding uncontrolled_comparison and blocks acceptance until controlledBy answers it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkNorms, type ClaimEvaluation, evaluateClaims, type NormCheck, registryCoverage, reviewStructure, type StructuralReview } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Entry = Record<string, unknown>;
type Built = Extract<StructuralReview, { ok: true }>;

const OUTCOMES = ["arm,score,count", "low,10,4", "high,14,4", "far,15,5", "lone,9,3"].join("\n");
const DESIGN = ["arm,dose,clinic,season", "low,5,north,spring", "high,10,north,spring", "far,10,south,autumn"].join("\n");
const DATA = new Map([
  ["data/outcomes.csv", OUTCOMES],
  ["data/design.csv", DESIGN],
]);
const FACTORS = { file: "data/design.csv", key: "arm", columns: ["dose", "clinic", "season"] };

const arm = (id: string, armName: string, column = "score") => ({ id, query: { file: "data/outcomes.csv", where: { arm: armName }, column, aggregate: "value" } });
const EVIDENCE: Entry[] = [arm("low", "low"), arm("high", "high"), arm("far", "far"), arm("lone", "lone"), arm("low_n", "low", "count"), arm("far_n", "far", "count")];

const sentence = (id: string) => `The ${id.replaceAll("_", " ")} claim holds.`;
const claim = (id: string, op: string, operands: string[], fields: Entry = {}): Entry => ({
  id,
  kind: "finding",
  scope: "in the trial",
  parents: [],
  evidence: [],
  predicate: { op, operands },
  confirmed: [{ sentence: sentence(id), by: "the Human", on: "2026-12-13" }],
  ...fields,
});

function built(claims: Entry[], extra: Entry = {}): Built {
  const markdown = ["# Results", "", ...claims.map((held) => `${sentence(held.id as string)} <!-- claim: ${held.id} -->`)].join("\n");
  const review = reviewStructure(markdown, { version: 2, claims, evidence: EVIDENCE, norms: { factors: FACTORS }, ...extra });
  if (!review.ok) throw new Error(`parse failed: ${review.error.reason}`);
  return review;
}

function run(claims: Entry[], extra: Entry = {}, data: ReadonlyMap<string, string> = DATA): { structure: Built; evaluation: ClaimEvaluation; norms: NormCheck } {
  const structure = built(claims, extra);
  const evaluation = evaluateClaims(structure, data);
  return { structure, evaluation, norms: checkNorms(structure, evaluation) };
}

const uncontrolled = (norms: NormCheck) => norms.findings.filter((finding) => finding.norm === "argument_graph.uncontrolled_comparison");
const propagated = (evaluation: ClaimEvaluation, id: string) => evaluation.propagation.find((verdict) => verdict.id === id)!;

describe("a comparison's conditions", () => {
  test("that differ in a declared factor outside varies get one finding per claim naming each such factor with its values", () => {
    const { norms } = run([claim("confounded", "greater_than", ["far", "low"], { varies: ["dose"] })]);
    expect(uncontrolled(norms).map(({ source, kind, subject, detail, sites, nodes }) => ({ source, kind, subject, detail, sites, nodes }))).toEqual([
      {
        source: "argument_graph",
        kind: "obligation",
        subject: "confounded",
        detail: "the claim confounded compares conditions that also differ in clinic (far = south, low = north), season (far = autumn, low = spring), which its varies does not name and its controlledBy does not answer",
        sites: [3],
        nodes: ["confounded"],
      },
    ]);
  });

  test("that differ only in what varies names get no finding, and the claim is accepted", () => {
    const { evaluation, norms } = run([claim("dose", "greater_than", ["high", "low"], { varies: ["dose"] })]);
    expect(uncontrolled(norms)).toEqual([]);
    expect(propagated(evaluation, "dose")).toMatchObject({ verdict: "supported", accepted: true, unansweredDefeaters: [] });
  });

  test("with no varies are held to every factor that differs", () => {
    const { norms } = run([claim("bare", "less_than", ["low", "high"])]);
    expect(uncontrolled(norms).map((finding) => finding.detail)).toEqual(["the claim bare compares conditions that also differ in dose (low = 5, high = 10), which its varies does not name and its controlledBy does not answer"]);
  });

  test("of every comparing operator are checked, and a single-operand claim is not a comparison", () => {
    const claims = [
      claim("lowest", "lowest_of", ["low", "far", "high"], { varies: ["dose"] }),
      claim("same", "equals", ["far", "low"], { varies: ["dose"], predicate: { op: "equals", operands: ["far", "low"], tolerance: 10 } }),
      claim("band", "within", ["far"], { predicate: { op: "within", operands: ["far"], lower: 0, upper: 20 } }),
    ];
    expect(uncontrolled(run(claims).norms).map((finding) => finding.subject)).toEqual(["lowest", "same"]);
  });

  test("of a derived operand are its parts' condition when they agree", () => {
    const evidence = [...EVIDENCE, { id: "far_rate", derive: { op: "ratio", of: ["far", "far_n"] } }, { id: "low_rate", derive: { op: "ratio", of: ["low", "low_n"] } }];
    const { norms } = run([claim("rates", "greater_than", ["far_rate", "low_rate"], { varies: ["dose", "season"] })], { evidence });
    expect(uncontrolled(norms).map((finding) => finding.detail)).toEqual(["the claim rates compares conditions that also differ in clinic (far_rate = south, low_rate = north), which its varies does not name and its controlledBy does not answer"]);
  });

  test("block acceptance like an open defeater, and the reason is in the claim's chain and on the claims resting on it", () => {
    const { evaluation } = run([claim("confounded", "greater_than", ["far", "low"], { varies: ["dose", "season"], parents: ["top"] }), claim("top", "greater_than", ["high", "low"], { varies: ["dose"] })]);
    const reason = "the comparison's conditions differ in clinic (far = south, low = north), which its varies does not name and its controlledBy does not answer";
    expect(propagated(evaluation, "confounded")).toMatchObject({ verdict: "supported", accepted: false, unansweredDefeaters: [{ id: "uncontrolled_comparison.clinic", claim: "confounded", state: "open", reason, response: null }] });
    expect(propagated(evaluation, "confounded").chain[0]!.reasons).toContain(reason);
    expect(propagated(evaluation, "top")).toMatchObject({ verdict: "supported", accepted: false, unansweredDefeaters: [{ id: "uncontrolled_comparison.clinic", claim: "confounded" }] });
  });
});

describe("controlledBy", () => {
  const confounded = (controlledBy: Entry[]) => claim("confounded", "greater_than", ["far", "low"], { varies: ["dose", "season"], controlledBy });
  const decision = { by: "the Human", on: "2026-12-13", text: "Both clinics followed one protocol." };

  test("answers a factor with a recorded decision: no finding, and the claim is accepted with the decision listed", () => {
    const { evaluation, norms } = run([confounded([{ factor: "clinic", decision }])]);
    expect(uncontrolled(norms)).toEqual([]);
    expect(propagated(evaluation, "confounded")).toMatchObject({ accepted: true, answeredDefeaters: [{ id: "uncontrolled_comparison.clinic", answeredBy: null, decision }] });
  });

  test("answers a factor with a claim only once that claim is accepted, by the same fixed point as a defeater", () => {
    const bound = (op: string) => claim("clinic_bound", op, ["high", "low"], { varies: ["dose"] });
    const answered = run([confounded([{ factor: "clinic", answeredBy: "clinic_bound" }]), bound("greater_than")]);
    expect(uncontrolled(answered.norms)).toEqual([]);
    expect(propagated(answered.evaluation, "confounded")).toMatchObject({ accepted: true, answeredDefeaters: [{ id: "uncontrolled_comparison.clinic", answeredBy: "clinic_bound", decision: null }] });

    const refuted = run([confounded([{ factor: "clinic", answeredBy: "clinic_bound" }]), bound("less_than")]);
    expect(uncontrolled(refuted.norms).map((finding) => finding.subject)).toEqual(["confounded"]);
    expect(propagated(refuted.evaluation, "confounded").accepted).toBe(false);
    expect(propagated(refuted.evaluation, "confounded").unansweredDefeaters[0]!.reason).toBe("the defeater uncontrolled_comparison.clinic is answered by the claim clinic_bound, which is not accepted: it is refuted");
  });

  test("names in answeredBy no claim resting on the comparison: it stays open with the reason", () => {
    const { evaluation } = run([confounded([{ factor: "clinic", answeredBy: "above" }]), claim("above", "greater_than", ["high", "low"], { varies: ["dose"] })].map((held) => (held.id === "confounded" ? { ...held, parents: ["above"] } : held)));
    expect(propagated(evaluation, "confounded").unansweredDefeaters[0]!.reason).toEndWith("the defeater uncontrolled_comparison.clinic is answered by the claim above, which rests on the claim confounded it sits on");
  });

  test("answering one factor leaves the finding naming the others", () => {
    const { norms } = run([claim("confounded", "greater_than", ["far", "low"], { varies: ["dose"], controlledBy: [{ factor: "clinic", decision }] })]);
    expect(uncontrolled(norms).map((finding) => finding.detail)).toEqual(["the claim confounded compares conditions that also differ in season (far = autumn, low = spring), which its varies does not name and its controlledBy does not answer"]);
  });
});

describe("a registry defect", () => {
  const defectsOf = (structure: Built, evaluation: ClaimEvaluation) => [...structure.findings, ...evaluation.findings].filter((finding) => finding.type === "invalid_registry").map((finding) => finding.detail);
  const verdictOf = (evaluation: ClaimEvaluation, id: string) => evaluation.verdicts.find((verdict) => verdict.id === id)!.verdict;

  test("is a varies naming no factor column, leaving the claim untested", () => {
    const { structure, evaluation } = run([claim("bad", "greater_than", ["high", "low"], { varies: ["dosage"] })]);
    expect(defectsOf(structure, evaluation)).toEqual(["the claim bad: varies names dosage, which is no factor column of norms.factors (dose, clinic, season)"]);
    expect(verdictOf(evaluation, "bad")).toBe("untested");
  });

  test("is a malformed controlledBy, leaving the claim untested", () => {
    const cases: [unknown, string][] = [
      ["clinic", 'the claim bad: controlledBy must be a list of objects with factor and either answeredBy (a claim id) or decision (by, on, text), got "clinic"'],
      [[{ factor: "clinic" }], "the claim bad: controlledBy[0] needs answeredBy or decision to answer the factor clinic"],
      [[{ factor: "clinic", decision: { by: "the Human", on: "someday", text: "fine" } }], 'the claim bad: controlledBy[0]: decision.on must be an ISO date such as 2026-12-13, got "someday"'],
      [[{ factor: "ward", answeredBy: "x" }], "the claim bad: controlledBy[0] names the factor ward, which is no factor column of norms.factors (dose, clinic, season)"],
    ];
    for (const [controlledBy, detail] of cases) {
      const { structure, evaluation } = run([claim("bad", "greater_than", ["high", "low"], { controlledBy })]);
      expect(defectsOf(structure, evaluation)).toEqual([detail]);
      expect(verdictOf(evaluation, "bad")).toBe("untested");
    }
  });

  test("is an operand whose condition is not in the factors file, or that has none, leaving the claim untested", () => {
    const { structure, evaluation } = run([claim("alone", "greater_than", ["low", "lone"]), claim("mixed", "greater_than", ["mix", "low"]), claim("pooled", "greater_than", ["all", "low"])], {
      evidence: [...EVIDENCE, { id: "mix", derive: { op: "ratio", of: ["far", "low_n"] } }, { id: "all", query: { file: "data/outcomes.csv", column: "score", aggregate: "mean" } }],
    });
    expect(defectsOf(structure, evaluation)).toEqual([
      "the comparison claim alone cannot be checked against norms.factors: the operand lone: the condition lone is not in the factors file data/design.csv's column arm",
      "the comparison claim mixed cannot be checked against norms.factors: the parts of the derived evidence mix are of the conditions far, low, not one",
      "the comparison claim pooled cannot be checked against norms.factors: the evidence all's query gives no value for the key column arm in its where",
    ]);
    expect(["alone", "mixed", "pooled"].map((id) => verdictOf(evaluation, id))).toEqual(["untested", "untested", "untested"]);
  });

  test("is a malformed norms.factors, which skips the rule", () => {
    const structure = built([claim("bare", "less_than", ["low", "high"])], { norms: { factors: { file: "data/design.json", key: "arm", columns: ["dose"] } } });
    expect(structure.findings.map((finding) => finding.detail)).toContain("the norm setting factors names the JSON file data/design.json; the factors table is read from a CSV file");
    const norms = checkNorms(structure, evaluateClaims(structure, DATA));
    expect(norms.skipped.find((skipped) => skipped.norm === "argument_graph.uncontrolled_comparison")!.reason).toBe("the registry's norm setting factors is malformed");
  });
});

test("with no norms.factors the rule is skipped and no claim is blocked", () => {
  const structure = built([claim("bare", "less_than", ["low", "high"])], { norms: {} });
  const evaluation = evaluateClaims(structure, DATA);
  const norms = checkNorms(structure, evaluation);
  expect(norms.skipped.find((skipped) => skipped.norm === "argument_graph.uncontrolled_comparison")!.reason).toBe("the registry sets no norm setting factors");
  expect(propagated(evaluation, "bare").accepted).toBe(true);
});

test("coverage counts the comparison claims naming no varies, and those left unchecked when no norms.factors is declared", () => {
  const claims = [claim("bare", "less_than", ["low", "high"]), claim("named", "greater_than", ["high", "low"], { varies: ["dose"] }), claim("band", "within", ["far"], { predicate: { op: "within", operands: ["far"], lower: 0, upper: 20 } })];
  const declared = built(claims);
  expect(registryCoverage(declared.registry, declared.document)).toMatchObject({ comparisonsWithoutVaries: { count: 1, ids: ["bare"] }, comparisonsWithoutFactors: { count: 0, ids: [], declared: true } });
  const undeclared = built(claims, { norms: {} });
  expect(registryCoverage(undeclared.registry, undeclared.document)).toMatchObject({ comparisonsWithoutVaries: { count: 1, ids: ["bare"] }, comparisonsWithoutFactors: { count: 2, ids: ["bare", "named"], declared: false } });
});
