// rules_scan and rules_merge: the planner's alone (checks.dry-run), writing only scratch files; it scans the base branch's tip by default, reads the record's
// issues and decisions as of the commit's time, and writes only its out folder, the same bytes each run.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultPermissions } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { HandlerError, OPERATIONS, rulesMerge, rulesScan, toolCatalog, toolsOutOfReach } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSettings } from "../../../../lib/config.ts";
import { git } from "../../../../lib/git.ts";
import { makeFixtureRepo } from "../../rules/fixture.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "test" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "test" };
const DAY = 24 * 60 * 60 * 1000;

let project: string;
let store: Store;
let committedAt: number;

beforeEach(() => {
  project = makeFixtureRepo("tmb-rules-scan-tool-");
  committedAt = Date.parse(git(project, "show", "-s", "--format=%cI", "HEAD"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSettings(project, { base_branch: "main" });
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

/** The context the operation table gives the handler: the project with tmb's tool catalog. */
const context = () => ({ projectDir: project, toolCatalog: toolCatalog() });
const at = (offset: number) => new Date(committedAt + offset).toISOString();

/** trustmybot/tmb#7 in the record, closed at `closedOffset` from the commit's time, with a decision a day before it and one a day after. */
function recordIssue(closedOffset: number): string {
  const onGitHub = { title: "cache", state: "open", remote: "github.com/trustmybot/tmb", remote_id: "I_7", remote_url: "https://github.com/trustmybot/tmb/issues/7" };
  const id = store.backdated(at(-3 * DAY), () => store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", onGitHub));
  store.backdated(at(-DAY), () => store.appendComment(HUMAN, { issueId: id, kind: "decision", body: "keep the cache" }));
  store.backdated(at(DAY), () => store.appendComment(HUMAN, { issueId: id, kind: "decision", body: "drop the cache" }));
  store.backdated(at(closedOffset), () => store.updateIssue(HUMAN, id, { state: "closed" }));
  return id;
}

function outputs(out: string): Record<string, string> {
  const files = ["lines.jsonl", "mechanical.jsonl", "decisions.jsonl", "summary.json", ...readdirSync(path.join(out, "tables")).map((file) => `tables/${file}`)];
  return Object.fromEntries(files.map((file) => [file, readFileSync(path.join(out, file), "utf8")]));
}

describe("rules_scan", () => {
  test("is in the catalog as a write to its out folder with a closed schema, and only the planner may call it", () => {
    const operation = OPERATIONS.rules_scan;
    expect(operation.inputSchema.additionalProperties).toBe(false);
    expect(operation.inputSchema.required).toEqual([]);
    expect(operation.annotations).toEqual({ readOnlyHint: false, openWorldHint: false });
    expect("permission" in operation && operation.permission).toBe("checks.dry-run");
    expect(toolsOutOfReach(defaultPermissions("planner"))).not.toContain("rules_scan");
    for (const role of ["worker", "reviewer"] as const) expect(toolsOutOfReach(defaultPermissions(role))).toContain("rules_scan");
  });

  test("through the operation table a worker and the reviewer are refused both tools and nothing is written", async () => {
    for (const actor of [WORKER, REVIEWER]) {
      for (const tool of ["rules_scan", "rules_merge"] as const) {
        await expect(Promise.resolve().then(() => OPERATIONS[tool].run(store, actor, {}, context()))).rejects.toThrow("(checks.dry-run)");
      }
    }
    expect(existsSync(path.join(project, ".tmb", "doc-review"))).toBe(false);
  });

  test("through the operation table it gets the tool catalog itself; called directly without one it names the wiring defect", async () => {
    const summary = (await OPERATIONS.rules_scan.run(store, PLANNER, { vocabulary: "docs/keys.md" }, { projectDir: project })) as ReturnType<typeof rulesScan>;
    expect(summary.mechanical.unknown_tool).toBe(1);
    expect(() => rulesScan(store, PLANNER, {}, { projectDir: project })).toThrow("rules_scan needs the tool catalog in its operation context");
  });

  test("scans the base branch's tip, keeps the decision made before the commit and drops the one after, and flags a Planned mark on an issue closed by then", () => {
    const id = recordIssue(-DAY);
    const summary = rulesScan(store, PLANNER, { vocabulary: "docs/keys.md" }, context());
    const commit = git(project, "rev-parse", "main");
    expect(summary.commit).toBe(commit);
    expect(summary.linesInScope).toBe(summary.linesWritten);
    expect(summary.decisions).toEqual({ issues: 1, kept: 1, dropped: 1, unresolved: [] });
    expect(summary.mechanical).toEqual({ retired_name: 1, missing_path: 1, unknown_tool: 1, planned_closed_issue: 1, count_mismatch: 1 });
    const out = path.join(project, ".tmb", "doc-review", commit.slice(0, 8));
    const decisions = readFileSync(path.join(out, "decisions.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(decisions.map((row) => [row.issue, row.issueId, row.kind, row.body])).toEqual([["trustmybot/tmb#7", id, "decision", "keep the cache"]]);
    expect(JSON.parse(readFileSync(path.join(out, "summary.json"), "utf8"))).toEqual(summary);
  });

  test("an issue closed after the commit's time is no Planned finding", () => {
    recordIssue(DAY);
    expect(rulesScan(store, PLANNER, {}, context()).mechanical.planned_closed_issue).toBe(0);
  });

  test("changes nothing outside its out folder, and two runs write identical files", () => {
    recordIssue(-DAY);
    const status = git(project, "status", "--porcelain", "--untracked-files=all");
    const out = path.join(project, "scan-out");
    rulesScan(store, PLANNER, { vocabulary: "docs/keys.md", out: "scan-out" }, context());
    const first = outputs(out);
    rulesScan(store, PLANNER, { vocabulary: "docs/keys.md", out: "scan-out" }, context());
    expect(outputs(out)).toEqual(first);
    const after = git(project, "status", "--porcelain", "--untracked-files=all").split("\n").filter((line) => !line.includes("scan-out/"));
    expect(after.join("\n")).toBe(status);
  });

  test("refuses a field it does not take, and with no commit named, a project with no base branch", () => {
    expect(() => rulesScan(store, PLANNER, { branch: "main" }, context())).toThrow(HandlerError);
    writeSettings(project, { base_branch: null as unknown as string });
    expect(() => rulesScan(store, PLANNER, {}, context())).toThrow(/no base branch is set/);
  });
});

describe("rules_merge", () => {
  test("is in the catalog as a write to its out folder with a closed schema taking repo and out, and only the planner may call it", () => {
    const operation = OPERATIONS.rules_merge;
    expect(Object.keys(operation.inputSchema.properties ?? {})).toEqual(["repo", "out"]);
    expect(operation.inputSchema.additionalProperties).toBe(false);
    expect(operation.annotations).toEqual({ readOnlyHint: false, openWorldHint: false });
    expect("permission" in operation && operation.permission).toBe("checks.dry-run");
    expect(toolsOutOfReach(defaultPermissions("planner"))).not.toContain("rules_merge");
    for (const role of ["worker", "reviewer"] as const) expect(toolsOutOfReach(defaultPermissions(role))).toContain("rules_merge");
  });

  test("merges the base branch tip's scan folder by default, and two runs write identical files", () => {
    recordIssue(-DAY);
    rulesScan(store, PLANNER, { vocabulary: "docs/keys.md" }, context());
    const out = path.join(project, ".tmb", "doc-review", git(project, "rev-parse", "main").slice(0, 8));
    mkdirSync(path.join(out, "findings"), { recursive: true });
    writeFileSync(path.join(out, "findings", "terms.jsonl"), `${JSON.stringify({ id: "t1", check: "terms", kind: "question", sites: [{ page: "docs/a.md", line: 5 }], keys: [], text: "old name?" })}\n`);
    const summary = rulesMerge(store, PLANNER, {}, context());
    expect(summary).toMatchObject({ findingsIn: 6, itemsOut: 5, merged: 1, everyIdOnce: true });
    const first = readFileSync(path.join(out, "items.jsonl"), "utf8");
    expect(rulesMerge(store, PLANNER, {}, context())).toEqual(summary);
    expect(readFileSync(path.join(out, "items.jsonl"), "utf8")).toBe(first);
  });

  test("refuses a field it does not take", () => {
    expect(() => rulesMerge(store, PLANNER, { commit: "main" }, context())).toThrow(HandlerError);
  });
});

describe("a workspace of several repos", () => {
  let workspace: string;
  let workspaceStore: Store;

  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), "tmb-rules-workspace-"));
    renameSync(project, path.join(workspace, "a"));
    mkdirSync(path.join(workspace, "b"));
    writeSettings(workspace, { repos: { a: { base_branch: "main" }, b: { base_branch: "main" } } });
    const opened = openCopiedProjectStore(workspace);
    if (!opened.ok) throw opened.error;
    workspaceStore = opened.store;
  });

  afterEach(() => {
    workspaceStore.close();
    renameSync(path.join(workspace, "a"), project);
    rmSync(workspace, { recursive: true, force: true });
  });

  test("rules_scan and rules_merge run on the repo `repo` names, and refuse without it", () => {
    const where = { projectDir: workspace, toolCatalog: toolCatalog() };
    expect(() => rulesScan(workspaceStore, PLANNER, {}, where)).toThrow(/name the one this works in with repo/);
    expect(() => rulesMerge(workspaceStore, PLANNER, {}, where)).toThrow(/name the one this works in with repo/);
    const summary = rulesScan(workspaceStore, PLANNER, { repo: "a", vocabulary: "docs/keys.md" }, where);
    expect(summary.commit).toBe(git(path.join(workspace, "a"), "rev-parse", "main"));
    expect(rulesMerge(workspaceStore, PLANNER, { repo: "a" }, where).everyIdOnce).toBe(true);
  });
});
