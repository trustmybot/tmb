// The record-read tools and the checks' dry run: run_list, task_history and check_dry_run. Each
// reads the record through its repositories, and the dry run leaves no worktree and no record
// behind. Runs against a real git repository.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featureStart, issueCreate, OPERATIONS, taskClose, taskDrop, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { checkDryRun, type CheckDryRunResult } from "../../../../../src/engine/tools/handlers/dry-run.ts";
import { runList, taskHistory, type TrailEntry } from "../../../../../src/engine/tools/handlers/trail.ts";
import { discoverChecks, projectDbPath, readSettings, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Run, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { gitRepo, OWN_IDENTITY } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { asyncRefusal as refusal } from "../../../../lib/refusal.ts";
import { codeSpec, commitWork } from "../../../../lib/tasks-fixtures.ts";
import { allDone } from "../../../../lib/checklist.ts";
import { writeGateDecision } from "../../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" };
const FEATURE = "feat/goal";
const UNKNOWN_ID = "01KA0000000000000000000000";

let project: string;
let store: Store;
let issueId: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-trail-")));
  gitRepo(project, { ".gitignore": ".tmb/\ndeps/\n", "README.md": "hello\n" }, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "checks", ["echo project check"]);
  featureStart(store, HUMAN, { name: FEATURE }, context());
  issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = () => ({ projectDir: project });

function spec(fields: Record<string, unknown> = {}) {
  return codeSpec(issueId, fields);
}

/** The worktrees git lists beside the main folder. */
function extraWorktrees(): string[] {
  return git(project, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
    .filter((dir) => realpathSync(dir) !== project);
}

function dryRunFolders(): string[] {
  const dir = path.join(project, ".tmb", "worktrees");
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.startsWith("dry-run-")) : [];
}

describe("run_list", () => {
  test("an empty record lists no runs", () => {
    expect(runList(store, PLANNER, {})).toEqual({ runs: [], total: 0 });
    expect(runList(store, PLANNER, { state: "stale" })).toEqual({ runs: [], total: 0 });
  });

  test("filters by state, task and role, newest first", () => {
    const open = taskStart(store, PLANNER, spec(), context());
    const other = taskStart(store, PLANNER, spec(), context());
    const ended = store.appendRun(WORKER, { taskId: open.id, role: "worker" });
    store.endRun(WORKER, ended, { outcome: "stopped", cost: [{ model: "model-x", inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
    const running = store.appendRun(WORKER, { taskId: open.id, role: "worker" });
    const reviewer = store.appendRun(REVIEWER, { role: "reviewer" });
    const onDropped = store.appendRun(WORKER, { taskId: other.id, role: "worker" });
    taskDrop(store, PLANNER, { id: other.id, reason: "not needed" }, context());

    const all = runList(store, PLANNER, {});
    expect(all.total).toBe(4);
    expect(all.runs.map((run) => run.id)).toEqual([onDropped, reviewer, running, ended]);
    expect(all.runs.at(-1)).toMatchObject({ role: "worker", taskId: open.id, host: "host-a", models: ["model-x"], outcome: "stopped" });

    // Dropping a task ends its open runs as stopped, so the run on the dropped task is ended, not open.
    const endedRuns = runList(store, PLANNER, { state: "ended" }).runs;
    expect(endedRuns.map((run) => run.id)).toEqual([onDropped, ended]);
    expect(endedRuns[0]).toMatchObject({ taskId: other.id, outcome: "stopped" });
    expect(runList(store, PLANNER, { state: "running" }).runs.map((run) => run.id)).toEqual([reviewer, running]);
    expect(runList(store, PLANNER, { state: "stale" }).runs.map((run) => run.id)).toEqual([reviewer, running]);
    expect(runList(store, PLANNER, { task_id: open.id }).runs.map((run) => run.id)).toEqual([running, ended]);
    expect(runList(store, PLANNER, { run_role: "reviewer" }).runs.map((run) => run.id)).toEqual([reviewer]);
    expect(runList(store, PLANNER, { task_id: open.id, state: "stale" }).runs.map((run) => run.id)).toEqual([running]);
  });

  test("the stale filter lists every run with no end", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const a = store.appendRun(WORKER, { taskId: started.id, role: "worker" });
    store.appendRun(REVIEWER, { role: "reviewer" });
    store.endRun(WORKER, a, { outcome: "finished" });
    store.appendRun(WORKER, { taskId: started.id, role: "worker", startedAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString() });

    const stale = runList(store, PLANNER, { state: "stale" }).runs.map((run) => run.id).sort();
    expect(stale).toEqual(store.unendedRuns().map((run) => run.id).sort());
  });

  test("the stale list judges a run past its threshold; a run under it and every other list carry nothing new", () => {
    const session = store.openSession({ host: "host-a", hostSessionId: "s1", role: "planner" });
    const worker: Actor = { ...WORKER, session } as Actor;
    const late = store.appendRun(worker, { role: "worker", startedAt: new Date(Date.now() - 200 * 60_000).toISOString() });
    store.bindRunAgent(worker, late, "agent-1");
    const fresh = store.appendRun(worker, { role: "worker" });
    const lastActive = new Date(Date.now() - 95 * 60_000);
    const list = (input: unknown) => runList(store, PLANNER, input, { ...context(), activity: () => lastActive }).runs;

    const byId = new Map(list({ state: "stale" }).map((run) => [run.id, run]));
    expect(byId.get(late)!.stall).toEqual({ judgment: "quiet", ranMinutes: 200, thresholdMinutes: 15, lastActiveAt: lastActive.toISOString() });
    expect(byId.get(fresh)).not.toHaveProperty("stall");
    for (const input of [{}, { state: "running" }]) for (const run of list(input)) expect(run).not.toHaveProperty("stall");
    expect(runList(store, PLANNER, { state: "stale" }).runs.find((run) => run.id === late)!.stall).toMatchObject({ judgment: "unknown", lastActiveAt: null });
    expect(store.unendedRuns()).toHaveLength(2);
  });

  test("lists a run that tmb migrate brought over with the old plugin's flat cost", () => {
    // The plugin migration wrote one flat object, not the v25 array of per-model usage.
    const migrated = store.appendRun(WORKER, { role: "worker" });
    const flatCost = { tokens_in: 10, tokens_out: 20, cache_read_tokens: 30, cache_creation_tokens: 40, model: "model-old", effort: "high", tool_uses: 5, duration_ms: 600 };
    store.endRun(WORKER, migrated, { outcome: "finished", cost: flatCost as unknown as Run["cost"] });
    const noCounts = store.appendRun(WORKER, { role: "worker" });
    store.endRun(WORKER, noCounts, { outcome: "finished", cost: { model: "model-old", effort: "high" } as unknown as Run["cost"] });

    const runs = runList(store, PLANNER, {}).runs;
    expect(runs.find((run) => run.id === migrated)).toMatchObject({
      models: ["model-old"],
      cost: [{ model: "model-old", inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40 }],
    });
    expect(runs.find((run) => run.id === noCounts)).toMatchObject({ models: [], cost: null });
  });

  test("gives each run's effort with where it came from, so a backfilled one is told apart", () => {
    const unknown = store.appendRun(WORKER, { role: "worker" });
    const asked = store.appendRun(WORKER, { role: "worker", effort: "low" });
    const shown = store.appendRun(WORKER, { role: "worker", effort: "low" });
    store.endRun(WORKER, shown, { outcome: "finished", effort: "high" });
    const filled = store.appendRun(WORKER, { role: "worker" });
    // Only the upgrade to version 46 writes a backfilled effort.
    const db = new Database(projectDbPath(project));
    try {
      db.query("UPDATE runs SET effort = 'medium', effort_source = 'backfilled' WHERE id = ?").run(filled);
    } finally {
      db.close();
    }
    const efforts = new Map(runList(store, PLANNER, {}).runs.map((run) => [run.id, [run.effort, run.effortSource]]));
    expect([unknown, asked, shown, filled].map((id) => efforts.get(id))).toEqual([[null, null], ["low", "asked"], ["high", "transcript"], ["medium", "backfilled"]]);
  });

  test("gives how each run was billed and by which provider, unknown said as unknown (trustmybot/tmb#838)", () => {
    const known = store.appendRun(WORKER, { role: "worker", billing: "api" });
    store.setRunProvider(WORKER, known, "my-gateway");
    const unknown = store.appendRun(WORKER, { role: "worker" });
    const runs = new Map(runList(store, PLANNER, {}).runs.map((run) => [run.id, { billing: run.billing, provider: run.provider }]));
    expect([known, unknown].map((id) => runs.get(id))).toEqual([{ billing: "api", provider: "my-gateway" }, { billing: "unknown", provider: "unknown" }]);
  });

  test("gives each model's totals and times, without the parts the record holds", () => {
    const totals = { model: "model-x", inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: "2026-12-21T10:00:00.000Z", lastUsedAt: "2026-12-21T11:00:00.000Z" };
    const parts = [{ firstUsedAt: totals.firstUsedAt, tier: "standard", region: null, promptOver: null, promptUpTo: null, inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }];
    const id = store.appendRun(WORKER, { role: "worker", startedAt: totals.firstUsedAt });
    store.endRun(WORKER, id, { outcome: "finished", cost: [{ ...totals, parts }] });
    expect(store.pageRuns({ limit: 1, offset: 0 }).runs[0]!.cost).toEqual([{ ...totals, parts }]);
    expect(runList(store, PLANNER, {}).runs[0]!.cost).toStrictEqual([totals]);
  });

  test("gives each run's amount with its source, and the vendor's own figure apart from it (trustmybot/tmb#949)", () => {
    const DAY = "2026-12-21T10:00:00.000Z";
    const tokens = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const cost = ["model-x", "model-y"].map((model) => ({ model, ...tokens, parts: [{ firstUsedAt: DAY, tier: "standard", region: null, promptOver: null, promptUpTo: null, ...tokens }] }));
    const ended = (billing: "api" | "subscription" | null, used: typeof cost | null) => {
      const id = store.appendRun(WORKER, { role: "worker", billing });
      store.endRun(WORKER, id, { outcome: "finished", cost: used });
      return id;
    };
    const runs = [ended("api", cost), ended("subscription", cost), ended(null, cost), ended("api", null)];
    store.prices.addPrices({
      prices: [{ vendor: "v", model: "model-x", kind: "input", cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 3, currency: "USD", validFrom: "2026-12-01T00:00:00Z", validFromBasis: "published", fetchedAt: DAY, source: "https://example.test/prices" }],
      days: [],
    });
    const report = { hostSessionId: null, models: [], tokens: [], vendorReportedCost: { amount: 0.5, currency: "USD" }, turns: null, durationMs: null, timeToFirstTokenMs: null, stopReason: null, status: null, isError: null, error: null, serviceTier: null, events: {} };
    for (const id of [runs[1]!, runs[3]!]) store.setHostReport(HUMAN, id, { report, answer: null, model: null, provider: null, usage: null, tools: null, nestedTools: null }, { exitCode: 0, signal: null, wallMs: 1 });

    const amount = { lines: [{ model: "model-x", day: "2026-12-21", currency: "USD", low: 3, high: 3 }], missing: [{ model: "model-y", day: "2026-12-21", why: "no_price" as const }] };
    const vendorReportedCost = { source: "vendor_reported" as const, amount: 0.5, currency: "USD" };
    const views = new Map(runList(store, PLANNER, {}).runs.map((run) => [run.id, { amount: run.amount, amountSource: run.amountSource, vendorReportedCost: run.vendorReportedCost }]));
    expect(runs.map((id) => views.get(id))).toStrictEqual([
      { amount, amountSource: "computed", vendorReportedCost: null },
      { amount, amountSource: "estimate", vendorReportedCost },
      { amount, amountSource: "estimate", vendorReportedCost: null },
      { amount: null, amountSource: null, vendorReportedCost },
    ]);
  });

  test("pages like issue_list", () => {
    for (let i = 0; i < 5; i += 1) store.appendRun(REVIEWER, { role: "reviewer" });
    const first = runList(store, PLANNER, { limit: 2 });
    expect(first.runs.length).toBe(2);
    expect(first).toMatchObject({ total: 5, nextOffset: 2 });
    expect(first.more).toContain("offset 2");
    const last = runList(store, PLANNER, { limit: 2, offset: 4 });
    expect(last.runs.length).toBe(1);
    expect(last.more).toBeUndefined();
  });

  test("refuses an unknown task and a malformed filter", async () => {
    expect((await refusal(() => runList(store, PLANNER, { task_id: UNKNOWN_ID }))).code).toBe("not_found");
    expect((await refusal(() => runList(store, PLANNER, { state: "sleeping" }))).code).toBe("invalid_input");
  });

  test("every role reads it", () => {
    for (const actor of [PLANNER, WORKER, REVIEWER]) expect(OPERATIONS.run_list.run(store, actor, {})).toEqual({ runs: [], total: 0 });
  });
});

describe("task_history", () => {
  test("refuses an unknown task", async () => {
    const refused = await refusal(() => taskHistory(store, PLANNER, { id: UNKNOWN_ID }));
    expect(refused.code).toBe("not_found");
  });

  test("a task with nothing done holds its start alone", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const history = taskHistory(store, PLANNER, { id: started.id });
    expect(history).toMatchObject({ id: started.id, state: "in_progress" });
    expect(history.trail.map((entry) => entry.what)).toEqual(["start"]);
    expect((history.trail[0] as { detail: Record<string, unknown> }).detail.spec).toBeUndefined();
  });

  test("holds the start, failed and passed close attempts with their output, the close, push, runs, reviews, denials and replacement, oldest first", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const run = store.appendRun(WORKER, { taskId: started.id, role: "worker" });
    writeGateDecision(store, WORKER, {
      event: JSON.stringify({ type: "before-agent-start", role: "worker", action: `task_id=${started.id.toLowerCase()}` }),
      decision: "deny",
      reason: "the worktree is missing",
    });
    writeGateDecision(store, WORKER, { event: JSON.stringify({ type: "before-agent-start", role: "worker", action: `task_id=${started.id}` }), decision: "allow", reason: "ok" });
    writeGateDecision(store, WORKER, { event: JSON.stringify({ type: "before-agent-start", role: "worker", action: `task_id=${UNKNOWN_ID}` }), decision: "deny", reason: "other" });
    commitWork(started.worktree);

    writeSetting(store, HUMAN, "checks", ["echo it broke here && exit 3"]);
    const refused = await refusal(() => taskClose(store, WORKER, allDone(store, started.id), context()));
    expect(refused.message).toContain("exited 3");
    writeSetting(store, HUMAN, "checks", ["echo project check"]);
    await taskClose(store, WORKER, allDone(store, started.id), context());
    store.endRun(WORKER, run, { outcome: "finished" });
    store.appendReview(REVIEWER, { taskId: started.id, verdict: "pass", commitSha: "abc" });

    const history = taskHistory(store, WORKER, { id: started.id });
    const kinds = history.trail.map((entry) => entry.what);
    expect(kinds[0]).toBe("start");
    for (const kind of ["run", "gate_denial", "check_run", "close", "push", "review"] as const) expect(kinds).toContain(kind);
    expect(kinds.filter((kind) => kind === "gate_denial").length).toBe(1);
    const ats = history.trail.map((entry) => entry.at);
    expect([...ats].sort()).toEqual(ats);

    const checks = history.trail.filter((entry): entry is Extract<TrailEntry, { what: "check_run" }> => entry.what === "check_run");
    expect(checks.map((check) => check.result)).toEqual(["failed", "passed"]);
    expect(checks[0]!.refusal).toBe("`echo it broke here && exit 3` exited 3");
    expect(checks[0]!.commands[0]).toMatchObject({ command: "echo it broke here && exit 3", status: "failed", exitCode: 3 });
    expect(checks[0]!.commands[0]!.outputTail).toContain("it broke here");
    expect(typeof checks[0]!.commands[0]!.durationMs).toBe("number");
    expect(checks[1]!.refusal).toBeNull();
    expect(kinds.indexOf("check_run")).toBeLessThan(kinds.indexOf("close"));
  });

  test("a close refused for unfinished items is a change that names each one's number and note, and nothing else of the spec", async () => {
    const started = taskStart(store, PLANNER, spec({ criteria: ["SC1: it reads", "SC2: it writes", "SC3: it streams"] }), context());
    commitWork(started.worktree);
    const checklist = [
      { item: 1, done: true, note: "read.test.ts passes" },
      { item: 2, done: false, note: "the library cannot write it" },
      { item: 3, done: false, note: "needs the writer" },
    ];
    await refusal(() => taskClose(store, WORKER, { id: started.id, checklist }, context()));
    taskStart(store, PLANNER, { reopen: started.id, note: "reading is enough", criteria: ["SC1: it reads"] }, context());
    await taskClose(store, WORKER, allDone(store, started.id), context());

    const details = taskHistory(store, PLANNER, { id: started.id }).trail.flatMap((entry) => ("detail" in entry ? [entry] : []));
    expect(details.find((entry) => entry.what === "change")!.detail).toEqual({
      unfinished: [
        { item: 2, note: "the library cannot write it" },
        { item: 3, note: "needs the writer" },
      ],
    });
    // The start, the reopen, the close and the push show no spec and no items.
    expect(details.filter((entry) => "unfinished" in entry.detail)).toHaveLength(1);
    expect(details.filter((entry) => "spec" in entry.detail)).toEqual([]);
  });

  test("holds the drop with its reason and the task started to replace it", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    taskDrop(store, PLANNER, { id: started.id, reason: "the approach is wrong" }, context());
    const replacement = taskStart(store, PLANNER, spec({ replaces: started.id }), context());

    const trail = taskHistory(store, REVIEWER, { id: started.id }).trail;
    const drop = trail.find((entry) => entry.what === "abandon") as { detail: Record<string, unknown> };
    expect(drop.detail).toEqual({ state: "abandoned", cause: "abandoned", cause_ref: null, note: "the approach is wrong", abandon_reason: "the approach is wrong" });
    expect(trail.at(-1)).toMatchObject({ what: "replaced_by", task: replacement.id });
  });
});

describe("check_dry_run", () => {
  test("runs the project's checks and the given commands on the base branch, records nothing, and removes its worktree", async () => {
    const tasksBefore = store.listTasks().length;
    const eventsBefore = store.newestEventId();
    const result: CheckDryRunResult = await checkDryRun(store, PLANNER, { commands: ["test -f README.md && echo found"] }, context());
    expect(result.tip).toEqual({ feature: null, baseBranch: "main", commit: git(project, "rev-parse", "main") });
    expect(result.passed).toBe(true);
    expect(result.results.map((one) => [one.command, one.status, one.exitCode])).toEqual([
      ["echo project check", "passed", 0],
      ["test -f README.md && echo found", "passed", 0],
    ]);
    expect(result.results[1]!.outputTail).toContain("found");
    expect(result.cleanupProblem).toBeUndefined();
    expect(store.listTasks().length).toBe(tasksBefore);
    expect(store.newestEventId()).toBe(eventsBefore);
    expect(extraWorktrees()).toEqual([]);
    expect(dryRunFolders()).toEqual([]);
  });

  test("reports passing and failing lint candidates only when explicitly dry-run on the base", async () => {
    writeFileSync(path.join(project, "bun.lock"), "");
    writeFileSync(path.join(project, "package.json"), JSON.stringify({ scripts: { "lint:pass": "echo clean", "lint:fail": "exit 3" } }));
    git(project, "add", "bun.lock", "package.json");
    git(project, "commit", "-qm", "Add fixture lint scripts");
    const { checks, check_candidates } = discoverChecks(project);
    expect(checks).toEqual([]);
    expect(check_candidates.map(({ command }) => command)).toEqual(["bun run lint:fail", "bun run lint:pass"]);

    const passed = await checkDryRun(store, PLANNER, { commands: ["bun run lint:pass"] }, context());
    const failed = await checkDryRun(store, PLANNER, { commands: ["bun run lint:fail"] }, context());
    expect(passed).toMatchObject({ passed: true, tip: { baseBranch: "main" } });
    expect(failed).toMatchObject({ passed: false, tip: { baseBranch: "main" } });
    expect(failed.results.at(-1)).toMatchObject({ command: "bun run lint:fail", status: "failed" });
    expect(readSettings(store).checks).toEqual(["echo project check"]);
  });

  test("checks a feature branch's tip, runs every command after a failure, and removes its worktree", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    await taskClose(store, WORKER, allDone(store, started.id), context());
    const tip = git(project, "rev-parse", FEATURE);

    const result = await checkDryRun(store, PLANNER, { feature: FEATURE, commands: ["echo bad && exit 4", "test -f src/a/work.ts"] }, context());
    expect(result.tip).toEqual({ feature: FEATURE, baseBranch: null, commit: tip });
    expect(result.passed).toBe(false);
    expect(result.results.map((one) => one.status)).toEqual(["passed", "failed", "passed"]);
    expect(result.results[1]).toMatchObject({ exitCode: 4 });
    expect(result.results[1]!.outputTail).toContain("bad");
    expect(extraWorktrees().filter((dir) => dir.includes("dry-run-"))).toEqual([]);
    expect(dryRunFolders()).toEqual([]);
  });

  test("links the shared folders into its worktree and leaves the main folder's copy whole", async () => {
    mkdirSync(path.join(project, "deps"));
    writeFileSync(path.join(project, "deps", "lib.txt"), "shared\n");
    writeSetting(store, HUMAN, "shared_folders", ["deps"]);
    const result = await checkDryRun(store, PLANNER, { commands: ["test -f deps/lib.txt"] }, context());
    expect(result.passed).toBe(true);
    expect(existsSync(path.join(project, "deps", "lib.txt"))).toBe(true);
    expect(dryRunFolders()).toEqual([]);
  });

  test("removes its worktree when the run errors part way", async () => {
    // The feature branch holds a file where the main folder holds a shared folder, so linking it fails.
    const started = taskStart(store, PLANNER, spec({ files: ["deps"] }), context());
    writeFileSync(path.join(started.worktree, "deps"), "a file\n");
    git(started.worktree, "add", "-f", "deps");
    git(started.worktree, "commit", "-q", "-m", "a file named deps");
    await taskClose(store, WORKER, allDone(store, started.id), context());
    mkdirSync(path.join(project, "deps", "inner"), { recursive: true });
    writeSetting(store, HUMAN, "shared_folders", ["deps/inner"]);

    await expect(checkDryRun(store, PLANNER, { feature: FEATURE }, context())).rejects.toThrow();
    expect(extraWorktrees().filter((dir) => dir.includes("dry-run-"))).toEqual([]);
    expect(dryRunFolders()).toEqual([]);
    expect(existsSync(path.join(project, "deps", "inner"))).toBe(true);
  });

  test("refuses an unknown feature branch, both feature and repo, and nothing to run", async () => {
    expect((await refusal(() => checkDryRun(store, PLANNER, { feature: "feat/none" }, context()))).code).toBe("not_found");
    expect((await refusal(() => checkDryRun(store, PLANNER, { feature: FEATURE, repo: "." }, context()))).code).toBe("invalid_input");
    writeSetting(store, HUMAN, "checks", []);
    expect((await refusal(() => checkDryRun(store, PLANNER, {}, context()))).message).toContain("nothing to run");
    expect(dryRunFolders()).toEqual([]);
  });

  test("is the planner's: a worker and the reviewer are refused", async () => {
    for (const actor of [WORKER, REVIEWER]) {
      const refused = await refusal(() => OPERATIONS.check_dry_run.run(store, actor, {}, context()));
      expect(refused.message).toContain("(checks.dry-run)");
    }
    const result = (await OPERATIONS.check_dry_run.run(store, PLANNER, {}, context())) as CheckDryRunResult;
    expect(result.passed).toBe(true);
  });
});
