// A data pointer resolves (PAPER_REVIEW.md section 10.7): every file, CSV column and JSON path an evidence
// query names, and every path into a file the paper writes as code, exists at the commit, or it is the
// structural finding dead_data_key. The engine reads no file: the caller passes each file's text, its
// absence or why it was not read.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type DataFileRead, deadDataKeys, pointedPaths, reviewStructure, type StructuralReview } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Built = Extract<StructuralReview, { ok: true }>;
const PAPER = "papers/heron/paper.md";

function built(markdown: string, evidence: unknown[] = []): Built {
  const review = reviewStructure(markdown, { claims: [], evidence });
  if (!review.ok) throw new Error(review.error.reason);
  return review;
}

const COUNTS = "lake,herons,season\nmoss,12,spring\nfern,7,autumn\n";
const SUMMARY = JSON.stringify({ total: 19, by_lake: { moss: { herons: 12 }, fern: { herons: 7 } }, seasons: [{ name: "spring" }] });
const FILES = new Map<string, DataFileRead>([
  ["papers/heron/data/counts.csv", { status: "read", text: COUNTS }],
  ["papers/heron/data/summary.json", { status: "read", text: SUMMARY }],
  ["data/shared.csv", { status: "read", text: "site,birds\na,1\n" }],
  ["papers/heron/data/photo.png", { status: "unread", reason: "it is binary" }],
]);
const read = (paths: Iterable<string>) => new Map([...paths].map((file) => [file, FILES.get(file) ?? ({ status: "missing" } as DataFileRead)]));
const findingsOf = (structure: Built) => deadDataKeys(PAPER, structure.registry, structure.document, read(pointedPaths(PAPER, structure.registry, structure.document)));

const csv = (id: string, where: Record<string, string>, column?: string, file = "data/counts.csv") => ({ id, query: { file, where, ...(column ? { column } : {}), aggregate: column ? "value" : "count" } });
const json = (id: string, path: string, file = "data/summary.json") => ({ id, query: { file, path } });

describe("evidence queries", () => {
  test("a query whose file, columns and path exist gives no finding", () => {
    expect(findingsOf(built("# P", [csv("moss", { lake: "moss" }, "herons"), json("total", "total"), json("fern", "by_lake.fern.herons")]))).toEqual([]);
  });

  test("a missing file, a missing column or where key and a JSON path that resolves to nothing are each dead_data_key, once per entry", () => {
    const findings = findingsOf(built("# P", [csv("gone", {}, undefined, "data/none.csv"), csv("col", { pond: "moss", lake: "fern" }, "egrets"), json("deep", "by_lake.reed.herons"), json("idx", "seasons.3.name")]));
    expect(findings.map(({ type, subject, sites }) => ({ type, subject, sites }))).toEqual([
      { type: "dead_data_key", subject: "col", sites: [] },
      { type: "dead_data_key", subject: "deep", sites: [] },
      { type: "dead_data_key", subject: "gone", sites: [] },
      { type: "dead_data_key", subject: "idx", sites: [] },
    ]);
    const detail = (subject: string) => findings.find((finding) => finding.subject === subject)!.detail;
    expect(detail("gone")).toContain("data/none.csv");
    expect(detail("gone")).toContain("missing");
    expect(detail("col")).toContain('"pond", "egrets"');
    expect(detail("col")).toContain("data/counts.csv");
    expect(detail("deep")).toContain("by_lake.reed.herons");
    expect(detail("deep")).toContain('"reed"');
  });

  test("a query whose file leaves the repo is dead_data_key naming the file as written, and the path is never asked for", () => {
    const structure = built("# P", [csv("far", { lake: "moss" }, "herons", "../../../counts.csv")]);
    expect(pointedPaths(PAPER, structure.registry, structure.document)).toEqual([]);
    const findings = findingsOf(structure);
    expect(findings.map(({ type, subject }) => [type, subject])).toEqual([["dead_data_key", "far"]]);
    expect(findings[0]!.detail).toContain("../../../counts.csv is missing at the commit");
  });

  test("an entry no claim uses is checked too", () => {
    expect(findingsOf(built("# P", [json("unused", "nothing.here")])).map((finding) => finding.subject)).toEqual(["unused"]);
  });
});

describe("paths written as code in the paper", () => {
  test("a path into a file, with a column or a key after a colon or a hash, resolves at the commit or is dead_data_key naming the line", () => {
    const markdown = [
      "# P",
      "",
      "Counts are in `data/counts.csv#herons` and `data/summary.json:by_lake.moss.herons`.",
      "The total sits at `data/summary.json:totals` and the egrets in `data/counts.csv:egrets`.",
      "",
      "| Lake | Source |",
      "|---|---|",
      "| moss | `data/missing.json` |",
    ].join("\n");
    const findings = findingsOf(built(markdown));
    expect(findings.map(({ subject, sites }) => ({ subject, sites }))).toEqual([
      { subject: "data/counts.csv:egrets", sites: [4] },
      { subject: "data/missing.json", sites: [8] },
      { subject: "data/summary.json:totals", sites: [4] },
    ]);
    expect(findings.every((finding) => finding.type === "dead_data_key")).toBe(true);
  });

  test("a key in the code span right after the file's, and a <name> segment matching any one key", () => {
    expect(findingsOf(built("# P\n\nThe source is `data/summary.json` and `by_lake.<lake>.herons`."))).toEqual([]);
    const findings = findingsOf(built("# P\n\nThe source is `data/summary.json` and `by_group.<group>.cost`."));
    expect(findings.map(({ subject }) => subject)).toEqual(["data/summary.json:by_group.<group>.cost"]);
  });

  test("a repo-relative path and one relative to the paper both resolve, and a LaTeX \\texttt path is read too", () => {
    expect(findingsOf(built("# P\n\nSee `data/shared.csv:birds` and \\texttt{data/counts.csv:season}."))).toEqual([]);
    expect(findingsOf(built("# P\n\nSee \\texttt{data/counts.csv:moon\\_phase}.")).map(({ subject }) => subject)).toEqual(["data/counts.csv:moon_phase"]);
  });

  test("a path outside the repo, a URL, an absolute path and a code span that is no path are left alone", () => {
    const markdown = "# P\n\nNot checked: `../../../elsewhere/x.csv:a`, `https://example.org/d.json`, `/tmp/x.csv`, `np.mean`, `x = 3`.";
    expect(pointedPaths(PAPER, built(markdown).registry, built(markdown).document)).toEqual([]);
    expect(findingsOf(built(markdown))).toEqual([]);
  });

  test("a file not read is named unread in the detail when a key needs it, and a file with no key is only checked to exist", () => {
    expect(findingsOf(built("# P\n\nThe photo `data/photo.png`."))).toEqual([]);
    const evidence = [json("pic", "a.b", "data/photo.png")];
    expect(findingsOf(built("# P", evidence)).map(({ subject, detail }) => ({ subject, unread: detail.includes("not read: it is binary") }))).toEqual([{ subject: "pic", unread: true }]);
  });
});
