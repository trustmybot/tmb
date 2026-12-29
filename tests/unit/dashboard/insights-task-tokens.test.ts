// The Tokens per task card: the read answers each period's ended tasks oldest first with the tokens of their runs,
// capped at the newest; the card draws one column per task that opens it, an empty slot for a task with no recorded
// tokens, and with Compare Periods on one strip per period, named in words, on one scale.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { NO_FILTERS, TASK_STRIP_LIMIT } from "../../../src/dashboard/record/insights.ts";
import type { InsightTaskTokens, TaskTokens } from "../../../src/dashboard/web/api/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// Imported by a computed path: the tests' tsconfig has no JSX setting for a .tsx import.
const WEB = path.join(REPO_ROOT, "src", "dashboard", "web");
const { taskTokens } = await import(path.join(WEB, "views", "insights", "taskTokens.ts"));
const { instantWords } = await import(path.join(WEB, "views", "insights", "format.ts"));
const { ColumnChart, ColumnPanels } = await import(path.join(WEB, "ui", "index.ts"));

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const at = (day: string, hour = 12) => `${day}T${String(hour).padStart(2, "0")}:00:00.000Z`;
const used = (output: number) => [{ model: "opus", inputTokens: 10, outputTokens: output, cacheReadTokens: 30, cacheWriteTokens: 5 }];

describe("the read", () => {
  let record: TestRecord;
  let store: Store;
  let db: Database;
  let queries: RecordQueries;
  let issueId: string;

  beforeEach(() => {
    record = openRecord();
    ({ store } = record);
    issueId = store.createIssue(PLANNER, { title: "An issue" });
    db = new Database(record.path);
    queries = new RecordQueries(db);
  });

  afterEach(() => {
    db.close();
    record.close();
  });

  const task = (title: string, endedAt: string | null) => {
    const id = store.appendTask(PLANNER, { issueId, title, state: "in_progress", kind: "code" });
    if (endedAt !== null) store.backdated(endedAt, () => store.updateTask(PLANNER, id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: COMMIT }));
    return id;
  };
  const run = (actor: Actor, taskId: string, startedAt: string, cost: unknown, toolCalls?: number) => {
    const id = store.appendRun(actor, { taskId, role: (actor as { role: string }).role, startedAt });
    db.query("UPDATE runs SET cost = ?, tool_calls = ? WHERE id = ?").run(cost === null ? null : JSON.stringify(cost), toolCalls ?? null, id);
    return id;
  };
  const december = { period: { from: "2026-12-01", to: "2026-12-10" }, filters: NO_FILTERS, tzOffset: 0 };

  test("one row per task that ended in the period, oldest first, with the tokens of all its runs whenever they ran", () => {
    const late = task("Late", at("2026-12-09"));
    const early = task("Early", at("2026-12-02"));
    task("Before the period", at("2026-11-20"));
    task("Still open", null);
    run(WORKER, early, at("2026-11-25"), used(100), 4);
    run(REVIEWER, early, at("2026-12-02", 9), used(20), 1);
    run(WORKER, late, at("2026-12-08"), used(7));
    const read = queries.insights.insightTaskTokens(december);
    expect(read.periods).toHaveLength(1);
    expect(read.periods[0]).toMatchObject({ from: "2026-12-01", to: "2026-12-10", ended: 2 });
    expect(read.periods[0]!.tasks).toEqual([
      { id: early, title: "Early", endedAt: at("2026-12-02"), runs: 2, notMeasured: 0, tokens: { input: 20, output: 120, cacheRead: 60, cacheWrite: 10 }, toolCalls: 5 },
      { id: late, title: "Late", endedAt: at("2026-12-09"), runs: 1, notMeasured: 0, tokens: { input: 10, output: 7, cacheRead: 30, cacheWrite: 5 }, toolCalls: null },
    ]);
  });

  test("a task with no measured run has no tokens, never zero, and its unmeasured runs are counted", () => {
    const bare = task("No runs", at("2026-12-03"));
    const unmeasured = task("Not measured", at("2026-12-04"));
    run(WORKER, unmeasured, at("2026-12-04", 8), null);
    const tasks = queries.insights.insightTaskTokens(december).periods[0]!.tasks;
    expect(tasks.map(({ id, runs, notMeasured, tokens }) => ({ id, runs, notMeasured, tokens }))).toEqual([
      { id: bare, runs: 0, notMeasured: 0, tokens: null },
      { id: unmeasured, runs: 1, notMeasured: 1, tokens: null },
    ]);
  });

  test("a filter keeps a task's runs it names, and leaves out a task none of whose runs it keeps", () => {
    const both = task("Both roles", at("2026-12-03"));
    const worked = task("Worker only", at("2026-12-04"));
    run(WORKER, both, at("2026-12-03", 8), used(100));
    run(REVIEWER, both, at("2026-12-03", 9), used(20));
    run(WORKER, worked, at("2026-12-04", 8), used(50));
    const tasks = queries.insights.insightTaskTokens({ ...december, filters: { ...NO_FILTERS, role: ["reviewer"] } }).periods[0]!.tasks;
    expect(tasks.map(({ id, runs, tokens }) => [id, runs, tokens?.output])).toEqual([[both, 1, 20]]);
  });

  test("a period holds at most the limit, the last to end, and says how many ended", () => {
    expect(TASK_STRIP_LIMIT).toBe(200);
    const ids = Array.from({ length: TASK_STRIP_LIMIT + 3 }, (_, i) => task(`Task ${i}`, new Date(Date.parse(at("2026-12-01", 0)) + i * 60_000).toISOString()));
    const read = queries.insights.insightTaskTokens(december);
    expect(read.limit).toBe(TASK_STRIP_LIMIT);
    expect(read.periods[0]!.ended).toBe(TASK_STRIP_LIMIT + 3);
    expect(read.periods[0]!.tasks.map(({ id }) => id)).toEqual(ids.slice(3));
  });

  test("with periods to compare, one list per period, Period 1 first", () => {
    const second = task("In Period 2", at("2026-12-05"));
    const first = task("In Period 1", at("2026-11-20"));
    const third = task("In Period 3", at("2026-10-05"));
    const read = queries.insights.insightTaskTokens(december, { baseline: { from: "2026-11-15", to: "2026-11-30" }, later: [{ from: "2026-10-01", to: "2026-10-10" }] });
    expect(read.periods.map(({ from, to, tasks }) => [from, to, tasks.map(({ id }) => id)])).toEqual([
      ["2026-11-15", "2026-11-30", [first]],
      ["2026-12-01", "2026-12-10", [second]],
      ["2026-10-01", "2026-10-10", [third]],
    ]);
  });
});

const tokens = (output: number) => ({ input: 10, output, cacheRead: 30, cacheWrite: 0 });
const ended = (id: string, endedAt: string, held: Partial<TaskTokens> = {}): TaskTokens => ({ id, title: `Task ${id}.`, endedAt, runs: 1, notMeasured: 0, tokens: tokens(100), toolCalls: 3, ...held });
const readOf = (...periods: TaskTokens[][]): InsightTaskTokens => ({ minSample: 10, limit: 200, notMeasured: 0, periods: periods.map((tasks, i) => ({ from: `2026-12-0${i + 1}`, to: `2026-12-0${i + 1}`, ended: tasks.length, tasks })) });
const LAST_7 = { preset: "7" };
const html = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(element);

describe("the card", () => {
  const one = readOf([ended("a", at("2026-12-01"), { tokens: tokens(40), runs: 2 }), ended("b", at("2026-12-01", 13), { tokens: null, notMeasured: 1 }), ended("c", at("2026-12-01", 14), { tokens: tokens(90) })]);

  test("one column per task in the order they ended, its height the task's tokens, and a column opens the task's page", () => {
    const m = taskTokens(one, LAST_7, "output");
    expect(m.strips).toHaveLength(1);
    const { categories, series } = m.strips[0]!.chart;
    expect(categories.map((c: { key: string }) => c.key)).toEqual(["a", "b", "c"]);
    expect(categories[0]).toMatchObject({ label: "Task a", values: { [series[0].key]: 40 }, basis: `ended ${instantWords(at("2026-12-01"))}, on 2 runs`, links: { [series[0].key]: { href: "#/tasks/a", name: "Opens the task" } } });
    expect(categories[2].values).toEqual({ [series[0].key]: 90 });
    expect(m.max).toBe(90);
    const markup = html(createElement(ColumnChart, { ...m.strips[0]!.chart, max: m.max }));
    expect(markup).toContain(`Task a: 40 output tokens, ended ${instantWords(at("2026-12-01"))}, on 2 runs`);
    expect(markup).toContain('href="#/tasks/a"');
    expect(markup).toContain('href="#/tasks/c"');
  });

  test("a task with no recorded tokens is an empty slot, not a zero, counted in the card's words and named in its table", () => {
    const m = taskTokens(one, LAST_7, "output");
    const slot = m.strips[0]!.chart.categories[1];
    expect(slot).toMatchObject({ key: "b", values: {}, notMeasured: true });
    expect(slot.links).toBeUndefined();
    expect(m.note).toBe("1 task with no output tokens recorded, each an empty slot, not a zero");
    const markup = html(createElement(ColumnChart, { ...m.strips[0]!.chart, max: m.max }));
    expect(markup).toContain('data-category="b" data-not-measured=""');
    expect(markup).not.toContain('href="#/tasks/b"');
    expect(markup).not.toContain("Task b: 0");
    expect(m.table.columns).toEqual(["Task", "Ended", "Output tokens", "Runs", "Runs not measured"]);
    expect(m.table.rows).toEqual([
      ["Task a.", at("2026-12-01"), 40, 2, 0],
      ["Task b.", at("2026-12-01", 13), "not measured", 1, 1],
      ["Task c.", at("2026-12-01", 14), 90, 1, 0],
    ]);
    expect(m.table.rowLinks.map((link: { href: string }) => link.href)).toEqual(["#/tasks/a", "#/tasks/b", "#/tasks/c"]);
  });

  test("it follows the Tokens card's switch: total tokens, cache read share and tool uses", () => {
    const valueOf = (figure: string) => Object.values(taskTokens(one, LAST_7, figure).strips[0]!.chart.categories[0].values)[0];
    expect(valueOf("total")).toBe(80);
    expect(valueOf("cacheShare")).toBe(0.75);
    expect(valueOf("toolUses")).toBe(3);
    expect(taskTokens(one, LAST_7, "toolUses").table.columns[2]).toBe("Tool uses");
  });

  test("too few tasks are called so, a period cut to the limit says how many it shows, and no task at all is no data", () => {
    expect(taskTokens(one, LAST_7, "output").basis).toBe("3 closed tasks, too few to compare");
    const many = readOf(Array.from({ length: 12 }, (_, i) => ended(`t${i}`, at("2026-12-01", i))));
    expect(taskTokens(many, LAST_7, "output")).toMatchObject({ basis: "12 closed tasks", remarks: [] });
    const cut = { ...many, periods: [{ ...many.periods[0]!, ended: 340 }] };
    expect(taskTokens(cut, LAST_7, "output").remarks).toEqual(["the last 12 of 340 closed tasks to end are shown."]);
    expect(taskTokens(readOf([]), LAST_7, "output")).toMatchObject({ empty: true, emptyText: undefined, label: "No task ended in the last 7 days" });
    expect(taskTokens(readOf([ended("x", at("2026-12-01"), { tokens: null })]), LAST_7, "output")).toMatchObject({ empty: true, emptyText: "No task that ended in the last 7 days has output tokens recorded" });
  });

  test("with Compare Periods on, one strip per period named in words, all on one scale, and the table names each row's period", () => {
    const two = readOf([ended("a", at("2026-12-01"), { tokens: tokens(1000) })], [ended("b", at("2026-12-02"), { tokens: tokens(10) })]);
    const m = taskTokens(two, LAST_7, "output");
    expect(m.strips.map((strip: { title: string }) => strip.title)).toEqual(["Period 1 (baseline), 1 Dec 2026", "Period 2, 2 Dec 2026"]);
    expect(m.max).toBe(1000);
    expect(m.basis).toBe("Period 1: 1 closed task, too few to compare; Period 2: 1 closed task, too few to compare");
    expect(m.table.columns.slice(0, 3)).toEqual(["Task", "Period", "Ended"]);
    expect(m.table.rows.map((row: unknown[]) => row[1])).toEqual(["Period 1", "Period 2"]);
    const panels = m.strips.map(({ key, title, chart }: { key: string; title: string; chart: object }) => ({ key, title, ...chart, max: m.max }));
    const markup = html(createElement(ColumnPanels, { panels }));
    expect(markup).toContain("Period 1 (baseline), 1 Dec 2026</h4>");
    expect(markup).toContain("Period 2, 2 Dec 2026</h4>");
    const ticksOf = (section: string) => [...section.matchAll(/data-tick="([^"]+)"/g)].map((tick) => tick[1]);
    const [first, second] = markup.split("<section").slice(1);
    expect(ticksOf(first!).at(-1)).toBe("1000");
    expect(ticksOf(second!)).toEqual(ticksOf(first!));
    expect([...markup.matchAll(/data-pattern="([^"]+)"/g)].map((fill) => fill[1])).toEqual(["solid", "solid"]);
  });
});
