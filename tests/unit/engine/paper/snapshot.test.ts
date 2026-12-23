// The review snapshot: built from the review's values, written as canonical JSON with one node, edge,
// claim and input per line, read back with its version checked, and compared input by input.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { buildSnapshot, changedInputs, readSnapshot, serializeSnapshot, snapshotPathOf } from "../../../../src/engine/paper/index.ts";
import type { ArgumentGraph, ClaimReview } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const GRAPH: ArgumentGraph = {
  nodes: [
    { id: "e1", kind: "evidence", entry: { id: "e1", label: "Opus" } },
    { id: "c2", kind: "claim", entry: { id: "c2", kind: "finding" }, sentences: [{ line: 3, text: "B." }] },
    { id: "c1", kind: "claim", entry: { kind: "finding", id: "c1" }, sentences: [{ line: 2, text: "A." }] },
  ],
  edges: [
    { from: "e1", to: "c2", kind: "supports" },
    { from: "e1", to: "c1", kind: "supports" },
  ],
  untested: [],
};

const review = (id: string, verdict: ClaimReview["verdict"], accepted: boolean, fingerprint: string | null): ClaimReview =>
  ({ id, verdict, accepted, fingerprint, status: "untested", chain: [], unansweredDefeaters: [], answeredDefeaters: [], sentences: [], sentencesNotVerified: [], wrongNumbers: [], staleConfirmations: [], numbers: [] }) as ClaimReview;

const built = () =>
  buildSnapshot({
    paper: "papers/p.md",
    registry: "papers/claims.json",
    inputs: { "papers/p.md": "bbb", "papers/claims.json": "aaa" },
    graph: GRAPH,
    verdicts: [{ id: "c1", verdict: "supported", reasons: [] }],
    claims: [review("c2", "untested", false, "f2"), review("c1", "supported", true, "f1")],
  });

describe("snapshotPathOf", () => {
  test("puts the snapshot beside the paper, its extension replaced", () => {
    expect(snapshotPathOf("papers/study/paper.md")).toBe("papers/study/paper.review.json");
    expect(snapshotPathOf("papers/v1.2/paper")).toBe("papers/v1.2/paper.review.json");
  });
});

describe("serializeSnapshot", () => {
  test("writes sorted keys and lists with one node, edge, claim and input per line", () => {
    expect(serializeSnapshot(built())).toBe(
      [
        "{",
        '  "claims": [',
        '    {"accepted":true,"finalVerdict":"supported","fingerprint":"f1","id":"c1","verdict":"supported"},',
        '    {"accepted":false,"finalVerdict":"untested","fingerprint":"f2","id":"c2","verdict":"untested"}',
        "  ],",
        '  "edges": [',
        '    {"from":"e1","kind":"supports","to":"c1"},',
        '    {"from":"e1","kind":"supports","to":"c2"}',
        "  ],",
        '  "inputs": {',
        '    "papers/claims.json": "aaa",',
        '    "papers/p.md": "bbb"',
        "  },",
        '  "nodes": [',
        '    {"entry":{"id":"c1","kind":"finding"},"id":"c1","kind":"claim"},',
        '    {"entry":{"id":"c2","kind":"finding"},"id":"c2","kind":"claim"},',
        '    {"entry":{"id":"e1","label":"Opus"},"id":"e1","kind":"evidence"}',
        "  ],",
        '  "paper": "papers/p.md",',
        '  "registry": "papers/claims.json",',
        '  "version": 1',
        "}",
        "",
      ].join("\n"),
    );
  });

  test("is valid JSON that reads back to the same bytes", () => {
    const text = serializeSnapshot(built());
    const read = readSnapshot(text);
    expect(read.ok && serializeSnapshot(read.snapshot)).toBe(text);
  });

  test("writes an empty list on one line", () => {
    expect(serializeSnapshot({ ...built(), edges: [] })).toContain('  "edges": [],\n');
  });
});

describe("readSnapshot", () => {
  test("refuses text that is not JSON, another version or another shape, saying why", () => {
    for (const [text, said] of [
      ["{", "not valid JSON"],
      ["[]", "not a JSON object"],
      ['{"version":2}', "version 2 is unknown"],
      ['{"paper":"p.md"}', "version null is unknown"],
      ['{"version":1,"paper":"p.md","registry":"c.json","inputs":{"p.md":1},"nodes":[],"edges":[],"claims":[]}', "inputs"],
      ['{"version":1,"paper":"p.md","registry":"c.json","inputs":{},"nodes":{},"edges":[],"claims":[]}', "not lists"],
    ] as const) {
      const read = readSnapshot(text);
      expect(read.ok).toBe(false);
      if (!read.ok) expect(read.reason).toContain(said);
    }
  });
});

describe("changedInputs", () => {
  test("names the inputs whose hash differs or that only one side holds, sorted", () => {
    expect(changedInputs({ a: "1", b: "2", c: "3" }, { a: "1", b: "9", d: "4" })).toEqual(["b", "c", "d"]);
    expect(changedInputs({ a: "1" }, { a: "1" })).toEqual([]);
  });
});
