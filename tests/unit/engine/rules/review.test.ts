// The doc review of one change: the scan's mechanical findings at the head, kept only on lines the
// change added or changed, with the doc-review-ignore opt-out; nothing scanned when no doc page changed.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { REVIEW_VOCABULARY, reviewChange } from "../../../../src/engine/rules/index.ts";
import { git } from "../../../lib/git.ts";
import { makeFixtureRepo, PAGES, RECORD, TOOLS, VOCABULARY } from "./fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let dir: string;
let base: string;

beforeEach(() => {
  dir = makeFixtureRepo("tmb-rules-review-");
  commit({ [REVIEW_VOCABULARY]: VOCABULARY });
  base = git(dir, "rev-parse", "HEAD").trim();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function commit(files: Record<string, string>): string {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");
  return git(dir, "rev-parse", "HEAD").trim();
}

const review = (head: string) => reviewChange({ dir, base, head, tools: () => TOOLS, record: RECORD });
const appended = (page: string, ...lines: string[]) => ({ [page]: `${PAGES[page]}${lines.join("\n")}\n` });

describe("reviewChange", () => {
  test("reports a retired name and a missing path on an added line, at that line only, and none of the page's older defects", () => {
    // docs/b.md has 6 lines, so the added lines are 7 and 8.
    const head = commit(appended("docs/b.md", "", "The watcher reads [the plan](plan.md)."));
    const findings = review(head);
    expect(findings).toEqual([
      { type: "retired_name", subject: "watcher", detail: "", sites: [{ page: "docs/b.md", line: 8 }] },
      { type: "missing_path", subject: "docs/plan.md", detail: "", sites: [{ page: "docs/b.md", line: 8 }] },
    ]);
  });

  test("a changed line counts as the change's own, even when the defect was there before", () => {
    const head = commit({ "docs/a.md": PAGES["docs/a.md"]!.replace("The watcher is the old name.", "The watcher is the older name.") });
    expect(review(head)).toEqual([{ type: "retired_name", subject: "watcher", detail: "", sites: [{ page: "docs/a.md", line: 5 }] }]);
  });

  test("a change to a clean line of a page with defects elsewhere finds nothing", () => {
    const head = commit({ "docs/a.md": PAGES["docs/a.md"]!.replace("# A", "# Page A") });
    expect(review(head)).toEqual([]);
  });

  test("an unknown tool, a planned mark on a closed issue and a count that misses its list are reported on added lines too, with their detail", () => {
    const head = commit(appended("docs/c.md", "Call `task_gone`.", "Planned: the queue (trustmybot/tmb#7).", "", "The two steps:", "", "- one", "- two", "- three"));
    const findings = review(head)!;
    expect(findings.map((finding) => [finding.type, finding.subject, finding.detail])).toEqual([
      ["unknown_tool", "task_gone", ""],
      ["planned_closed_issue", "trustmybot/tmb#7", "closed 2020-01-01T00:00:00.000Z"],
      ["count_mismatch", "two steps", "says 2, lists 3"],
    ]);
  });

  test("a doc-review-ignore comment for the finding's type drops it, and one for another type does not", () => {
    const head = commit(
      appended(
        "docs/b.md",
        "The watcher stays here. <!-- doc-review-ignore: retired_name -->",
        "The watcher and [gone](gone.md). <!-- doc-review-ignore: count_mismatch, retired_name -->",
      ),
    );
    expect(review(head)).toEqual([{ type: "missing_path", subject: "docs/gone.md", detail: "", sites: [{ page: "docs/b.md", line: 8 }] }]);
  });

  test("a finding keeps only the changed sites that do not opt out", () => {
    const head = commit(appended("docs/c.md", "A watcher. <!-- doc-review-ignore: retired_name -->", "Another watcher."));
    expect(review(head)).toEqual([{ type: "retired_name", subject: "watcher", detail: "", sites: [{ page: "docs/c.md", line: 11 }] }]);
  });

  test("with no vocabulary file at the head it still runs, with no retired names", () => {
    git(dir, "rm", "-q", REVIEW_VOCABULARY);
    git(dir, "commit", "-q", "-m", "no vocabulary");
    base = git(dir, "rev-parse", "HEAD").trim();
    const head = commit(appended("docs/b.md", "", "The watcher reads [the plan](plan.md)."));
    expect(review(head)).toEqual([{ type: "missing_path", subject: "docs/plan.md", detail: "", sites: [{ page: "docs/b.md", line: 8 }] }]);
  });

  test("scans nothing and answers null when the change touches no page in scope: code, a changelog, or only deleted lines", () => {
    expect(review(commit({ "src/app.ts": "export const changed = 1;\n" }))).toBeNull();
    expect(review(commit({ "CHANGELOG.md": `${PAGES["CHANGELOG.md"]}- The watcher [gone](gone.md)\n` }))).toBeNull();
    expect(review(commit({ "docs/c.md": PAGES["docs/c.md"]!.replace("The LISTENER never reads ledgers.\n", "") }))).toBeNull();
  });

  test("reads the commits, not the working tree", () => {
    const head = commit(appended("docs/b.md", "", "The watcher is back."));
    writeFileSync(path.join(dir, "docs/b.md"), "# B\n");
    expect(review(head)!.map((finding) => finding.subject)).toEqual(["watcher"]);
  });

  test("an added line that starts with ++ is a line, not a file header", () => {
    const head = commit(appended("docs/b.md", "++ The watcher"));
    expect(review(head)).toEqual([{ type: "retired_name", subject: "watcher", detail: "", sites: [{ page: "docs/b.md", line: 7 }] }]);
  });
});
