// The doc review of one change: the scan's mechanical findings at the head, kept only on lines the
// change added or changed, with the doc-review-ignore opt-out; nothing scanned when no doc page changed.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

  test("a planned mark on a closed issue and a count that misses its list are reported on added lines too, with their detail", () => {
    const head = commit(appended("docs/c.md", "Planned: the queue (trustmybot/tmb#7).", "", "The two steps:", "", "- one", "- two", "- three"));
    const findings = review(head)!;
    expect(findings.map((finding) => [finding.type, finding.subject, finding.detail])).toEqual([
      ["planned_closed_issue", "trustmybot/tmb#7", "closed 2020-01-01T00:00:00.000Z"],
      ["count_mismatch", "two steps", "says 2, lists 3"],
    ]);
  });

  test("raises unknown_tool only on prompt and skill pages: a README or docs page naming a tool-shaped name finds nothing", () => {
    const head = commit({
      "README.md": "# Readme\n\nRun `task_server` with `task_flags`.\n",
      "docs/c.md": `${PAGES["docs/c.md"]}Call MCP tool: \`task_gone\`\n`,
      "skills/x/SKILL.md": "# X\n\nCall MCP tool: `task_gone`\n",
      "prompts/p.md": "# P\n\nCall MCP tool: `task_gone`\n",
    });
    expect(review(head)).toEqual([{ type: "unknown_tool", subject: "task_gone", detail: "", sites: [{ page: "prompts/p.md", line: 3 }, { page: "skills/x/SKILL.md", line: 3 }] }]);
  });

  test("a tool-shaped name outside a Call MCP tool: step, such as a project's own tool or a value, gives no unknown_tool", () => {
    const head = commit({
      "skills/x/SKILL.md": "# X\n\nRun `task_mail_threads` on each inbox.\nSet the field to `task_submission`.\nCall `task_gone` next.\n",
      "prompts/p.md": "# P\n\nCall MCP tool: `task_close`, then read `task_gone`.\n",
    });
    expect(review(head)).toEqual([]);
  });

  test("a Call MCP tool: step naming an unknown tool gives unknown_tool, and one naming a known tool does not", () => {
    const head = commit({ "skills/x/SKILL.md": "# X\n\nCall MCP tool: `task_bogus`\n\nCall MCP tool: `task_close`\n" });
    expect(review(head)).toEqual([{ type: "unknown_tool", subject: "task_bogus", detail: "", sites: [{ page: "skills/x/SKILL.md", line: 3 }] }]);
  });

  describe("in tmb's own source", () => {
    const TABLE = "src/engine/tools/handlers/operation-table.ts";
    const table = ["const DEFINITIONS = {", "  task_close: {", "    title: \"Close\",", "  },", "  task_merge: {", "    nested: {", "      task_inner: 1,", "    },", "  },", "} as const;", ""].join("\n");
    const step = { "skills/x/SKILL.md": "# X\n\nCall MCP tool: `task_merge`\n\nCall MCP tool: `task_inner`\n" };
    const unknownAt = (head: string) => review(head)!.filter((finding) => finding.type === "unknown_tool").map((finding) => finding.subject);

    test("a step naming an operation the commit's operation table defines but the running catalog lacks gives no unknown_tool", () => {
      const head = commit({ "package.json": '{ "name": "tmb" }\n', [TABLE]: table, ...step });
      expect(unknownAt(head)).toEqual(["task_inner"]);
    });

    test("another project's operation table, or none that parses, leaves the running catalog alone", () => {
      commit({ "package.json": '{ "name": "other" }\n', [TABLE]: table });
      base = git(dir, "rev-parse", "HEAD").trim();
      expect(unknownAt(commit(step))).toEqual(["task_inner", "task_merge"]);
      commit({ "package.json": '{ "name": "tmb" }\n', [TABLE]: "export const nothing = 1;\n", "skills/x/SKILL.md": "# X\n" });
      base = git(dir, "rev-parse", "HEAD").trim();
      expect(unknownAt(commit(step))).toEqual(["task_inner", "task_merge"]);
    });
  });

  describe("a code-graph pin", () => {
    const TABLE = "src/engine/tools/handlers/operation-table.ts";
    const table = "const DEFINITIONS = {\n  task_close: {\n  },\n} as const;\n";
    const graphTools = { ...TOOLS, prefixes: ["task_", "code_graph_"] };
    const step = { "skills/x/SKILL.md": "# X\n\nCall MCP tool: `code_graph_newtool`\n" };
    const manifest = (name: string, pin: string) => JSON.stringify({ name, dependencies: { "@trustmybot/code-graph": pin } });
    const unknownAt = (head: string, codeGraph: string | null = null) => reviewChange({ dir, base, head, tools: () => ({ ...graphTools, codeGraph }), record: RECORD })!.filter((finding) => finding.type === "unknown_tool").map((finding) => finding.subject);
    const running = (JSON.parse(readFileSync(path.join(import.meta.dir, "../../../../package.json"), "utf8")) as { dependencies: Record<string, string> }).dependencies["@trustmybot/code-graph"]!;

    const another = running.replace(/\/v[^/]+\//, "/v0.1.0-dev.1.gh1/");

    test("tmb's commit pinning another code-graph than the running build does not report a code_graph_ name", () => {
      const head = commit({ "package.json": manifest("tmb", another), [TABLE]: table, ...step });
      expect(unknownAt(head)).toEqual([]);
    });

    test("tmb's commit with the running build's pin still reports an unknown code_graph_ name", () => {
      const head = commit({ "package.json": manifest("tmb", running), [TABLE]: table, ...step });
      expect(unknownAt(head)).toEqual(["code_graph_newtool"]);
    });

    test("a tmb that downloaded its code-graph compares the pin with that one, not with the one its own source names", () => {
      const head = commit({ "package.json": manifest("tmb", another), [TABLE]: table, ...step });
      expect(unknownAt(head, "0.1.0-dev.1.gh1")).toEqual(["code_graph_newtool"]);
      expect(unknownAt(head, "0.1.0-dev.2.gh2")).toEqual([]);
    });

    test("another project's commit with a different pin still reports it", () => {
      const head = commit({ "package.json": manifest("other", another), [TABLE]: table, ...step });
      expect(unknownAt(head)).toEqual(["code_graph_newtool"]);
    });
  });

  test("a vocabulary the parser refuses does not refuse the review: it runs with no vocabulary, so no retired names", () => {
    commit({ [REVIEW_VOCABULARY]: "# Keys\n\nNo table here.\n" });
    base = git(dir, "rev-parse", "HEAD").trim();
    const head = commit(appended("docs/b.md", "", "The watcher reads [the plan](plan.md)."));
    expect(review(head)).toEqual([{ type: "missing_path", subject: "docs/plan.md", detail: "", sites: [{ page: "docs/b.md", line: 8 }] }]);
  });

  test("a line inside a fenced code block, ``` or ~~~, raises no finding", () => {
    const fenced = ["", "```", "The watcher reads [the plan](plan.md) and `src/gone.ts`.", "Call MCP tool: `task_gone`", "The two steps:", "", "- one", "- two", "- three", "```", "", "~~~text", "The watcher again.", "~~~", ""];
    const head = commit({ "docs/b.md": `${PAGES["docs/b.md"]}${fenced.join("\n")}`, "skills/x/SKILL.md": `# X\n${fenced.join("\n")}` });
    expect(review(head)).toEqual([]);
  });

  test("a moved page reports only the lines the move added or changed, not its old defects", () => {
    git(dir, "mv", "docs/a.md", "docs/a-moved.md");
    const head = commit({ "docs/a-moved.md": `${PAGES["docs/a.md"]}A watcher came back.\n` });
    expect(review(head)).toEqual([{ type: "retired_name", subject: "watcher", detail: "", sites: [{ page: "docs/a-moved.md", line: 15 }] }]);
  });

  test("a page moved without a change finds nothing", () => {
    git(dir, "mv", "docs/a.md", "docs/a-moved.md");
    git(dir, "commit", "-q", "-m", "move");
    expect(review(git(dir, "rev-parse", "HEAD").trim())).toBeNull();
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

  test("a doc-review-ignore comment ending in --!> opts out as one ending in --> does", () => {
    const head = commit(appended("docs/b.md", "The watcher stays here. <!-- doc-review-ignore: retired_name --!>", "The watcher and [gone](gone.md). <!-- doc-review-ignore: missing_path, retired_name --!>"));
    expect(review(head)).toEqual([]);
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
