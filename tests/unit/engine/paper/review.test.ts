// The structural layer end to end: the argument graph built by code from the claim tags and the
// registry, each structural check with its lines, and a defect leaving only its claim untested.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Finding, reviewStructure, serializeArgumentGraph, type StructuralReview } from "../../../../src/engine/paper/index.ts";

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
  "Opus had the lowest false-alarm rate. <!-- claim: lowest -->",
  "The rate was .12 at high effort. <!-- claim: rate -->",
  "Effort matters. <!-- claim: main -->",
  "Teams should use high effort. <!-- claim: advice -->",
].join("\n");

const REGISTRY = {
  claims: [
    claim("main", { parents: [] }),
    claim("lowest", { parents: ["main"], evidence: ["rates"], argument: "holm", context: ["labels"], defeaters: ["blinding"] }),
    claim("rate", { parents: ["main"], evidence: ["rates"] }),
    claim("advice", { kind: "recommendation", parents: [], evidence: [], context: ["labels"] }),
  ],
  evidence: [{ id: "rates", query: "rates by model" }],
  arguments: [{ id: "holm" }],
  context: [{ id: "labels" }],
  defeaters: [{ id: "blinding" }],
};

const typesOf = (findings: Finding[]) => findings.map(({ type, subject, sites }) => ({ type, subject, sites }));

describe("the argument graph", () => {
  test("is built from the claim tags and the registry: claim, argument, evidence, context and defeater nodes and their edges", () => {
    const review = reviewed(PAPER, REGISTRY);
    expect(review.findings).toEqual([]);
    expect(review.graph.nodes.map(({ id, kind }) => `${kind}:${id}`)).toEqual(["claim:advice", "claim:lowest", "claim:main", "claim:rate", "argument:holm", "evidence:rates", "context:labels", "defeater:blinding"]);
    expect(review.graph.edges).toEqual([
      { from: "blinding", to: "lowest", kind: "attacks" },
      { from: "holm", to: "lowest", kind: "supports" },
      { from: "labels", to: "advice", kind: "applies_to" },
      { from: "labels", to: "lowest", kind: "applies_to" },
      { from: "lowest", to: "main", kind: "supports" },
      { from: "rate", to: "main", kind: "supports" },
      { from: "rates", to: "lowest", kind: "supports" },
      { from: "rates", to: "rate", kind: "supports" },
    ]);
    expect(review.graph.nodes.find((node) => node.id === "lowest")!.sentences).toEqual([{ line: 3, text: "Opus had the lowest false-alarm rate." }]);
    expect(review.graph.nodes.find((node) => node.id === "rates")!.entry).toEqual({ id: "rates", query: "rates by model" });
    expect(review.graph.untested).toEqual([]);
  });

  test("serializes byte-identically for the same input, whatever order the registry lists its entries in", () => {
    const first = serializeArgumentGraph(reviewed(PAPER, REGISTRY).graph);
    const again = serializeArgumentGraph(reviewed(PAPER, structuredClone(REGISTRY)).graph);
    const shuffled = serializeArgumentGraph(reviewed(PAPER, { ...REGISTRY, claims: [...REGISTRY.claims].reverse() }).graph);
    expect(again).toBe(first);
    expect(shuffled).toBe(first);
    expect(JSON.parse(first).nodes).toHaveLength(8);
  });
});

describe("the structural checks", () => {
  test("report an unresolved citation and an uncited reference, with their lines", () => {
    const review = reviewed(["As shown [1, 4]. <!-- claim: a -->", "", "## References", "", "[1] One.", "", "[2] Two."].join("\n"), { claims: [claim("a")] });
    expect(typesOf(review.findings)).toEqual([
      { type: "unresolved_citation", subject: "[4]", sites: [1] },
      { type: "uncited_reference", subject: "[2]", sites: [7] },
    ]);
  });

  test("report a caption never referred to and a cross-reference to a table or figure with no caption", () => {
    const markdown = ["Table 1 holds it. <!-- claim: a -->", "Figure 3 shows it. <!-- claim: b -->", "", "**Table 1.** *Rates.*", "", "**Figure 2.** *A plot.*"].join("\n");
    const review = reviewed(markdown, { claims: [claim("a"), claim("b")] });
    expect(typesOf(review.findings)).toEqual([
      { type: "unused_caption", subject: "Figure 2", sites: [6] },
      { type: "dangling_cross_reference", subject: "Figure 3", sites: [2] },
    ]);
  });

  test("report a claim tag naming no registry claim and a registry claim no sentence tags", () => {
    const review = reviewed("It rose. <!-- claim: ghost -->", { claims: [claim("orphan")] });
    expect(typesOf(review.findings)).toEqual([
      { type: "unknown_claim_tag", subject: "ghost", sites: [1] },
      { type: "untagged_claim", subject: "orphan", sites: [] },
    ]);
  });

  test("report an untagged prose sentence holding a claim marker, never one in a caption, table, heading or reference", () => {
    const markdown = [
      "## The highest rates",
      "",
      "Opus had the lowest rate.",
      "The rate was .93 overall.",
      "Teams should check.",
      "This one is plain.",
      "",
      "**Table 1.** *More is better.* See it.",
      "",
      "| Model | Most |",
      "|---|---|",
      "| Opus | .5 |",
      "",
      "Table 1 is here. <!-- claim: a -->",
      "",
      "## References",
      "",
      "[1] Every author. 2024. All of it.",
    ].join("\n");
    const review = reviewed(markdown, { claims: [claim("a")] });
    expect(review.findings.filter((finding) => finding.type === "untagged_claim_sentence").map(({ subject, detail, sites }) => ({ subject, detail, sites }))).toEqual([
      { subject: "Opus had the lowest rate.", detail: 'the sentence holds the claim markers "lowest" but carries no claim tag', sites: [3] },
      { subject: "Teams should check.", detail: 'the sentence holds the claim markers "should" but carries no claim tag', sites: [5] },
      { subject: "The rate was .93 overall.", detail: 'the sentence holds the claim markers "a number" but carries no claim tag', sites: [4] },
    ]);
  });

  test("report every registry defect beside the document's", () => {
    const review = reviewed("A. <!-- claim: a -->\nB. <!-- claim: b -->", { claims: [claim("a", { parents: ["b"] }), claim("b", { parents: ["a"] })] });
    expect(typesOf(review.findings)).toEqual([{ type: "claim_cycle", subject: "a, b", sites: [] }]);
  });
});

describe("a structural defect", () => {
  test("leaves its claim out of the graph, reported untested, and every other claim is still built", () => {
    const markdown = [PAPER, "Haiku was worse [7]. <!-- claim: haiku -->", "The rate was flat. <!-- claim: ghost -->"].join("\n");
    const registry = {
      ...REGISTRY,
      claims: [...REGISTRY.claims, claim("haiku", { parents: ["main"], evidence: ["rates"] }), claim("untagged", { parents: ["main"] }), claim("broken", { evidence: ["nowhere"] })],
    };
    const review = reviewed(markdown, registry);
    expect(review.graph.untested).toEqual([
      { id: "broken", reasons: ["unknown_id", "untagged_claim"] },
      { id: "ghost", reasons: ["unknown_claim_tag"] },
      { id: "haiku", reasons: ["unresolved_citation"] },
      { id: "untagged", reasons: ["untagged_claim"] },
    ]);
    const claims = review.graph.nodes.filter((node) => node.kind === "claim").map((node) => node.id);
    expect(claims).toEqual(["advice", "lowest", "main", "rate"]);
    expect(review.graph.edges.some((edge) => ["haiku", "untagged", "broken", "ghost"].includes(edge.from) || ["haiku", "untagged", "broken", "ghost"].includes(edge.to))).toBe(false);
    expect(review.graph.edges).toHaveLength(8);
  });

  test("never stops the layer; only a source with no document graph does, and it says why", () => {
    expect(reviewStructure("Text.\n```\nopen", REGISTRY)).toEqual({ ok: false, error: { line: 2, reason: expect.stringContaining("never closed") } });
    const review = reviewed(PAPER, "not a registry");
    expect(review.findings.map((finding) => finding.type)).toEqual(["invalid_registry", "unknown_claim_tag", "unknown_claim_tag", "unknown_claim_tag", "unknown_claim_tag"]);
    expect(review.graph.nodes).toEqual([]);
  });
});
