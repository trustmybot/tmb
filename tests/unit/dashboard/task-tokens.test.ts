// A task's tokens as the reads answer them: the list, the task's page and a pinned row give one
// total over its own runs, with the branch reviews that covered it apart, and each run gives the kinds its record holds.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { type Actor, openProjectStore, projectDbPath, type Store } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Row = Record<string, unknown>;

// Imported by a computed path: the tests' tsconfig has no JSX setting for a .tsx import.
const { TaskPage } = await import(path.join(REPO_ROOT, "src", "dashboard", "web", "views", "tasks", "TaskPage.tsx"));

const { RunList } = await import(path.join(REPO_ROOT, "src", "dashboard", "web", "views", "runs", "RunsView.tsx"));

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const STARTED = "2026-01-01T10:00:00.000Z";

const used = (input: number, output = 0, cacheRead = 0, cacheWrite = 0, model = "opus") => ({ model, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite });

let project: string;
let store: Store;
let db: Database;
let queries: RecordQueries;
let issueId: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-task-tokens-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  issueId = store.createIssue(PLANNER, { title: "An issue" });
  db = new Database(projectDbPath(project));
  queries = new RecordQueries(db);
});

afterEach(() => {
  db.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const feature = (name: string) => store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit: COMMIT });
const task = (featureId?: string) => store.appendTask(PLANNER, { issueId, title: "A task", state: "in_progress", kind: "code", ...(featureId === undefined ? {} : { featureId }) });
/** Stores a run's cost as given, so a test can hold a shape an older or a newer writer left. */
const setCost = (runId: string, cost: unknown, source: string | null = null) => db.query("UPDATE runs SET cost = ?, usage_source = ? WHERE id = ?").run(cost === null ? null : JSON.stringify(cost), source, runId);
const work = (taskId: string, cost: unknown, source: string | null = null) => {
  const id = store.appendRun(WORKER, { taskId, role: "worker", startedAt: STARTED });
  setCost(id, cost, source);
  return id;
};
const reviewed = (target: { taskId?: string; featureId?: string }, runId: string | null) => store.appendReview(REVIEWER, { ...target, commitSha: COMMIT, verdict: "pass", findings: [], runId });
const reviewRun = (cost: unknown) => {
  const id = store.appendRun(REVIEWER, { role: "reviewer", startedAt: STARTED });
  setCost(id, cost);
  return id;
};
const listed = (id: string) => queries.tasks().find((row) => row.id === id)!.tokens;
const shared = (id: string) => queries.tasks().find((row) => row.id === id)!.branch_reviews;
const detailOf = (id: string) => queries.taskDetail(id)! as { task: Row; runs: Row[]; reviews: Array<Row & { run: Row | null }> };

describe("a task's total", () => {
  test("sums every kind of its own runs, and holds the branch reviews that covered it apart with how many tasks share them", () => {
    const branch = feature("feat/one");
    const [first, second, elsewhere] = [task(branch), task(branch), task(feature("feat/other"))];
    work(first, [used(1, 2, 3, 4), used(10, 0, 0, 0, "haiku")]);
    work(first, [used(100)]);
    work(second, [used(5)]);
    work(elsewhere, [used(7)]);
    reviewed({ featureId: branch }, reviewRun([used(1000)]));
    const unstarted = task(branch);
    expect(listed(first)).toEqual({ total: 120, runs: 2, notMeasured: 0 });
    expect(listed(second)).toEqual({ total: 5, runs: 1, notMeasured: 0 });
    expect(listed(elsewhere)).toEqual({ total: 7, runs: 1, notMeasured: 0 });
    for (const id of [first, second]) expect(shared(id)).toMatchObject({ tasks: 2, tokens: { total: 1000, runs: 1, notMeasured: 0 } });
    for (const id of [elsewhere, unstarted]) expect(shared(id)).toBeNull();
  });

  test("counts a run once however many reviews it wrote, and a review of the task itself", () => {
    const branch = feature("feat/one");
    const id = task(branch);
    work(id, [used(1)]);
    const twice = reviewRun([used(10)]);
    reviewed({ featureId: branch }, twice);
    reviewed({ featureId: branch }, twice);
    reviewed({ taskId: id }, reviewRun([used(200)]));
    reviewed({ taskId: id }, null);
    expect(listed(id)).toEqual({ total: 201, runs: 2, notMeasured: 0 });
    expect(shared(id)).toMatchObject({ tasks: 1, tokens: { total: 10, runs: 1, notMeasured: 0 } });
  });

  test("never holds one run on both sides: a run on the task that wrote a branch review of it is shared", () => {
    const branch = feature("feat/one");
    const id = task(branch);
    reviewed({ featureId: branch }, work(id, [used(30)]));
    expect(listed(id)).toEqual({ total: null, runs: 0, notMeasured: 0 });
    expect(shared(id)).toMatchObject({ tasks: 1, tokens: { total: 30, runs: 1 } });
  });

  test("leaves out a branch review made before the task's first run, as the timeline does", () => {
    const branch = feature("feat/one");
    const id = task(branch);
    work(id, [used(5)]);
    store.backdated("2026-01-01T09:00:00.000Z", () => reviewed({ featureId: branch }, reviewRun([used(1000)])));
    expect(shared(id)).toBeNull();
    expect(detailOf(id).reviews).toEqual([]);
  });

  test("counts the runs left out, is null when none was measured, and rests on no run for a task with none", () => {
    const [some, none, idle] = [task(), task(), task()];
    work(some, [used(10)]);
    work(some, null);
    work(none, null);
    work(none, [used(10)], "not_measured");
    work(none, []);
    expect(listed(some)).toEqual({ total: 10, runs: 2, notMeasured: 1 });
    expect(listed(none)).toEqual({ total: null, runs: 3, notMeasured: 3 });
    expect(listed(idle)).toEqual({ total: null, runs: 0, notMeasured: 0 });
  });

  test("is the same on the task's page and on its pinned row", () => {
    const id = task();
    work(id, [used(48_000, 563)]);
    work(id, null);
    store.recordSettingChange({ kind: "human" }, { key: "pins.tasks", repo: null, oldValue: null, newValue: JSON.stringify([{ kind: "task", id, at: STARTED }]) });
    expect(detailOf(id).task.tokens).toEqual(listed(id));
    expect(queries.pins("tasks").pins.map((pin) => pin.row.tokens)).toEqual([listed(id)]);
    const page = renderToStaticMarkup(createElement(TaskPage, { detail: { ...detailOf(id), check_runs: [] } }));
    const header = /data-task-tokens[^>]*>(.*?)<\/div>/s.exec(page)![1]!;
    expect(header).toContain('title="48,563 tokens, 1 of 2 runs not measured"');
    expect(header).toContain(">49k tokens<");
    expect(header).toContain("not all measured");
  });
});

describe("a run's kinds", () => {
  const usage = (cost: unknown) => {
    const id = task();
    work(id, cost);
    return detailOf(id).runs[0]!.usage;
  };

  test("are summed over its models, with a kind that is recorded as 0 kept", () => {
    expect(usage([used(1, 2, 3, 0), used(10, 20, 30, 0, "haiku")])).toEqual({
      total: 66,
      kinds: [{ kind: "input", tokens: 11 }, { kind: "output", tokens: 22 }, { kind: "cache read", tokens: 33 }, { kind: "cache write", tokens: 0 }],
    });
  });

  test("leave out one the record does not hold, and keep one tmb has no name for, but no sum", () => {
    expect(usage({ tokens_in: 5, tokens_out: 6 })).toEqual({ total: 11, kinds: [{ kind: "input", tokens: 5 }, { kind: "output", tokens: 6 }] });
    expect(usage([{ ...used(1), reasoningTokens: 9, totalTokens: 10, price: 3 }])).toMatchObject({ total: 10, kinds: [{ kind: "input" }, { kind: "output" }, { kind: "cache read" }, { kind: "cache write" }, { kind: "reasoning", tokens: 9 }] });
  });

  test("are null for a run that was not measured, and a review holds its reviewer's", () => {
    expect(usage(null)).toBeNull();
    const id = task();
    reviewed({ taskId: id }, reviewRun([used(8)]));
    expect(detailOf(id).reviews[0]!.run!.usage).toMatchObject({ total: 8 });
  });
});

describe("one run's total", () => {
  const figureOf = (markup: string) => /<span data-usage[^>]*><span title="([\d,]+) tokens[^"]*">([^< ]+)/.exec(markup)!.slice(1);

  test("is the same on Runs & Gates and on the task's timeline, over every kind, with the kinds in the list's tooltip", () => {
    const id = task();
    const runId = work(id, [used(1_000, 200, 30_000, 4_000)]);
    const runs = queries.runs(10);
    expect(runs.map((run) => run.id)).toEqual([runId]);
    const list = renderToStaticMarkup(createElement(RunList, { runs, checks: [] }));
    const page = renderToStaticMarkup(createElement(TaskPage, { detail: { ...detailOf(id), check_runs: [] } }));
    const timeline = /<li[^>]*data-timeline="work".*?<\/summary>/s.exec(page)![0];
    expect(figureOf(list)).toEqual(["35,200", "35k"]);
    expect(figureOf(timeline)).toEqual(figureOf(list));
    expect(list).toContain('title="35,200 tokens, input 1,000, output 200, cache read 30,000, cache write 4,000"');
  });
});
