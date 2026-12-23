// comparePaperReviews: the difference of one paper's review at two commits, pure and sorted, and
// renderComparison, its Markdown with the flips first.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ClaimRegistry, type ClaimReview, type ComparedSide, comparePaperReviews, comparisonCounts, type LayeredFinding, type RegistryClaim, renderComparison } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const entry = (id: string, fields: Partial<RegistryClaim> = {}): RegistryClaim => ({ id, kind: "finding", scope: "all", parents: [], evidence: ["x"], predicate: { op: "less_than", operands: ["x", "y"] }, ...fields });

const review = (id: string, fields: Partial<ClaimReview> = {}): ClaimReview => ({
  id,
  status: "supported_accepted",
  verdict: "supported",
  accepted: true,
  fingerprint: `fp-${id}`,
  chain: [],
  unansweredDefeaters: [],
  answeredDefeaters: [],
  sentences: [{ line: 3, text: `${id} holds.`, status: "verified", reason: "confirmed" }],
  sentencesNotVerified: [],
  wrongNumbers: [],
  staleConfirmations: [],
  numbers: [],
  ...fields,
});

const finding = (type: string, subject: string, line = 1): LayeredFinding => ({ layer: "structural", type, subject, detail: `${type} on ${subject}`, lines: [line] });

function side(commit: string, claims: RegistryClaim[], reviews: ClaimReview[], extra: Partial<ComparedSide> = {}): ComparedSide {
  const registry = { claims, evidence: [], arguments: [], context: [], defeaters: [], norms: {}, version: 1 } as unknown as ClaimRegistry;
  return {
    commit,
    paper: "paper.md",
    registry,
    claims: reviews,
    verdicts: reviews.map((held) => ({ id: held.id, verdict: held.verdict, reasons: [] })),
    evidence: [
      { id: "x", resolved: true, value: 1, rows: 1 },
      { id: "y", resolved: true, value: 2, rows: 1 },
    ],
    graph: { nodes: claims.map((claim) => ({ id: claim.id, kind: "claim" as const, entry: claim })), edges: [], untested: [] },
    findings: [],
    ...extra,
  };
}

describe("comparePaperReviews", () => {
  test("a side compared with itself shows no change, every claim unchanged by id alone", () => {
    const one = side("aaa", [entry("c1"), entry("c2")], [review("c2"), review("c1")], { findings: [finding("missing_path", "a.md")] });
    const comparison = comparePaperReviews(one, one);
    expect(comparison.claims).toEqual({ added: [], removed: [], changed: [], unchanged: ["c1", "c2"] });
    expect(comparison.flips).toEqual([]);
    expect(comparison.graph).toEqual({ nodes: { added: [], removed: [] }, edges: { added: [], removed: [] } });
    expect(comparison.findings).toEqual({ appeared: [], gone: [] });
  });

  test("lists the claims added and removed, sorted, and the graph's nodes and edges added and removed", () => {
    const before = side("aaa", [entry("c2"), entry("c1")], [review("c2"), review("c1")], {
      graph: { nodes: [{ id: "c1", kind: "claim", entry: entry("c1") }, { id: "c2", kind: "claim", entry: entry("c2") }], edges: [{ from: "c2", to: "c1", kind: "supports" }], untested: [] },
    });
    const after = side("bbb", [entry("c1"), entry("c4"), entry("c3")], [review("c4"), review("c1"), review("c3")], {
      graph: { nodes: [{ id: "c1", kind: "claim", entry: entry("c1") }, { id: "c3", kind: "claim", entry: entry("c3") }, { id: "x", kind: "evidence", entry: { id: "x" } }], edges: [{ from: "x", to: "c1", kind: "supports" }], untested: [] },
    });
    const comparison = comparePaperReviews(before, after);
    expect(comparison.before).toEqual({ commit: "aaa", paper: "paper.md" });
    expect(comparison.after).toEqual({ commit: "bbb", paper: "paper.md" });
    expect(comparison.claims.added).toEqual(["c3", "c4"]);
    expect(comparison.claims.removed).toEqual(["c2"]);
    expect(comparison.claims.unchanged).toEqual(["c1"]);
    expect(comparison.graph.nodes).toEqual({ added: [{ id: "c3", kind: "claim" }, { id: "x", kind: "evidence" }], removed: [{ id: "c2", kind: "claim" }] });
    expect(comparison.graph.edges).toEqual({ added: [{ from: "x", to: "c1", kind: "supports" }], removed: [{ from: "c2", to: "c1", kind: "supports" }] });
  });

  test("a changed claim carries each differing part before and after, and only those", () => {
    const before = side("aaa", [entry("c1", { scope: "all", defeaters: ["d1"] }), entry("s1", { parents: [] })], [
      review("c1", { unansweredDefeaters: [{ id: "d1", claim: "c1", state: "open", reason: "no answer", response: null, raisedBy: "author" }], accepted: false, status: "supported_not_accepted" }),
      review("s1"),
    ]);
    const after = side(
      "bbb",
      [entry("c1", { scope: "some", defeaters: ["d1"], predicate: { op: "less_than", operands: ["x", "z"] } }), entry("s1", { parents: ["c1"] })],
      [
        review("c1", {
          fingerprint: "fp-c1-new",
          verdict: "refuted",
          status: "refuted",
          accepted: false,
          answeredDefeaters: [{ id: "d1", answeredBy: null, decision: { by: "the Human", on: "2026-12-13", text: "fine" }, raisedBy: "author" }],
          sentences: [{ line: 9, text: "c1 holds.", status: "verified", reason: "confirmed" }, { line: 4, text: "c1 holds less.", status: "unverified", reason: "no person" }],
        }),
        review("s1"),
      ],
      { evidence: [{ id: "x", resolved: true, value: 1.5, rows: 1 }, { id: "y", resolved: true, value: 2, rows: 1 }, { id: "z", resolved: false, reason: "no rows" }] },
    );
    const [change] = comparePaperReviews(before, after).claims.changed;
    expect(change).toEqual({
      id: "c1",
      fingerprint: { before: "fp-c1", after: "fp-c1-new" },
      entry: [
        { field: "predicate", before: { op: "less_than", operands: ["x", "y"] }, after: { op: "less_than", operands: ["x", "z"] } },
        { field: "scope", before: "all", after: "some" },
      ],
      sentences: { added: [{ line: 4, text: "c1 holds less.", status: "unverified", reason: "no person" }], removed: [] },
      operands: [
        { id: "x", before: { value: 1 }, after: { value: 1.5 } },
        { id: "y", before: { value: 2 }, after: null },
        { id: "z", before: null, after: { unresolved: "no rows" } },
      ],
      defeaters: [{ id: "d1", before: "open", after: "answered" }],
      subClaims: { added: ["s1"], removed: [] },
      verdict: { before: "supported", after: "refuted" },
      finalVerdict: { before: "supported", after: "refuted" },
      accepted: null,
    });
  });

  test("a sentence whose status changed is removed with its old status and added with its new one; one that only moved lines is no change", () => {
    const before = side("aaa", [entry("c1")], [review("c1", { sentences: [{ line: 3, text: "c1 holds.", status: "unverified", reason: "no person" }] })]);
    const moved = side("bbb", [entry("c1")], [review("c1", { sentences: [{ line: 30, text: "c1 holds.", status: "unverified", reason: "no person" }] })]);
    expect(comparePaperReviews(before, moved).claims.unchanged).toEqual(["c1"]);
    const confirmed = side("ccc", [entry("c1")], [review("c1", { sentences: [{ line: 3, text: "c1 holds.", status: "verified", reason: "confirmed" }] })]);
    expect(comparePaperReviews(before, confirmed).claims.changed[0]!.sentences).toEqual({
      added: [{ line: 3, text: "c1 holds.", status: "verified", reason: "confirmed" }],
      removed: [{ line: 3, text: "c1 holds.", status: "unverified", reason: "no person" }],
    });
  });

  test("lists the claims whose final verdict or acceptance flipped with both values, and not a claim whose own verdict alone changed", () => {
    const before = side("aaa", [entry("c1"), entry("c2"), entry("c3")], [review("c1"), review("c2"), review("c3", { verdict: "untested", status: "untested", accepted: false })]);
    const after = side("bbb", [entry("c1"), entry("c2"), entry("c3")], [
      review("c1", { verdict: "refuted", status: "refuted", accepted: false }),
      review("c2", { accepted: false, status: "supported_not_accepted" }),
      review("c3", { verdict: "untested", status: "untested", accepted: false }),
    ]);
    after.verdicts = [{ id: "c1", verdict: "refuted", reasons: [] }, { id: "c2", verdict: "supported", reasons: [] }, { id: "c3", verdict: "refuted", reasons: [] }];
    const comparison = comparePaperReviews(before, after);
    expect(comparison.flips).toEqual([
      { id: "c1", finalVerdict: { before: "supported", after: "refuted" }, accepted: { before: true, after: false } },
      { id: "c2", finalVerdict: { before: "supported", after: "supported" }, accepted: { before: true, after: false } },
    ]);
    expect(comparison.claims.changed.map((change) => change.id)).toEqual(["c1", "c2", "c3"]);
    expect(comparison.claims.changed[2]!.verdict).toEqual({ before: "untested", after: "refuted" });
  });

  test("lists the findings that appeared and went away, matched by layer, type and subject, not by line", () => {
    const before = side("aaa", [], [], { findings: [finding("missing_path", "a.md", 3), finding("missing_path", "b.md")] });
    const after = side("bbb", [], [], { findings: [finding("missing_path", "a.md", 7), finding("count_mismatch", "three models"), { layer: "semantic", type: "missing_path", subject: "b.md", detail: "", lines: [] }] });
    expect(comparePaperReviews(before, after).findings).toEqual({
      appeared: [finding("count_mismatch", "three models"), { layer: "semantic", type: "missing_path", subject: "b.md", detail: "", lines: [] }],
      gone: [finding("missing_path", "b.md")],
    });
  });

  test("the counts follow the comparison", () => {
    const before = side("aaa", [entry("c1"), entry("c2")], [review("c1"), review("c2")], { findings: [finding("missing_path", "a.md")] });
    const after = side("bbb", [entry("c1"), entry("c3")], [review("c1", { accepted: false, status: "supported_not_accepted" }), review("c3")]);
    expect(comparisonCounts(comparePaperReviews(before, after))).toEqual({
      claims: { added: 1, removed: 1, changed: 1, unchanged: 0 },
      flips: 1,
      nodes: { added: 1, removed: 1 },
      edges: { added: 0, removed: 0 },
      findings: { appeared: 0, gone: 1 },
    });
  });
});

describe("renderComparison", () => {
  const before = side("aaa", [entry("c1"), entry("c2")], [review("c1"), review("c2")], { findings: [finding("missing_path", "a|b.md")] });
  const after = side("bbb", [entry("c1", { scope: "some" }), entry("c3")], [review("c1", { verdict: "refuted", status: "refuted", accepted: false, fingerprint: "fp-c1-new" }), review("c3")]);

  test("states the flips first, then the claims, each changed claim's parts, the graph and the findings", () => {
    const markdown = renderComparison(comparePaperReviews(before, after));
    expect(markdown).toContain("# Paper comparison: paper.md\n\n- Base: `aaa`, paper `paper.md`\n- Compared: `bbb`, paper `paper.md`\n- Claims: 1 added, 1 removed, 1 changed, 0 unchanged\n- Flips: 1\n");
    expect(markdown.indexOf("## Flips (1)")).toBeLessThan(markdown.indexOf("## Claims"));
    expect(markdown).toContain("## Flips (1)\n\n- `c1`: supported → refuted, accepted → not accepted\n");
    expect(markdown).toContain("- Added: `c3`\n- Removed: `c2`\n- Changed: `c1`\n- Unchanged: none\n");
    expect(markdown).toContain('### c1\n\n- Final verdict: supported → refuted\n- Acceptance: accepted → not accepted\n- Own verdict: supported → refuted\n- Registry field `scope`: `"all"` → `"some"`\n- Fingerprint: `fp-c1` → `fp-c1-new`\n');
    expect(markdown).toContain("- Node added: claim `c3`\n- Node removed: claim `c2`\n");
    expect(markdown).toContain("### Appeared (0)\n\nNone.\n\n### Gone (1)\n\n| Layer | Type | Subject | Detail | Lines |\n|---|---|---|---|---|\n| structural | missing_path | a\\|b.md | missing_path on a\\|b.md | 1 |\n");
  });

  test("the same input renders the same bytes, and a side compared with itself has no flips", () => {
    expect(renderComparison(comparePaperReviews(before, after))).toBe(renderComparison(comparePaperReviews(before, after)));
    expect(renderComparison(comparePaperReviews(before, before))).toContain("## Flips (0)\n\nNone.\n");
  });
});
