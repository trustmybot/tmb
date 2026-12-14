// A defined term fixes the data filter of its numbers (PAPER_REVIEW.md section 10.4): a made-up survey
// where "churn" means customers whose status is "left". Evidence labelled with the term, or whose number is
// written in a tagged sentence holding it, must filter by the term's where, or it is term_filter_mismatch.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ClaimEvaluation, evaluateClaims, registryCoverage, reviewStructure, type StructuralReview, type Term, termsIn } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Entry = Record<string, unknown>;
type Built = Extract<StructuralReview, { ok: true }>;

const CUSTOMERS = ["region,status,share", "east,left,0.31", "east,paused,0.12", "west,left,0.22", "west,paused,0.09"].join("\n");
const DATA = new Map([["data/customers.csv", CUSTOMERS]]);
const TERMS: Term[] = [
  { id: "churn", words: ["churn", "churned customers"], file: "data/customers.csv", where: { status: "left" } },
  { id: "soft_churn", words: ["soft churn"], file: "data/customers.csv", where: { status: "paused" } },
];

const share = (id: string, where: Entry, label?: string): Entry => ({ id, ...(label === undefined ? {} : { label }), query: { file: "data/customers.csv", where, column: "share", aggregate: "value" } });
const claim = (id: string, operands: string[]): Entry => ({ id, kind: "finding", scope: "in the survey", parents: [], evidence: [], predicate: { op: "greater_than", operands } });

function built(lines: string[], claims: Entry[], evidence: Entry[], terms: readonly unknown[] | null = TERMS): Built {
  const review = reviewStructure(["# Results", "", ...lines].join("\n"), { version: 2, claims, evidence, ...(terms === null ? {} : { terms }) });
  if (!review.ok) throw new Error(`parse failed: ${review.error.reason}`);
  return review;
}

const mismatches = (evaluation: ClaimEvaluation) => evaluation.findings.filter((finding) => finding.type === "term_filter_mismatch").map(({ subject, detail, sites }) => ({ subject, detail, sites }));

describe("termsIn", () => {
  const terms = TERMS;

  test("matches whole words with case ignored", () => {
    expect(termsIn("CHURN rose", terms).map((term) => term.id)).toEqual(["churn"]);
    expect(termsIn("churning rose", terms)).toEqual([]);
  });

  test("matches the longest phrase first, so soft churn is not held to churn", () => {
    expect(termsIn("soft churn rose", terms).map((term) => term.id)).toEqual(["soft_churn"]);
    expect(termsIn("soft churn and churn rose", terms).map((term) => term.id)).toEqual(["churn", "soft_churn"]);
  });
});

describe("an evidence entry held to a term", () => {
  test("by its label, whose query lacks the term's filter, gets term_filter_mismatch naming the term, the evidence and both filters", () => {
    const structure = built(["East leads. <!-- claim: c -->"], [claim("c", ["east", "west"])], [share("east", { region: "east" }, "churn in the east"), share("west", { region: "west", status: "left" }, "churn in the west")]);
    expect(mismatches(evaluateClaims(structure, DATA))).toEqual([
      {
        subject: "churn for east",
        detail: 'the evidence east is labelled "churn in the east", which holds the term churn, defined by status = "left", but its query filters by region = "east", without status = "left"',
        sites: [],
      },
    ]);
  });

  test("by a number written in a tagged sentence holding the term names the sentence and its line", () => {
    const structure = built(["Churn reached .12 in the east. <!-- claim: c -->"], [claim("c", ["east", "west"])], [share("east", { region: "east", status: "paused" }), share("west", { region: "west", status: "left" })]);
    expect(mismatches(evaluateClaims(structure, DATA))).toEqual([
      {
        subject: "churn for east",
        detail: 'the evidence east has a number written in the sentence on line 3, "Churn reached .12 in the east.", which holds the term churn, defined by status = "left", but its query filters by region = "east" and status = "paused", without status = "left"',
        sites: [3],
      },
    ]);
  });

  test("by a number is held only to the terms of the clause it is written in", () => {
    const structure = built(["Churn was rare in the west; the east reached .12. <!-- claim: c -->"], [claim("c", ["east", "west"])], [share("east", { region: "east", status: "paused" }), share("west", { region: "west", status: "left" })]);
    expect(mismatches(evaluateClaims(structure, DATA))).toEqual([]);
  });

  test("by a longer registered phrase is held to that term, not the shorter one", () => {
    const structure = built(["Soft churn reached .12 in the east. <!-- claim: c -->"], [claim("c", ["east", "west"])], [share("east", { region: "east", status: "paused" }, "soft churn in the east"), share("west", { region: "west", status: "paused" })]);
    const evaluation = evaluateClaims(structure, DATA);
    expect(mismatches(evaluation)).toEqual([]);
    expect(evaluation.terms.map(({ term, evidence, line }) => `${term}:${evidence}:${line}`)).toEqual(["soft_churn:east:null", "soft_churn:east:3"]);
  });

  test("whose query holds every pair of the term's where gets none", () => {
    const structure = built(["Churn reached .31 in the east. <!-- claim: c -->"], [claim("c", ["east", "west"])], [share("east", { region: "east", status: "left" }, "churn in the east"), share("west", { region: "west", status: "left" })]);
    expect(mismatches(evaluateClaims(structure, DATA))).toEqual([]);
  });

  test("is only one that queries the term's file", () => {
    const other = { id: "east", label: "churn in the east", query: { file: "data/other.csv", where: { region: "east" }, column: "share", aggregate: "value" } };
    const structure = built(["East leads. <!-- claim: c -->"], [claim("c", ["east", "west"])], [other, share("west", { region: "west", status: "left" })]);
    expect(mismatches(evaluateClaims(structure, new Map([...DATA, ["data/other.csv", "region,share\neast,0.4"]])))).toEqual([]);
  });
});

describe("the terms list", () => {
  test("rejects a malformed term as a registry defect", () => {
    const structure = built([], [], [], [{ id: "churn", words: [], file: "data/customers.csv", where: { status: "left" } }, { id: "x", words: ["x"], file: "data/x.json", where: { a: 1 } }]);
    expect(structure.findings.filter((finding) => finding.type === "invalid_registry").map((finding) => finding.subject)).toEqual(["churn", "x"]);
  });

  test("is counted in coverage, which says when none is declared", () => {
    const declared = built([], [], []);
    expect(registryCoverage(declared.registry, declared.document).terms).toEqual({ count: 2, ids: ["churn", "soft_churn"], declared: true });
    const none = built([], [], [], null);
    expect(registryCoverage(none.registry, none.document).terms).toEqual({ count: 0, ids: [], declared: false });
  });
});
