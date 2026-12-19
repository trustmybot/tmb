// The rules scan's library: every line in scope read at the commit, one finding per mechanical defect,
// each claim in one per-key table, decisions pinned to the commit's time, and the same files each run.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError } from "../../../../src/engine/platform/index.ts";
import { globPattern, type LineRow, parseVocabulary, type RulesScanInput, scanRules, writeRulesScan } from "../../../../src/engine/rules/index.ts";
import { git } from "../../../lib/git.ts";
import { commitNoisePages, makeFixtureRepo, NOISE_PAGES, PAGES, RECORD, TOOLS } from "./fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let repo: string;

beforeEach(() => {
  repo = makeFixtureRepo("tmb-rules-scan-");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

const scan = (extra: Partial<RulesScanInput> = {}) => scanRules({ dir: repo, commit: "main", vocabulary: "docs/keys.md", tools: TOOLS, record: RECORD, ...extra });

function nonBlankLines(text: string): number {
  return text.split("\n").filter((line) => line.trim() !== "").length;
}

function siteOf(page: string, text: string): { page: string; line: number } {
  return { page, line: PAGES[page]!.split("\n").indexOf(text) + 1 };
}

describe("lines.jsonl", () => {
  test("holds every non-blank line in scope exactly once, read at the commit, never the working tree", () => {
    writeFileSync(path.join(repo, "docs/a.md"), `${PAGES["docs/a.md"]}WORKTREE ONLY\n`);
    writeFileSync(path.join(repo, "docs/new.md"), "UNTRACKED\n");
    const result = scan();
    const expected = ["docs/a.md", "docs/b.md", "docs/c.md"].reduce((sum, page) => sum + nonBlankLines(PAGES[page]!), 0);
    expect(result.summary.linesInScope).toBe(expected);
    expect(result.summary.linesWritten).toBe(expected);
    expect(result.lines.length).toBe(expected);
    const sites = result.lines.map((row) => `${row.page}:${row.line}`);
    expect(new Set(sites).size).toBe(sites.length);
    expect(result.lines.some((row) => /WORKTREE ONLY|UNTRACKED/.test(row.text))).toBe(false);
    // CHANGELOG* and the vocabulary itself are out of scope.
    expect([...new Set(result.lines.map((row) => row.page))]).toEqual(["docs/a.md", "docs/b.md", "docs/c.md"]);
  });

  test("reads an older commit when named, and paths narrow the scope by glob", () => {
    const first = git(repo, "rev-parse", "HEAD");
    writeFileSync(path.join(repo, "docs/d.md"), "# D\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "d");
    expect(scan({ commit: first }).lines.some((row) => row.page === "docs/d.md")).toBe(false);
    expect(scan().lines.some((row) => row.page === "docs/d.md")).toBe(true);
    expect([...new Set(scan({ paths: ["docs/*.md"], vocabulary: undefined }).lines.map((row) => row.page))]).toEqual(["docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md", "docs/keys.md"]);
    expect([...new Set(scan({ paths: ["CHANGELOG.md"] }).lines.map((row) => row.page))]).toEqual(["CHANGELOG.md"]);
  });

  test("gives each line its kinds by pattern, prose when none, and one edge per mermaid arrow", () => {
    const rows = scan().lines;
    const row = (page: string, text: string): LineRow => rows.find((held) => held.page === page && held.text === text)!;
    expect(row("docs/a.md", "The listener only runs on push.").kinds).toEqual(["absolute"]);
    expect(row("docs/a.md", "See [B](b.md) and [gone](missing.md).").kinds).toEqual(["link"]);
    expect(row("docs/a.md", "Planned: the cache (trustmybot/tmb#7).").kinds).toEqual(["planned", "issue"]);
    expect(row("docs/a.md", "The three hooks:").kinds).toEqual(["count"]);
    expect(row("docs/a.md", "- pre-push").kinds).toEqual(["step"]);
    expect(row("docs/a.md", "# A").kinds).toEqual(["prose"]);
    const edge = row("docs/c.md", "  A -->|push| B --> C");
    expect(edge.kinds).toEqual(["edge"]);
    expect(edge.edges).toEqual([
      { from: "A", to: "B", label: "push" },
      { from: "B", to: "C", label: "" },
    ]);
    expect(row("docs/c.md", "flowchart LR").kinds).toEqual(["prose"]);
  });

  test("a labelled mermaid arrow may end in --> or --!>, as an HTML comment may", () => {
    writeFileSync(path.join(repo, "docs/m.md"), ["```mermaid", "flowchart LR", "  A -- push --> B", "  C -- pull --!> D", "```", ""].join("\n"));
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "arrows");
    const rows = scan({ paths: ["docs/m.md"] }).lines;
    expect(rows.filter((row) => row.edges !== undefined).map((row) => row.edges)).toEqual([
      [{ from: "A", to: "B", label: "push" }],
      [{ from: "C", to: "D", label: "pull" }],
    ]);
  });

  test("maps a key, an alias and a retired name to one key, case-insensitive and word-bounded, plus backticked identifiers", () => {
    const rows = scan().lines;
    const keysOf = (page: string, text: string) => rows.find((held) => held.page === page && held.text === text)!.keys;
    expect(keysOf("docs/b.md", "Run `cmd:sync` before the ledger always closes.")).toEqual(["listener", "ledger"]);
    expect(keysOf("docs/c.md", "The watcher, now the sync command, never stops.")).toEqual(["listener"]);
    expect(keysOf("docs/c.md", "The LISTENER never reads ledgers.")).toEqual(["listener"]);
    expect(keysOf("docs/a.md", "Call MCP tool: `task_close`, then Call MCP tool: `task_nope` with `task_id`.")).toEqual(["task_close", "task_nope", "task_id"]);
    expect(keysOf("docs/a.md", "- post-merge")).toEqual([]);
  });
});

describe("mechanical.jsonl", () => {
  test("holds exactly one finding per defect, the retired name's listing its three sites", () => {
    const findings = scan().mechanical;
    expect(findings.map((finding) => [finding.type, finding.subject])).toEqual([
      ["retired_name", "watcher"],
      ["missing_path", "docs/missing.md"],
      ["unknown_tool", "task_nope"],
      ["planned_closed_issue", "trustmybot/tmb#7"],
      ["count_mismatch", "three hooks"],
    ]);
    expect(findings[0]!.sites).toEqual([
      siteOf("docs/a.md", "The watcher is the old name."),
      siteOf("docs/b.md", "A watcher once ran here."),
      siteOf("docs/c.md", "The watcher, now the sync command, never stops."),
    ]);
    expect(findings[3]!.detail).toBe("closed 2020-01-01T00:00:00.000Z");
    expect(findings[4]!.detail).toBe("says 3, lists 4");
  });

  test("a matching count, an open issue and an existing path find nothing", () => {
    writeFileSync(path.join(repo, "docs/a.md"), "# A\n\nThe two hooks:\n\n- pre-push\n  - nested\n- post-merge\n\nPlanned: see #9 and `docs/b.md`.\n");
    git(repo, "commit", "-q", "-am", "fix");
    expect(scan({ vocabulary: undefined }).mechanical).toEqual([]);
  });
});

describe("mechanical.jsonl false positives from the trial run", () => {
  test("units, a heading count, a table's header and separator, a table row, a bullet starting with a count, a count introducing no list, example items and a change of list marker give no count_mismatch", () => {
    commitNoisePages(repo);
    const findings = scan().mechanical;
    expect(findings.filter((finding) => finding.type === "count_mismatch").map((finding) => [finding.subject, finding.detail])).toEqual([["three hooks", "says 3, lists 4"]]);
  });

  test("a table counts its body rows and a count-led bullet counts as that many, so a wrong count still gives one finding", () => {
    writeFileSync(path.join(repo, "docs/a.md"), "# A\n\nThe two layers:\n\n| layer |\n|---|\n| ui |\n| engine |\n| record |\n\nAdds three hooks:\n\n- Two hooks\n- Stop\n- Notification\n");
    git(repo, "commit", "-q", "-am", "counts");
    expect(scan({ vocabulary: undefined }).mechanical.map((finding) => [finding.subject, finding.detail])).toEqual([
      ["three hooks", "says 3, lists 4"],
      ["two layers", "says 2, lists 3"],
    ]);
  });

  test("unknown_tool skips a prefix mention and a name the vocabulary lists as a key or alias, and still reports a retired tool name", () => {
    commitNoisePages(repo);
    const unknown = scan().mechanical.filter((finding) => finding.type === "unknown_tool");
    expect(unknown.map((finding) => finding.subject)).toEqual(["task_append", "task_nope"]);
    expect(unknown[0]!.sites).toEqual([{ page: "docs/noise.md", line: NOISE_PAGES["docs/noise.md"]!.split("\n").findIndex((line) => line.includes("`task_append`")) + 1 }]);
  });

  test("on a page matching examples a backticked missing path is not reported and a markdown link to a missing file is", () => {
    commitNoisePages(repo);
    const missing = (extra: Partial<RulesScanInput> = {}) =>
      scan(extra)
        .mechanical.filter((finding) => finding.type === "missing_path")
        .map((finding) => finding.subject);
    expect(missing()).toEqual(["docs/missing.md", "prompts/missing-guide.md"]);
    expect(missing({ examples: [] })).toEqual(["docs/missing.md", "docs/orders.md", "prompts/missing-guide.md", "skills/s/references/none.md"]);
    expect(missing({ examples: ["docs/a.md"] })).toEqual(["docs/missing.md", "docs/orders.md", "prompts/missing-guide.md", "skills/s/references/none.md"]);
  });
});

describe("tables", () => {
  test("put each non-prose claim in exactly one table, its first key with a table, only for keys on two pages or more", () => {
    const result = scan();
    expect([...result.tables.keys()]).toEqual(["listener"]);
    const keyed = result.lines.filter((row) => !row.kinds.includes("prose") && row.keys.includes("listener"));
    const tabled = [...result.tables.values()].flatMap((table) => table.rows.flatMap((row) => row.sites.map((site) => `${site.page}:${site.line}`)));
    expect(new Set(tabled).size).toBe(tabled.length);
    expect(tabled.sort()).toEqual(keyed.map((row) => `${row.page}:${row.line}`).sort());
    expect(result.summary.claims.tabled).toBe(tabled.length);
    expect(result.summary.claims.total).toBe(result.lines.filter((row) => !row.kinds.includes("prose")).length);
  });

  test("hold identical texts on several pages as one row listing every site, with the other keys as also", () => {
    const rows = scan().tables.get("listener")!.rows;
    const same = rows.find((row) => row.text === "The listener only runs on push.")!;
    expect(same.sites).toEqual([siteOf("docs/a.md", "The listener only runs on push."), siteOf("docs/b.md", "The listener only runs on push.")]);
    expect(rows.find((row) => row.text.startsWith("Run `cmd:sync`"))!.also).toEqual(["ledger"]);
  });
});

describe("decisions.jsonl", () => {
  test("keeps a decision made before the commit's time and drops one made after it", () => {
    const result = scan();
    expect(result.decisions.map((row) => [row.issue, row.id])).toEqual([["trustmybot/tmb#7", "D1"]]);
    expect(result.summary.decisions).toEqual({ issues: 1, kept: 1, dropped: 1, unresolved: [] });
  });
});

describe("writing the scan", () => {
  test("writes the five outputs into the out folder, the same bytes each run", () => {
    const read = (out: string) =>
      Object.fromEntries(
        ["lines.jsonl", "mechanical.jsonl", "decisions.jsonl", "summary.json", ...readdirSync(path.join(out, "tables")).map((file) => `tables/${file}`)].map((file) => [file, readFileSync(path.join(out, file), "utf8")]),
      );
    const out = writeRulesScan(repo, scan());
    const commit = git(repo, "rev-parse", "HEAD");
    expect(out).toBe(path.join(repo, ".tmb", "doc-review", commit.slice(0, 8)));
    const first = read(out);
    mkdirSync(path.join(out, "tables"), { recursive: true });
    writeFileSync(path.join(out, "tables", "stale.jsonl"), "old\n");
    writeRulesScan(repo, scan());
    expect(read(out)).toEqual(first);
    expect(Object.keys(first).sort()).toEqual(["decisions.jsonl", "lines.jsonl", "mechanical.jsonl", "summary.json", "tables/listener.jsonl"]);
    expect(JSON.parse(first["summary.json"]!).linesWritten).toBe(first["lines.jsonl"]!.trim().split("\n").length);
    expect(git(repo, "status", "--porcelain", "--untracked-files=all").split("\n").every((line) => line.includes(".tmb/"))).toBe(true);
  });

  test("refuses the repo itself as the out folder", () => {
    expect(() => writeRulesScan(repo, scan({ out: "." }))).toThrow(HandlerError);
    expect(existsSync(path.join(repo, "lines.jsonl"))).toBe(false);
  });

  test("refuses an out folder outside the repo, by ../, an absolute path or a symlink, and touches no file there", () => {
    const outside = mkdtempSync(path.join(tmpdir(), "tmb-rules-victim-"));
    try {
      mkdirSync(path.join(outside, "tables"));
      writeFileSync(path.join(outside, "tables", "keep.jsonl"), "keep\n");
      symlinkSync(outside, path.join(repo, "link"));
      for (const out of [path.relative(repo, outside), outside, "link", "link/deeper"]) {
        expect(() => writeRulesScan(repo, scan({ out }))).toThrow(/outside the repo/);
      }
      expect(readdirSync(outside)).toEqual(["tables"]);
      expect(readFileSync(path.join(outside, "tables", "keep.jsonl"), "utf8")).toBe("keep\n");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
  test("refuses an out folder inside the repo's git folder, and writes nothing there", () => {
    const before = readdirSync(path.join(repo, ".git")).sort();
    for (const out of [".git", ".git/doc-review", "./.git/../.git/x"]) {
      expect(() => writeRulesScan(repo, scan({ out }))).toThrow(/inside the repo's git folder/);
    }
    expect(readdirSync(path.join(repo, ".git")).sort()).toEqual(before);
  });

  test("refuses an out folder inside a worktree's own git folder or its .git file", () => {
    const worktree = path.join(repo, ".tmb", "wt");
    git(repo, "worktree", "add", "-q", "--detach", worktree, "main");
    const ownGitDir = git(worktree, "rev-parse", "--absolute-git-dir");
    for (const out of [".git", ".git/x"]) expect(() => writeRulesScan(worktree, scan({ dir: worktree, out }))).toThrow(/inside the repo's git folder/);
    expect(() => writeRulesScan(repo, scan({ out: path.relative(repo, path.join(ownGitDir, "x")) }))).toThrow(/inside the repo's git folder/);
    expect(existsSync(path.join(ownGitDir, "x"))).toBe(false);
  });
});

describe("refusals", () => {
  test("a commit git does not know and a vocabulary not at the commit are refused", () => {
    expect(() => scan({ commit: "nope" })).toThrow(/no commit "nope"/);
    expect(() => scan({ vocabulary: "docs/none.md" })).toThrow(/no vocabulary file docs\/none.md/);
  });

  test("a vocabulary with no key column, or one term on two keys, is refused", () => {
    expect(() => parseVocabulary("no table here", "k.md")).toThrow(/no table with a key column/);
    expect(() => parseVocabulary("| key | aliases |\n|---|---|\n| a | x |\n| b | x |", "k.md")).toThrow(/maps "x" to both a and b/);
  });
});

describe("globPattern", () => {
  test("** crosses folders, * stays in one, and a plain path takes its folder", () => {
    expect(globPattern("docs/**/*.md").test("docs/a/b/c.md")).toBe(true);
    expect(globPattern("docs/**/*.md").test("docs/c.md")).toBe(true);
    expect(globPattern("docs/*.md").test("docs/a/c.md")).toBe(false);
    expect(globPattern("prompts").test("prompts/skills/x.md")).toBe(true);
    expect(globPattern("prompts").test("promptsx/a.md")).toBe(false);
  });
});
