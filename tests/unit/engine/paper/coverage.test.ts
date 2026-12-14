// The registry's coverage: each count with the sorted ids it counts, the bounds a person typed in, and
// the claims with no written number compared only when the data's numbers are given.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type NumberMatch, registryCoverage, reviewStructure, type StructuralReview } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Built = Extract<StructuralReview, { ok: true }>;

function reviewed(markdown: string, registry: unknown): Built {
  const review = reviewStructure(markdown, registry);
  if (!review.ok) throw new Error(`parse failed: ${review.error.reason}`);
  return review;
}

const claim = (id: string, fields: Record<string, unknown> = {}) => ({ id, kind: "finding", scope: "at high effort", parents: [], evidence: [], ...fields });

const PAPER = [
  "# Effort",
  "",
  "Opus had the lowest rate, .71 for Opus. <!-- claim: lowest -->",
  "The rate stayed in its band. <!-- claim: band -->",
  "The band held again. <!-- claim: band -->",
  "Teams should use Opus. <!-- claim: advice -->",
  "Little changed across runs. <!-- claim: stable -->",
].join("\n");

const REGISTRY = {
  claims: [
    claim("lowest", { parents: ["advice"], evidence: ["opus", "haiku"], defeaters: ["blinding", "warm"], predicate: { op: "lowest_of", operands: ["opus", "haiku"] } }),
    claim("band", { evidence: ["opus"], predicate: { op: "within", operands: ["opus"], lower: 0.7, upper: 0.72 } }),
    claim("advice", { kind: "recommendation", predicate: { op: "less_than", operands: ["opus", 0.8] } }),
    claim("stable", { parents: ["advice"], predicate: { op: "changes_by_at_most", operands: ["opus", "haiku"], threshold: 0.02, reason: "noise" } }),
    claim("same", { predicate: { op: "equals", operands: ["opus", "haiku"], tolerance: 0.05 } }),
  ],
  evidence: [{ id: "opus", label: "Opus" }, { id: "haiku" }, { id: "sonnet", label: " " }],
  defeaters: [{ id: "warm", answer: "Each run started cold." }, { id: "blinding", answer: "" }],
};

const count = (...ids: string[]) => ({ count: ids.length, ids });

describe("registryCoverage", () => {
  test("counts each part of the registry the paper leans on, each with its sorted ids", () => {
    const { registry, document } = reviewed(PAPER, REGISTRY);
    const coverage = registryCoverage(registry, document);
    expect(coverage.claimsByKind).toEqual({ finding: count("band", "lowest", "same", "stable"), recommendation: count("advice") });
    expect(coverage.withSubClaims).toEqual(count("advice"));
    expect(coverage.withoutDefeaters).toEqual(count("advice", "band", "same", "stable"));
    expect(coverage.defeaters).toEqual(count("blinding", "warm"));
    expect(coverage.unansweredDefeaters).toEqual(count("blinding"));
    expect(coverage.unlabelledEvidence).toEqual(count("haiku", "sonnet"));
    expect(coverage.taggedOnNoSentence).toEqual(count("same"));
    expect(coverage.taggedOnSeveralSentences).toEqual(count("band"));
  });

  test("lists each literal bound a predicate holds with its claim, and none for an operator over evidence alone", () => {
    const { registry, document } = reviewed(PAPER, REGISTRY);
    expect(registryCoverage(registry, document).thresholdsToConfirm).toEqual({
      count: 5,
      ids: ["advice", "band", "same", "stable"],
      bounds: [
        { claim: "advice", op: "less_than", field: "operands[1]", value: 0.8 },
        { claim: "band", op: "within", field: "lower", value: 0.7 },
        { claim: "band", op: "within", field: "upper", value: 0.72 },
        { claim: "same", op: "equals", field: "tolerance", value: 0.05 },
        { claim: "stable", op: "changes_by_at_most", field: "threshold", value: 0.02 },
      ],
    });
  });

  test("lists the claims with no written number compared only when given the numbers compared", () => {
    const { registry, document } = reviewed(PAPER, REGISTRY);
    expect("noNumberCompared" in registryCoverage(registry, document)).toBe(false);
    const numbers: NumberMatch[] = [
      { line: 3, text: ".71", format: "apa_decimal", operands: ["opus"] },
      { line: 7, text: ".9", format: "apa_decimal", operands: [] },
    ];
    expect(registryCoverage(registry, document, numbers).noNumberCompared).toEqual(count("advice", "band", "same", "stable"));
    const onOtherLine: NumberMatch[] = [{ line: 1, text: ".71", format: "apa_decimal", operands: ["opus"] }];
    expect(registryCoverage(registry, document, onOtherLine).noNumberCompared).toEqual(count("advice", "band", "lowest", "same", "stable"));
  });

  test("an empty registry counts nothing", () => {
    const { registry, document } = reviewed("# Empty\n", {});
    const coverage = registryCoverage(registry, document, []);
    expect(coverage.claimsByKind).toEqual({ finding: count(), recommendation: count() });
    expect(coverage.noNumberCompared).toEqual(count());
    expect(coverage.thresholdsToConfirm).toEqual({ count: 0, ids: [], bounds: [] });
  });

  test("gives the same bytes whatever order the registry lists its entries in", () => {
    const first = reviewed(PAPER, REGISTRY);
    const reversed = reviewed(PAPER, { claims: [...REGISTRY.claims].reverse(), evidence: [...REGISTRY.evidence].reverse(), defeaters: [...REGISTRY.defeaters].reverse() });
    expect(JSON.stringify(registryCoverage(reversed.registry, reversed.document, []))).toBe(JSON.stringify(registryCoverage(first.registry, first.document, [])));
  });
});
