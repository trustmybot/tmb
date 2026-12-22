// The Insights reads (dashboard-charts-design, "Server"), run as `tmb dashboard` over a record this
// file prepares, its times counted back from today so they fall in the 7, 30 and 90 day presets.
// Each route answers numbers a test works out by hand from the runs, reviews, check runs and task
// events below; a row without a measure is not measured, never zero.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { type Actor, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { newId } from "../../../src/engine/platform/index.ts";
import type { ComparedMeasure, InsightChecks, InsightCompare, InsightOutcomes, InsightQuality, InsightThroughput, InsightTime, InsightTokens, InsightTools } from "../../../src/dashboard/web/api/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const DAY_MS = 86_400_000;

/** The UTC day `daysAgo` days before today, as YYYY-MM-DD. */
const dayBack = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
/** An instant on that day at `time` UTC. */
const at = (daysAgo: number, time: string) => `${dayBack(daysAgo)}T${time}:00.000Z`;
/** The day an instant falls on at `tzOffset` minutes east of UTC. */
const dayOf = (instant: string, tzOffset = 0) => new Date(Date.parse(instant) + tzOffset * 60_000).toISOString().slice(0, 10);

const opus = (input: number, output: number, cacheRead: number, cacheWrite: number) => ({ model: "opus", inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite });
const tool = (calls: number) => ({ calls, resultChars: 10 * calls });
const NINE_TOOLS = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`t${i + 1}`, tool(1)]));

/** The prepared runs: when each started, for the tests that read them by day. */
const RUN = {
  finished: at(1, "10:00"),
  lateStopped: at(1, "23:30"),
  running: at(0, "00:05"),
  reviewer: at(0, "00:10"),
  planner: at(2, "10:00"),
  old: at(40, "10:00"),
};
const OLD_CLOSE = at(3, "12:00");

let scratch: string;
let dashboard: RunningDashboard;
const made = {} as { feature: string; firstPassTask: string; failedTask: string; oldClose: string };

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-")));
  gitRepo(scratch, { "README.md": "insights\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const issueId = store.createIssue(PLANNER, { title: "Charts" });
    made.feature = store.createFeature(PLANNER, { name: "charts", baseBranch: "main", baseCommit: COMMIT });
    made.firstPassTask = store.appendTask(PLANNER, { issueId, title: "Passes first", state: "done", kind: "code", featureId: made.feature });
    made.failedTask = store.appendTask(PLANNER, { issueId, title: "Fails once", state: "in_progress", kind: "code", featureId: made.feature });
    const oldClose = store.appendTask(PLANNER, { issueId, title: "Closed under the old name", state: "done", kind: "code" });

    const finished = store.appendRun(WORKER, { role: "worker", startedAt: RUN.finished, model: "opus", effort: "high" });
    store.endRun(WORKER, finished, {
      endedAt: at(1, "10:05"),
      outcome: "finished",
      cost: [opus(100, 50, 300, 100)],
      usage: { usageSource: "transcript", toolCalls: 4, tools: { Read: tool(3), Bash: tool(1) } },
    });
    const lateStopped = store.appendRun(WORKER, { role: "worker", startedAt: RUN.lateStopped, model: "sonnet" });
    store.endRun(WORKER, lateStopped, {
      endedAt: at(1, "23:45"),
      outcome: "stopped",
      stopCause: "max_turns",
      cost: [opus(200, 100, 0, 0), { model: "haiku", inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      usage: { usageSource: "transcript", toolCalls: 10, tools: { Bash: tool(6), Edit: tool(4) } },
    });
    store.appendRun(WORKER, { role: "worker", startedAt: RUN.running });
    const reviewer = store.appendRun(REVIEWER, { role: "reviewer", startedAt: RUN.reviewer, model: "opus", effort: "high" });
    store.endRun(REVIEWER, reviewer, { endedAt: at(0, "00:11"), outcome: "finished", cost: null, usage: { usageSource: "transcript", toolCalls: 2 } });
    const planner = store.appendRun(PLANNER, { role: "planner", startedAt: RUN.planner });
    store.endRun(PLANNER, planner, { endedAt: at(2, "10:10"), outcome: "stopped", cost: [opus(0, 0, 0, 0)] });
    const old = store.appendRun(WORKER, { role: "worker", startedAt: RUN.old });
    store.endRun(WORKER, old, { endedAt: at(40, "10:01"), outcome: "finished", cost: [opus(1000, 10, 0, 0)], usage: { usageSource: "transcript", toolCalls: 9, tools: NINE_TOOLS } });

    const review = (target: { featureId?: string; taskId?: string }, verdict: string, carriedFrom?: string, runId?: string) =>
      store.backdated(at(1, "12:00"), () => store.appendReview(REVIEWER, { ...target, commitSha: COMMIT, verdict, carriedFrom: carriedFrom ?? null, runId: runId ?? null }));
    for (const verdict of ["fail", "fail", "pass", "fail"]) review({ featureId: made.feature }, verdict, undefined, reviewer);
    review({ taskId: made.firstPassTask }, "pass");
    const failed = review({ taskId: made.failedTask }, "fail");
    review({ taskId: made.failedTask }, "pass", failed);

    const check = (startedAt: string, end: { result: string; commands: unknown[] } | null) => {
      const id = store.appendCheckRun(WORKER, { taskId: made.failedTask, commitSha: COMMIT, startedAt });
      if (end !== null) store.endCheckRun(WORKER, id, end);
    };
    const command = (name: string, startedAt: string | null, endedAt: string | null, status = "passed") => ({ command: name, status, exitCode: 0, startedAt, endedAt, outputTail: "" });
    check(at(1, "10:04"), { result: "passed", commands: [command("bun test", at(1, "10:04"), `${dayBack(1)}T10:04:20.000Z`), command("bun run lint", `${dayBack(1)}T10:04:20.000Z`, `${dayBack(1)}T10:04:30.000Z`)] });
    check(at(0, "00:20"), { result: "failed", commands: [command("bun test", at(0, "00:20"), `${dayBack(0)}T00:20:30.000Z`, "failed"), command("bun run lint", null, null, "not_run")] });
    check(at(0, "00:30"), null);
    check(at(40, "10:00"), { result: "passed", commands: [command("bun test", at(40, "10:00"), `${dayBack(40)}T10:05:00.000Z`)] });

    made.oldClose = oldClose;
  } finally {
    store.close();
  }
  // An event from before schema version 31 closed a task under the old name `closed`.
  const db = new Database(projectDbPath(scratch));
  try {
    const newest = (db.query("SELECT max(id) AS id FROM events").get() as { id: string }).id;
    db.query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, at) VALUES (?, 'task', ?, 'updated', ?, 'human', ?)").run(newId(newest), made.oldClose, JSON.stringify({ state: "closed" }), OLD_CLOSE);
  } finally {
    db.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read<T>(route: string): Promise<T> {
  const res = await fetch(new URL(`api/insights/${route}`, dashboard.url));
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

const opusTokens = (input: number, output: number, cacheRead: number, cacheWrite: number) => ({ model: "opus", input, output, cacheRead, cacheWrite });

describe("tokens per day, by model", () => {
  test("30 days, oldest first, a day with no runs present with no models, a run with no cost not measured", async () => {
    const tokens = await read<InsightTokens>("tokens");
    expect(tokens).toEqual(await read<InsightTokens>("tokens?days=30&tz_offset=0"));
    expect(tokens.days).toHaveLength(30);
    expect(tokens.days.at(-1)!.day).toBe(dayBack(0));
    expect(tokens.days[0]!.day).toBe(dayBack(29));
    const on = (daysAgo: number) => tokens.days.find((d) => d.day === dayBack(daysAgo))!.models;
    expect(on(1)).toEqual([{ model: "haiku", input: 10, output: 1, cacheRead: 0, cacheWrite: 0 }, opusTokens(300, 150, 300, 100)]);
    expect(on(2)).toEqual([opusTokens(0, 0, 0, 0)]);
    expect(on(0)).toEqual([]);
    expect(on(5)).toEqual([]);
    // The running worker and the reviewer have no cost.
    expect(tokens.notMeasured).toBe(2);
  });

  test("90 days reach the run of 40 days ago; an hour east, the 23:30 run moves to its next day", async () => {
    const wide = await read<InsightTokens>("tokens?days=90");
    expect(wide.days).toHaveLength(90);
    expect(wide.days.find((d) => d.day === dayBack(40))!.models).toEqual([opusTokens(1000, 10, 0, 0)]);
    const east = await read<InsightTokens>("tokens?tz_offset=60");
    const models = (instant: string) => east.days.find((d) => d.day === dayOf(instant, 60))!.models;
    expect(models(RUN.finished)).toEqual([opusTokens(100, 50, 300, 100)]);
    expect(models(RUN.lateStopped)).toEqual([{ model: "haiku", input: 10, output: 1, cacheRead: 0, cacheWrite: 0 }, opusTokens(200, 100, 0, 0)]);
  });
});

describe("time per role", () => {
  test("duration, tool calls, output tokens and cache-hit share, each over the runs that have it", async () => {
    const time = await read<InsightTime>("time");
    expect(time.roles.map((r) => [r.role, r.runs])).toEqual([
      ["planner", 1],
      ["reviewer", 1],
      ["worker", 3],
    ]);
    const worker = time.roles.find((r) => r.role === "worker")!;
    // Ended runs only: 5 and 15 minutes; the running one is not measured.
    expect(worker.durationMs).toMatchObject({ count: 2, p50: 300_000, p95: 900_000, max: 900_000, notMeasured: 1 });
    expect(worker.durationMs.buckets.reduce((n, b) => n + b.count, 0)).toBe(2);
    expect(worker.toolCalls).toMatchObject({ count: 2, p50: 4, p95: 10, max: 10, notMeasured: 1 });
    expect(worker.outputTokens).toMatchObject({ count: 2, p50: 50, p95: 101, max: 101, notMeasured: 1 });
    // 300 / (100 + 300 + 100) and 0 / (210 + 0 + 0).
    expect(worker.cacheHitShare).toMatchObject({ count: 2, p50: 0, p95: 0.6, max: 0.6, notMeasured: 1 });
    const reviewer = time.roles.find((r) => r.role === "reviewer")!;
    expect(reviewer.durationMs).toMatchObject({ count: 1, p50: 60_000, p95: 60_000, max: 60_000, buckets: [{ from: 60_000, to: 60_000, count: 1 }], notMeasured: 0 });
    expect(reviewer.toolCalls).toMatchObject({ count: 1, p50: 2, notMeasured: 0 });
    expect(reviewer.outputTokens).toEqual({ count: 0, p50: null, p95: null, max: null, buckets: [], notMeasured: 1 });
    const planner = time.roles.find((r) => r.role === "planner")!;
    expect(planner.toolCalls).toMatchObject({ count: 0, notMeasured: 1 });
    expect(planner.outputTokens).toMatchObject({ count: 1, p50: 0, notMeasured: 0 });
    // A prompt of no tokens has no cache-hit share: not measured, never 0.
    expect(planner.cacheHitShare).toMatchObject({ count: 0, notMeasured: 1 });
    // The running worker, the reviewer with no cost and the planner with no tool calls.
    expect(time.notMeasured).toBe(3);
  });
});

describe("quality", () => {
  test("first-pass rate, check pass rate, verdict mix and attempts until the first pass", async () => {
    const quality = await read<InsightQuality>("quality");
    expect(quality).toMatchObject({
      reviewed: 3,
      passedFirst: 1,
      firstPassRate: 1 / 3,
      // The check run of 40 days ago is out of range; the one with no result is not measured.
      checkRuns: 2,
      checksPassed: 1,
      checkPassRate: 0.5,
      // The carried review is no new attempt and no verdict of its own.
      verdicts: { pass: 2, fail: 4 },
      notMeasured: 1,
    });
    expect(quality.attempts).toEqual([
      { kind: "feature", id: made.feature, name: "charts", attempts: 3, passed: true },
      { kind: "task", id: made.firstPassTask, name: "Passes first", attempts: 1, passed: true },
      { kind: "task", id: made.failedTask, name: "Fails once", attempts: 1, passed: false },
    ]);
  });
});

describe("throughput", () => {
  test("closed tasks per day, the old name closed counted, days with none 0", async () => {
    const throughput = await read<InsightThroughput>("throughput?days=7");
    expect(throughput.days.map((d) => d.day)).toEqual([6, 5, 4, 3, 2, 1, 0].map(dayBack));
    const closed = Object.fromEntries(throughput.days.map((d) => [d.day, d.closed]));
    expect(closed).toEqual({ [dayBack(6)]: 0, [dayBack(5)]: 0, [dayBack(4)]: 0, [dayBack(3)]: 1, [dayBack(2)]: 0, [dayBack(1)]: 0, [dayBack(0)]: 1 });
    expect(throughput.notMeasured).toBe(0);
  });
});

describe("tools", () => {
  test("calls per tool, most first; runs with no tools not measured", async () => {
    expect(await read<InsightTools>("tools")).toEqual({
      tools: [
        { tool: "Bash", calls: 7 },
        { tool: "Edit", calls: 4 },
        { tool: "Read", calls: 3 },
      ],
      other: { tools: 0, calls: 0 },
      notMeasured: 3,
    });
  });

  test("past the top tools, the rest is one other row", async () => {
    const tools = await read<InsightTools>("tools?days=90");
    expect(tools.tools).toHaveLength(8);
    expect(tools.tools.slice(0, 3).map((t) => t.tool)).toEqual(["Bash", "Edit", "Read"]);
    expect(tools.tools.slice(3).map((t) => t.tool)).toEqual(["t1", "t2", "t3", "t4", "t5"]);
    expect(tools.other).toEqual({ tools: 4, calls: 4 });
  });
});

describe("outcomes", () => {
  test("runs per day by outcome and stop cause; a run with neither outcome and a stop with no cause not measured", async () => {
    const outcomes = await read<InsightOutcomes>("outcomes?days=7");
    expect(outcomes.causes).toEqual(["failed", "max_turns", "canceled", "escalated", "stuck", "not_started"]);
    expect(outcomes.days).toHaveLength(7);
    const none = { failed: 0, max_turns: 0, canceled: 0, escalated: 0, stuck: 0, not_started: 0 };
    const on = (daysAgo: number) => outcomes.days.find((d) => d.day === dayBack(daysAgo));
    expect(on(1)).toEqual({ day: dayBack(1), finished: 1, stopped: 1, stopCauses: { ...none, max_turns: 1 } });
    expect(on(2)).toEqual({ day: dayBack(2), finished: 0, stopped: 1, stopCauses: none });
    expect(on(0)).toEqual({ day: dayBack(0), finished: 1, stopped: 0, stopCauses: none });
    expect(on(4)).toEqual({ day: dayBack(4), finished: 0, stopped: 0, stopCauses: none });
    expect(outcomes.notMeasured).toBe(1);
    expect(outcomes.stopCauseNotMeasured).toBe(1);
  });
});

describe("checks", () => {
  test("per command p50 and p95, slowest first; a command with no times not measured", async () => {
    expect(await read<InsightChecks>("checks")).toEqual({
      commands: [
        { command: "bun test", runs: 2, p50Ms: 20_000, p95Ms: 30_000 },
        { command: "bun run lint", runs: 1, p50Ms: 10_000, p95Ms: 10_000 },
      ],
      notMeasured: 1,
    });
    const wide = await read<InsightChecks>("checks?days=90");
    expect(wide.commands[0]).toEqual({ command: "bun test", runs: 3, p50Ms: 30_000, p95Ms: 300_000 });
  });
});

describe("the period", () => {
  test("from and to name any period, both days inclusive, every read over its days", async () => {
    const period = `from=${dayBack(2)}&to=${dayBack(1)}`;
    const tokens = await read<InsightTokens>(`tokens?${period}`);
    expect(tokens.days.map((d) => d.day)).toEqual([dayBack(2), dayBack(1)]);
    expect(tokens.days[1]!.models).toEqual([{ model: "haiku", input: 10, output: 1, cacheRead: 0, cacheWrite: 0 }, opusTokens(300, 150, 300, 100)]);
    expect(tokens.notMeasured).toBe(0);
    expect((await read<InsightThroughput>(`throughput?${period}`)).days).toEqual([
      { day: dayBack(2), closed: 0 },
      { day: dayBack(1), closed: 0 },
    ]);
    expect((await read<InsightOutcomes>(`outcomes?${period}`)).days.map((d) => [d.finished, d.stopped])).toEqual([
      [0, 1],
      [1, 1],
    ]);
    expect((await read<InsightTime>(`time?${period}`)).roles.map((r) => [r.role, r.runs])).toEqual([
      ["planner", 1],
      ["worker", 2],
    ]);
    expect((await read<InsightQuality>(`quality?${period}`)).checkRuns).toBe(1);
    expect((await read<InsightChecks>(`checks?${period}`)).commands.map((c) => c.command)).toEqual(["bun test", "bun run lint"]);
    expect((await read<InsightTools>(`tools?from=${dayBack(41)}&to=${dayBack(39)}`)).other).toEqual({ tools: 1, calls: 1 });
  });

  test("All Time starts on the record's first day, the run of 40 days ago included, and ends today", async () => {
    const tokens = await read<InsightTokens>("tokens?days=all");
    expect(tokens.days[0]!.day).toBe(dayBack(40));
    expect(tokens.days.at(-1)!.day).toBe(dayBack(0));
    expect(tokens.days[0]!.models).toEqual([opusTokens(1000, 10, 0, 0)]);
    expect((await read<InsightChecks>("checks?days=all")).commands[0]).toEqual({ command: "bun test", runs: 3, p50Ms: 30_000, p95Ms: 300_000 });
  });
});

describe("the filters", () => {
  test("role, model and effort narrow every read over runs, ~none naming the runs with none", async () => {
    const tokens = await read<InsightTokens>("tokens?role=reviewer");
    expect(tokens.days.every((d) => d.models.length === 0)).toBe(true);
    expect(tokens.notMeasured).toBe(1);
    expect((await read<InsightTime>("time?model=opus")).roles.map((r) => [r.role, r.runs])).toEqual([
      ["reviewer", 1],
      ["worker", 1],
    ]);
    expect((await read<InsightTime>("time?effort=~none")).roles.map((r) => [r.role, r.runs])).toEqual([
      ["planner", 1],
      ["worker", 2],
    ]);
    expect((await read<InsightTime>("time?role=planner&role=reviewer")).roles.map((r) => r.role)).toEqual(["planner", "reviewer"]);
    expect(await read<InsightTools>("tools?role=worker&model=sonnet")).toEqual({
      tools: [
        { tool: "Bash", calls: 6 },
        { tool: "Edit", calls: 4 },
      ],
      other: { tools: 0, calls: 0 },
      notMeasured: 0,
    });
    const outcomes = await read<InsightOutcomes>("outcomes?days=7&role=planner");
    expect(outcomes.days.reduce((n, d) => n + d.finished + d.stopped, 0)).toBe(1);
    expect(outcomes.notMeasured).toBe(0);
  });

  test("quality's reviews follow their reviewer run; its check runs, throughput and checks ignore the filters", async () => {
    const quality = await read<InsightQuality>("quality?model=opus");
    expect(quality.verdicts).toEqual({ pass: 1, fail: 3 });
    expect(quality.attempts.map((t) => t.kind)).toEqual(["feature"]);
    expect(quality.checkRuns).toBe(2);
    expect((await read<InsightQuality>("quality?role=worker")).reviewed).toBe(0);
    expect(await read<InsightThroughput>("throughput?role=planner&model=x")).toEqual(await read<InsightThroughput>("throughput"));
    expect(await read<InsightChecks>("checks?effort=high")).toEqual(await read<InsightChecks>("checks"));
  });

  test("the filters' options: the values the period's runs hold, most first and none last on a tie, counted under the other filters, a chosen value kept", async () => {
    type Options = Record<"role" | "model" | "effort", Array<{ value: string | null; runs: number }>>;
    expect(await read<Options>("filters")).toEqual({
      role: [
        { value: "worker", runs: 3 },
        { value: "planner", runs: 1 },
        { value: "reviewer", runs: 1 },
      ],
      model: [
        { value: "opus", runs: 2 },
        { value: null, runs: 2 },
        { value: "sonnet", runs: 1 },
      ],
      effort: [
        { value: null, runs: 3 },
        { value: "high", runs: 2 },
      ],
    });
    const narrowed = await read<Options>("filters?role=worker&model=gpt");
    expect(narrowed.model).toEqual([
      { value: "opus", runs: 1 },
      { value: "sonnet", runs: 1 },
      { value: null, runs: 1 },
      { value: "gpt", runs: 0 },
    ]);
    expect(narrowed.role).toEqual([
      { value: "planner", runs: 0 },
      { value: "reviewer", runs: 0 },
      { value: "worker", runs: 0 },
    ]);
  });
});

describe("compare periods", () => {
  const byKey = (read: InsightCompare) => Object.fromEntries(read.measures.map((m) => [m.key, m])) as Record<string, ComparedMeasure>;
  const PERIOD_1 = `p1_from=${dayBack(41)}&p1_to=${dayBack(39)}`;

  test("each measure in both periods, with what it rests on and its change from Period 1, tokens among them", async () => {
    const compared = await read<InsightCompare>(`compare?days=7&${PERIOD_1}`);
    expect(compared.period1).toMatchObject({ from: dayBack(41), to: dayBack(39), hasData: true });
    expect(compared.period2).toMatchObject({ from: dayBack(6), to: dayBack(0), hasData: true });
    expect(compared.overlap).toBeNull();
    expect(compared.thresholds).toEqual({ percent: 5, points: 1 });
    expect(compared.period1.tokensPerDay).toEqual([
      { day: dayBack(41), tokens: 0 },
      { day: dayBack(40), tokens: 1010 },
      { day: dayBack(39), tokens: 0 },
    ]);
    expect(compared.period2.tokensPerDay.find((d) => d.day === dayBack(1))!.tokens).toBe(861);
    const m = byKey(compared);
    expect(compared.measures.map((x) => x.key)).toEqual([
      "totalTokens",
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "cacheHitShare",
      "agentRuns",
      "tokensPerRun",
      "medianRunDurationMs",
      "closedTasks",
      "firstPassRate",
      "checkPassRate",
      "toolCallsPerRun",
    ]);
    expect(m.totalTokens!).toMatchObject({ unit: "tokens", better: "lower", period1: { value: 1010, basis: 1 }, period2: { value: 861, basis: 3 } });
    expect(m.totalTokens!.change).toMatchObject({ kind: "change", scale: "percent", direction: "down", word: "better" });
    expect((m.totalTokens!.change as { amount: number }).amount).toBeCloseTo(((861 - 1010) / 1010) * 100, 6);
    expect(m.inputTokens!.period2.value).toBe(310);
    expect(m.outputTokens!.period2.value).toBe(151);
    expect(m.cacheReadTokens!.period2.value).toBe(300);
    expect(m.agentRuns!).toMatchObject({ better: "none", period1: { value: 1, basis: 1 }, period2: { value: 5, basis: 5 }, change: { kind: "change", amount: 400, direction: "up", word: "up" } });
    expect(m.tokensPerRun!).toMatchObject({ period1: { value: 1010, basis: 1 }, period2: { value: 287, basis: 3 }, change: { word: "better" } });
    expect(m.medianRunDurationMs!).toMatchObject({ unit: "duration", period1: { value: 60_000, basis: 1 }, period2: { value: 300_000, basis: 4 }, change: { amount: 400, word: "worse" } });
    expect(m.toolCallsPerRun!).toMatchObject({ period1: { value: 9, basis: 1 }, period2: { value: 7, basis: 2 }, change: { direction: "down", word: "better" } });
    expect(m.closedTasks!).toMatchObject({ period1: { value: 0, basis: 0 }, period2: { value: 2, basis: 2 }, change: { kind: "no_baseline" } });
    expect(m.firstPassRate!).toMatchObject({ unit: "rate", period1: { value: null, basis: 0 }, change: { kind: "no_baseline" } });
    expect(m.checkPassRate!).toMatchObject({ period1: { value: 1, basis: 1 }, period2: { value: 0.5, basis: 2 }, change: { kind: "change", amount: -50, scale: "points", direction: "down", word: "worse" } });
    expect(m.cacheHitShare!.period1.value).toBe(0);
    expect(m.cacheHitShare!.period2.value).toBeCloseTo(300 / 710, 10);
    expect(m.cacheHitShare!.change).toMatchObject({ kind: "change", scale: "points", word: "better" });
  });

  test("the filters and the repo apply to both periods", async () => {
    const m = byKey(await read<InsightCompare>(`compare?days=7&${PERIOD_1}&role=worker`));
    expect(m.agentRuns!.period1.value).toBe(1);
    expect(m.agentRuns!.period2.value).toBe(3);
    const planners = byKey(await read<InsightCompare>(`compare?days=7&${PERIOD_1}&role=planner`));
    expect(planners.agentRuns!).toMatchObject({ period1: { value: 0 }, period2: { value: 1 }, change: { kind: "no_baseline" } });
    expect((await fetch(new URL(`api/insights/compare?days=7&${PERIOD_1}&repo=nope`, dashboard.url))).status).toBe(404);
  });

  test("Period 1 with no parameters is the 30 days before the last 30; periods that share days name them", async () => {
    const compared = await read<InsightCompare>("compare");
    expect(compared.period1).toMatchObject({ from: dayBack(59), to: dayBack(30) });
    expect(compared.period2).toMatchObject({ from: dayBack(29), to: dayBack(0) });
    expect(compared.overlap).toBeNull();
    expect((await read<InsightCompare>("compare?days=7&p1_days=30")).overlap).toEqual({ from: dayBack(6), to: dayBack(0) });
  });

  test("a period with nothing in it says so, and a measure with no data in Period 2 has no change", async () => {
    const compared = await read<InsightCompare>(`compare?from=${dayBack(20)}&to=${dayBack(10)}&${PERIOD_1}`);
    expect(compared.period2.hasData).toBe(false);
    expect(byKey(compared).checkPassRate!.change).toEqual({ kind: "no_data" });
  });

  test("a Period 1 it cannot name is refused under its own parameter names", async () => {
    const refused = async (query: string) => {
      const res = await fetch(new URL(`api/insights/compare?${query}`, dashboard.url));
      expect(res.status).toBe(400);
      return (await res.json()) as { error: string; message: string };
    };
    expect((await refused("p1_days=14")).message).toContain("p1_days must be one of");
    expect(await refused(`p1_from=${dayBack(1)}&p1_to=${dayBack(2)}`)).toMatchObject({ error: "invalid_input", message: `Period 1: p1_from ${dayBack(1)} is after p1_to ${dayBack(2)}` });
    expect((await refused("days=14")).error).toBe("invalid_input");
  });
});

describe("the parameters and the time zone", () => {
  const routes = ["tokens", "time", "quality", "throughput", "tools", "outcomes", "checks", "filters"];

  test("days other than 7, 30, 90 or all is refused", async () => {
    for (const route of routes) {
      for (const days of ["1", "14", "abc", "30.0", "-7"]) {
        const res = await fetch(new URL(`api/insights/${route}?days=${days}`, dashboard.url));
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toBe("invalid_input");
      }
    }
  });

  test("From after To, a date after today, an unparsable date and a lone date are refused in words", async () => {
    const refused = async (query: string) => {
      const res = await fetch(new URL(`api/insights/tokens?${query}`, dashboard.url));
      expect(res.status).toBe(400);
      return (await res.json()) as { error: string; message: string };
    };
    expect(await refused(`from=${dayBack(1)}&to=${dayBack(2)}`)).toMatchObject({ error: "invalid_input", message: `from ${dayBack(1)} is after to ${dayBack(2)}` });
    expect((await refused(`from=${dayBack(1)}&to=${dayBack(-2)}`)).message).toContain("after today");
    expect((await refused(`from=2026-13-01&to=${dayBack(0)}`)).message).toContain("calendar day");
    expect((await refused(`from=${dayBack(1)}`)).message).toContain("both from and to");
    expect((await refused(`days=7&from=${dayBack(1)}&to=${dayBack(0)}`)).message).toContain("not both");
  });

  test("a tz_offset out of range is refused as the run measures refuse it", async () => {
    for (const route of routes) {
      const res = await fetch(new URL(`api/insights/${route}?tz_offset=901`, dashboard.url));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("invalid_input");
    }
  });

  test("this project is one repo, so any repo named is not found", async () => {
    for (const route of routes) {
      expect((await fetch(new URL(`api/insights/${route}?repo=nope`, dashboard.url))).status).toBe(404);
    }
  });
});

describe("an empty record", () => {
  let empty: string;
  let emptyDashboard: RunningDashboard;

  beforeAll(async () => {
    empty = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-empty-")));
    gitRepo(empty, { "README.md": "empty\n" });
    const opened = openProjectStore(empty, { create: true });
    if (!opened.ok) throw opened.error;
    opened.store.close();
    emptyDashboard = await spawnDashboard(empty);
  }, 60_000);

  afterAll(() => {
    emptyDashboard?.process.kill("SIGTERM");
    rmSync(empty, { recursive: true, force: true });
  });

  const readEmpty = async <T>(route: string): Promise<T> => {
    const res = await fetch(new URL(`api/insights/${route}?days=7`, emptyDashboard.url));
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };

  test("answers every day with zeros, no buckets and no rates", async () => {
    const days = [6, 5, 4, 3, 2, 1, 0].map(dayBack);
    expect(await readEmpty<InsightTokens>("tokens")).toEqual({ days: days.map((day) => ({ day, models: [], mainModels: [] })), notMeasured: 0, mainNotMeasured: 0, mainMeasured: 0, sessionsInScope: true });
    expect(await readEmpty<InsightTime>("time")).toEqual({ roles: [], notMeasured: 0 });
    expect(await readEmpty<InsightQuality>("quality")).toEqual({
      firstPassRate: null,
      reviewed: 0,
      passedFirst: 0,
      checkPassRate: null,
      checkRuns: 0,
      checksPassed: 0,
      verdicts: { pass: 0, fail: 0 },
      attempts: [],
      notMeasured: 0,
    });
    expect(await readEmpty<InsightThroughput>("throughput")).toEqual({ days: days.map((day) => ({ day, closed: 0 })), notMeasured: 0 });
    expect(await readEmpty<InsightTools>("tools")).toEqual({ tools: [], other: { tools: 0, calls: 0 }, notMeasured: 0 });
    const outcomes = await readEmpty<InsightOutcomes>("outcomes");
    expect(outcomes.days.map((d) => [d.day, d.finished, d.stopped, Object.values(d.stopCauses).every((n) => n === 0)])).toEqual(days.map((day) => [day, 0, 0, true]));
    expect([outcomes.notMeasured, outcomes.stopCauseNotMeasured]).toEqual([0, 0]);
    expect(await readEmpty<InsightChecks>("checks")).toEqual({ commands: [], notMeasured: 0 });
  });
});

describe("main session attribution", () => {
  test("legacy balances and observed increments reconcile with runs without changing run measures", async () => {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-insights-sessions-")));
    let server: RunningDashboard | undefined;
    try {
      gitRepo(folder, { "README.md": "sessions\n" });
      const opened = openProjectStore(folder, { create: true });
      if (!opened.ok) throw opened.error;
      const store = opened.store;
      let session: string;
      try {
        const open = () => store.openSession({ host: "test", hostSessionId: "planner", role: "planner" });
        session = store.backdated(at(40, "10:00"), open);
        const legacy = new Database(projectDbPath(folder));
        try {
          legacy.query("UPDATE sessions SET cost = ?, started_at = ? WHERE id = ?").run(JSON.stringify([opus(10, 2, 3, 4)]), at(40, "10:00"), session);
        } finally {
          legacy.close();
        }
        store.backdated(at(2, "10:00"), open);
        store.backdated(at(2, "10:01"), () => store.endSession("test", "planner", [opus(20, 4, 6, 8)]));
        store.backdated(at(1, "10:00"), open);
        store.backdated(at(1, "10:01"), () => store.endSession("test", "planner", [opus(30, 6, 9, 12)]));
        store.backdated(at(1, "11:00"), () => store.openSession({ host: "test", hostSessionId: "unknown", role: "worker" }));
        const run = store.appendRun(WORKER, { role: "worker", startedAt: at(1, "12:00"), model: "opus" });
        store.endRun(WORKER, run, { endedAt: at(1, "12:01"), outcome: "finished", cost: [opus(5, 0, 0, 0)] });
      } finally {
        store.close();
      }
      server = await spawnDashboard(folder);
      const get = async <T>(route: string): Promise<T> => {
        const response = await fetch(new URL(`api/insights/${route}`, server!.url));
        expect(response.status).toBe(200);
        return await response.json() as T;
      };
      const all = await get<InsightTokens>("tokens?days=all&role=planner&model=opus");
      expect(all.days[0]!.day).toBe(dayBack(40));
      const main = (n: number) => ({ role: "planner", ...opusTokens(10 * n, 2 * n, 3 * n, 4 * n) });
      for (const day of [40, 2, 1]) expect(all.days.find((d) => d.day === dayBack(day))!.mainModels).toEqual([main(1)]);
      expect(all.mainMeasured).toBe(1);
      expect((await get<InsightTokens>("tokens?role=planner&model=other")).days.every((d) => d.mainModels.length === 0)).toBe(true);
      const mixed = await get<InsightTokens>("tokens?days=all");
      expect(mixed.mainNotMeasured).toBe(1);
      const compare = await get<InsightCompare>("compare?days=all");
      const total = compare.period2.tokensPerDay.reduce((n, d) => n + d.tokens, 0);
      expect(total).toBe(62);
      const measures = Object.fromEntries(compare.measures.map((m) => [m.key, m]));
      expect(measures.totalTokens!.period2.value).toBe(total);
      expect(measures.tokensPerRun!.period2).toEqual({ value: 5, basis: 1 });
      expect(measures.agentRuns!.period2.value).toBe(1);
      expect((await get<InsightTokens>("tokens?effort=high")).sessionsInScope).toBe(false);
      const facets = await get<{ role: Array<{ value: string; mainSession?: boolean }>; model: Array<{ value: string; mainSession?: boolean }> }>("filters?days=all");
      expect(facets.role).toContainEqual(expect.objectContaining({ value: "planner", mainSession: true }));
      expect(facets.model).toContainEqual(expect.objectContaining({ value: "opus", mainSession: true }));
    } finally {
      server?.process.kill("SIGTERM");
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
