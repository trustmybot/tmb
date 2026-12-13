// The rules merge: the scan's mechanical findings and the judgment agents' findings in one list of
// items, findings that share a site joined, every id, site and text kept, the same bytes each run.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError } from "../../../../src/engine/platform/index.ts";
import { type MergedItem, mergeRules, scanRules, writeRulesScan } from "../../../../src/engine/rules/index.ts";
import { makeFixtureRepo, PAGES, RECORD, TOOLS } from "./fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let repo: string;
let out: string;

beforeEach(() => {
  repo = makeFixtureRepo("tmb-rules-merge-");
  writeRulesScan(repo, scanRules({ dir: repo, commit: "main", vocabulary: "docs/keys.md", tools: TOOLS, record: RECORD, out: "scan" }));
  out = path.join(repo, "scan");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

const lineOf = (page: string, text: string) => PAGES[page]!.split("\n").indexOf(text) + 1;
const WATCHER_A = { page: "docs/a.md", line: lineOf("docs/a.md", "The watcher is the old name.") };
const PUSH_A = { page: "docs/a.md", line: lineOf("docs/a.md", "The listener only runs on push.") };
const PUSH_B = { page: "docs/b.md", line: lineOf("docs/b.md", "The listener only runs on push.") };

function writeFindings(file: string, rows: readonly unknown[]): void {
  mkdirSync(path.join(out, "findings"), { recursive: true });
  writeFileSync(path.join(out, "findings", file), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

const items = (): MergedItem[] =>
  readFileSync(path.join(out, "items.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

describe("rules merge", () => {
  test("joins findings that share a site, through a chain of sites, keeping every id, site and text, the mechanical ones included", () => {
    writeFindings("terms.jsonl", [
      { id: "t1", check: "terms", kind: "fix", sites: [WATCHER_A], keys: ["listener"], text: "the old name" },
      { id: "t2", check: "terms", kind: "question", sites: [PUSH_A, PUSH_B], keys: ["listener"], text: "only on push?" },
    ]);
    writeFindings("absolutes.jsonl", [{ id: "a1", check: "absolutes", kind: "fix", sites: [PUSH_B], keys: [], text: "never on pull" }]);
    const summary = mergeRules(repo, "scan");
    expect(summary).toEqual({
      out: "scan",
      sources: [
        { file: "mechanical.jsonl", findings: 5 },
        { file: "findings/absolutes.jsonl", findings: 1 },
        { file: "findings/terms.jsonl", findings: 2 },
      ],
      findingsIn: 8,
      itemsOut: 6,
      merged: 2,
      everyIdOnce: true,
    });
    const written = items();
    const withId = (id: string) => written.find((item) => item.ids.includes(id))!;
    expect(withId("t1").ids).toEqual(["mech:retired_name:watcher", "t1"]);
    expect(withId("t1").sites).toContainEqual(WATCHER_A);
    expect(withId("t1").findings.map((finding) => finding.text)).toEqual(["retired_name: watcher", "the old name"]);
    expect(withId("a1")).toEqual({
      ids: ["a1", "t2"],
      sites: [PUSH_A, PUSH_B],
      keys: ["listener"],
      findings: [
        { id: "a1", check: "absolutes", kind: "fix", sites: [PUSH_B], keys: [], text: "never on pull" },
        { id: "t2", check: "terms", kind: "question", sites: [PUSH_A, PUSH_B], keys: ["listener"], text: "only on push?" },
      ],
    });
    expect(withId("mech:count_mismatch:three hooks").findings[0]).toMatchObject({ check: "count_mismatch", kind: "fix", text: "count_mismatch: three hooks (says 3, lists 4)" });
    const ids = written.flatMap((item) => item.ids).sort();
    expect(ids).toEqual(["a1", "mech:count_mismatch:three hooks", "mech:missing_path:docs/missing.md", "mech:planned_closed_issue:trustmybot/tmb#7", "mech:retired_name:watcher", "mech:unknown_tool:task_nope", "t1", "t2"]);
    expect(JSON.parse(readFileSync(path.join(out, "merge-summary.json"), "utf8"))).toEqual(summary);
  });

  test("with no findings folder, each mechanical finding is its own item", () => {
    expect(mergeRules(repo, "scan")).toMatchObject({ findingsIn: 5, itemsOut: 5, merged: 0, everyIdOnce: true });
  });

  test("two runs on the same folder write identical files", () => {
    writeFindings("terms.jsonl", [{ id: "t2", check: "terms", kind: "question", sites: [PUSH_B, PUSH_A], keys: ["listener"], text: "only on push?" }]);
    mergeRules(repo, "scan");
    const first = ["items.jsonl", "merge-summary.json"].map((file) => readFileSync(path.join(out, file), "utf8"));
    mergeRules(repo, "scan");
    expect(["items.jsonl", "merge-summary.json"].map((file) => readFileSync(path.join(out, file), "utf8"))).toEqual(first);
  });

  test("refuses a row missing a field, naming the file and line, and an id two rows share", () => {
    const good = { id: "t1", check: "terms", kind: "fix", sites: [WATCHER_A], keys: [], text: "x" };
    for (const field of ["id", "check", "kind", "sites", "keys", "text"]) {
      const { [field]: _dropped, ...row } = good as Record<string, unknown>;
      writeFindings("terms.jsonl", [good, row]);
      expect(() => mergeRules(repo, "scan")).toThrow(/findings\/terms\.jsonl line 2 /);
    }
    writeFindings("terms.jsonl", [{ ...good, kind: "maybe" }]);
    expect(() => mergeRules(repo, "scan")).toThrow(/findings\/terms\.jsonl line 1 has kind "maybe"/);
    writeFindings("terms.jsonl", [{ ...good, sites: [{ page: "docs/a.md", line: 0 }] }]);
    expect(() => mergeRules(repo, "scan")).toThrow(HandlerError);
    writeFindings("terms.jsonl", [good, { ...good, text: "again" }]);
    expect(() => mergeRules(repo, "scan")).toThrow(/repeats the id t1/);
  });

  test("refuses a folder rules_scan did not write", () => {
    expect(() => mergeRules(repo, "nowhere")).toThrow(/run rules_scan first/);
  });

  test("refuses an out folder inside the repo's git folder, writing nothing there", () => {
    const before = readdirSync(path.join(repo, ".git")).sort();
    for (const named of [".git", ".git/doc-review"]) expect(() => mergeRules(repo, named)).toThrow(/inside the repo's git folder/);
    expect(readdirSync(path.join(repo, ".git")).sort()).toEqual(before);
  });

  test("refuses an out folder outside the repo, by ../, an absolute path or a symlink, and the repo itself, writing nothing there", () => {
    const outside = mkdtempSync(path.join(tmpdir(), "tmb-rules-victim-"));
    try {
      cpSync(out, outside, { recursive: true });
      symlinkSync(outside, path.join(repo, "link"));
      const before = readdirSync(outside).sort();
      for (const named of [path.relative(repo, outside), outside, "link"]) expect(() => mergeRules(repo, named)).toThrow(/outside the repo/);
      expect(() => mergeRules(repo, ".")).toThrow(/not the repo itself/);
      expect(readdirSync(outside).sort()).toEqual(before);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
