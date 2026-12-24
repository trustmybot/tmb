// The false positives the scan of this repo's own branch reported, each on its real line: a retired
// name on a line that explains the rename, a record kind, table or column taken for a tool, a path on
// an example line or of another package, and a count whose things are not the table below it. Beside
// each, a true finding of the same type is still reported.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { recordSchemaNames } from "../../../../src/engine/record/index.ts";
import { type Finding, type FindingType, scanRules, type ToolCatalog } from "../../../../src/engine/rules/index.ts";
import { git } from "../../../lib/git.ts";
import * as real from "./branch-lines.ts";
import { makeFixtureRepo, RECORD, VOCABULARY } from "./fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** tmb's tool prefixes the lines use, and the current tools they name. */
const TOOLS: ToolCatalog = {
  isToolName: (name) => ["issue_note", "issue_search", "issue_history", "code_graph_area_set", "code_graph_concept_set", "settings_questions", "settings_answer", "team_role_list"].includes(name),
  prefixes: ["check_", "feedback_", "feature_", "issue_", "discussion_", "graph_", "code_graph_", "onboard_", "settings_", "team_role_"],
  inputFields: new Set(["issue_id"]),
  codeGraph: null,
};

/** The fixture's vocabulary with the renames the real lines explain. */
const RENAMES = [
  `${VOCABULARY}| issue_note | | discussion_append |`,
  "| comments | | discussions |",
  "| term:abandon_reason | abandon_reason | drop_reason |",
  "| term:gate_decisions | gate_decisions | guard_decisions |",
  "| term:stop_cause.max_turns | `max_turns`, turn limit | out_of_turns |",
  "| act:settings.branching-strategy | change the branching strategy | settings.review-mode |",
  "",
].join("\n");

let repo: string;

beforeEach(() => {
  repo = makeFixtureRepo("tmb-rules-branch-");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

/** Commits `pages` beside the renames vocabulary and returns the scan's findings on them, with the real record's schema names. */
function findingsOn(pages: Record<string, string[]>): Finding[] {
  for (const [page, blocks] of Object.entries(pages)) writeFileSync(path.join(repo, page), `# Page\n\n${blocks.join("\n\n")}\n`);
  writeFileSync(path.join(repo, "docs/keys.md"), RENAMES);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "branch lines");
  const record = { ...RECORD, schemaNames: recordSchemaNames() };
  const mechanical = scanRules({ dir: repo, commit: "main", vocabulary: "docs/keys.md", tools: TOOLS, record }).mechanical;
  return mechanical.map((finding) => ({ ...finding, sites: finding.sites.filter((site) => site.page in pages) })).filter((finding) => finding.sites.length > 0);
}

const subjects = (findings: Finding[], type: FindingType) => findings.filter((finding) => finding.type === type).map((finding) => finding.subject);

describe("retired_name", () => {
  test("a line saying Former names or before version, or naming the retired name's current key, reports no retired name; a bare retired name still is", () => {
    const findings = findingsOn({ "docs/retired.md": [real.FORMER, real.BEFORE_VERSION, "`discussion_append` is `issue_note` now.", "Call `discussion_append` to add a note."] });
    expect(findings.filter((finding) => finding.type === "retired_name").map((finding) => [finding.subject, finding.sites.map((site) => site.line)])).toEqual([["discussion_append", [9]]]);
  });

  /** Each retired name the scan reports on `lines`, with the lines it is on. */
  const retiredOn = (lines: string[]) =>
    findingsOn({ "docs/retired.md": lines }).filter((finding) => finding.type === "retired_name").map((finding) => [finding.subject, finding.sites.map((site) => site.line)]);

  test("a line saying before schema version reports no retired name; a bare retired name still is", () => {
    expect(retiredOn([real.ENUMS_TASK_STATES, real.TASKS_OLD_RECORD, real.ENUMS_GATE_DECISION, real.ENUMS_STOP_CAUSE, "Set `drop_reason` on the task."])).toEqual([["drop_reason", [11]]]);
  });

  test("a line saying the name was the retired one reports no retired name; a bare retired name still is", () => {
    expect(retiredOn([real.PERMISSIONS_BRANCHING, "Grant `settings.review-mode` to the planner."])).toEqual([["settings.review-mode", [5]]]);
  });

  test("a line naming an alias of the retired name's key in backticks reports no retired name; an alias without backticks does not explain it", () => {
    expect(retiredOn([real.VOCABULARY_ABANDON_ROW, "`abandon_reason` replaces `drop_reason`.", "`max_turns` replaces `out_of_turns`.", "The abandon_reason field replaces `drop_reason`."])).toEqual([["drop_reason", [9]]]);
  });

  test("the former tool names on the Former names line are no unknown tools either", () => {
    const findings = findingsOn({ "docs/retired.md": [real.FORMER] });
    expect(subjects(findings, "unknown_tool")).toEqual([]);
  });
});

describe("unknown_tool", () => {
  test("a record kind, table or column the record's schema defines is no tool; an unknown tool name still is", () => {
    const findings = findingsOn({ "docs/tools.md": [real.CHECK_RUN_ROW, real.FEEDBACK_REPORT_ROW, real.FEATURE_ID_ROW, real.ISSUE_LINKS_HEADING, real.ISSUE_LINKS, "Call MCP tool: `issue_nope`"] });
    expect(subjects(findings, "unknown_tool")).toEqual(["issue_nope"]);
  });

  test("the schema names come from the record's own definition", () => {
    const names = recordSchemaNames();
    for (const name of ["check_run", "check_runs", "feedback_report", "feedback_reports", "issue_link", "issue_links", "feature_id"]) expect(names.has(name)).toBe(true);
  });
});

describe("missing_path", () => {
  test("a path on an Example, e.g. or such as line, or of another package, is not reported; a stale path of this repo still is", () => {
    const findings = findingsOn({ "docs/paths.md": [real.INVOICE_EXAMPLE, real.ISSUE_EXAMPLE, real.IMPORTING_SUCH_AS, real.CODE_GRAPH_DB, real.CODE_GRAPH_CONTRACT, real.STALE_CONTRACT] });
    const missing = subjects(findings, "missing_path");
    for (const elsewhere of ["src/billing/invoice.ts", "src/auth/login.ts", "docs/guide/importing.md", "src/database/db.ts", "src/languages/contract.ts"]) expect(missing).not.toContain(elsewhere);
    expect(missing).toContain("src/engine/graph/languages/contract.ts");
  });

  test("e.g. marks a line as an example too", () => {
    const findings = findingsOn({ "docs/paths.md": ["A file outside the spec, e.g. `src/billing/invoice.ts`, is named.", "Read `src/billing/invoice.ts` first."] });
    expect(findings.filter((finding) => finding.type === "missing_path").map((finding) => finding.sites.map((site) => site.line))).toEqual([[5]]);
  });
});

describe("missing_path on planned and generated files", () => {
  test("a line marked planned and a path git ignores raise no missing_path; a plain dead path still does", () => {
    writeFileSync(path.join(repo, ".gitignore"), "src/generated.ts\nbuild/\n");
    const findings = findingsOn({
      "docs/plans.md": [
        "Planned: `src/later.ts` and [the design](later.md) (trustmybot/tmb#9).",
        "Read `src/generated.ts`, which the build writes, and [its map](../src/generated.ts).",
        "Read `src/dead.ts` and [gone](gone.md).",
      ],
    });
    const missing = findings.filter((finding) => finding.type === "missing_path");
    expect(missing.map((finding) => [finding.subject, finding.sites.map((site) => site.line)])).toEqual([
      ["docs/gone.md", [7]],
      ["src/dead.ts", [7]],
    ]);
  });
});

describe("count_mismatch", () => {
  test("a count in an earlier sentence of its line, or whose things follow a colon on the line, does not count the table below; a count leading its table still does", () => {
    const findings = findingsOn({ "docs/counts.md": [real.ADAPTERS, real.ISSUE_LINKS, real.TWO_MORE_FOLDERS] });
    expect(findings.filter((finding) => finding.type === "count_mismatch").map((finding) => [finding.subject, finding.detail])).toEqual([["Two more folders", "says 2, lists 1"]]);
  });
});
