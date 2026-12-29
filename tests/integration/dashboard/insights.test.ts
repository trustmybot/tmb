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
import type { ComparedMeasure, Intent, InsightChecks, InsightCompare, InsightOutcomes, InsightPrompts, InsightQuality, InsightThroughput, InsightTime, InsightTokens, InsightTools } from "../../../src/dashboard/web/api/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { unpriced } from "../../unit/dashboard/usage-amounts.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { readApi, renderSteps } from "./api-fixtures.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const PR = "https://github.com/o/r/pull/1";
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
const made = {} as { feature: string; pullRequest: string; firstPassTask: string; failedTask: string; oldClose: string };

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
    store.updateFeature(PLANNER, made.feature, { state: "pr_open", prUrl: PR, prHeadCommit: COMMIT });
    made.pullRequest = store.mirror.pullRequestAt(PR)!.id;
    const oldClose = store.appendTask(PLANNER, { issueId, title: "Closed under the old name", state: "done", kind: "code" });

    const finished = store.appendRun(WORKER, { role: "worker", startedAt: RUN.finished, effort: "high" });
    store.endRun(WORKER, finished, {
      endedAt: at(1, "10:05"),
      outcome: "finished",
      model: "opus",
      cost: [opus(100, 50, 300, 100)],
      usage: { usageSource: "transcript", toolCalls: 4, tools: { Read: tool(3), Bash: tool(1) } },
    });
    const lateStopped = store.appendRun(WORKER, { role: "worker", startedAt: RUN.lateStopped });
    store.endRun(WORKER, lateStopped, {
      endedAt: at(1, "23:45"),
      outcome: "stopped",
      stopCause: "max_turns",
      model: "sonnet",
      cost: [opus(200, 100, 0, 0), { model: "haiku", inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      usage: { usageSource: "transcript", toolCalls: 10, tools: { Bash: tool(6), Edit: tool(4) } },
    });
    store.appendRun(WORKER, { role: "worker", startedAt: RUN.running });
    const reviewer = store.appendRun(REVIEWER, { role: "reviewer", startedAt: RUN.reviewer, effort: "high" });
    store.endRun(REVIEWER, reviewer, { endedAt: at(0, "00:11"), outcome: "finished", model: "opus", cost: null, usage: { usageSource: "transcript", toolCalls: 2 } });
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
    db.run("UPDATE runs SET provider = 'firstParty' WHERE model IS NOT NULL");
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
  return readApi<T>(new URL(`api/insights/${route}`, dashboard.url));
}

/** A record with no main session: each count of sessions is 0. */
const NO_SESSIONS = { sessions: 0, sessionsNotMeasured: 0 };
/** The record's token series in alphabetical order: its runs on haiku, then its runs on opus. */
const opusTokens = (input: number, output: number, cacheRead: number, cacheWrite: number, runs = 1) => ({ model: "opus", input, output, cacheRead, cacheWrite, runs, slot: 1, amount: unpriced(runs) });
const HAIKU = { model: "haiku", input: 10, output: 1, cacheRead: 0, cacheWrite: 0, runs: 1, slot: 0, amount: unpriced(1) };
const oneDay = (daysAgo: number) => ({ from: dayBack(daysAgo), to: dayBack(daysAgo), partial: false });

describe("tokens over time, by model", () => {
  test("30 days by the day, oldest first, a day with no runs present with no models, a run with no cost not measured", async () => {
    const tokens = await read<InsightTokens>("tokens?by=day");
    expect(tokens).toEqual(await read<InsightTokens>("tokens?days=30&tz_offset=0&by=day"));
    expect(tokens).toMatchObject({ granularity: "day", minSample: 10 });
    expect(tokens.buckets).toHaveLength(30);
    expect(tokens.buckets.at(-1)!.from).toBe(dayBack(0));
    expect(tokens.buckets[0]!.from).toBe(dayBack(29));
    const on = (daysAgo: number) => tokens.buckets.find((d) => d.from === dayBack(daysAgo))!.models;
    expect(on(1)).toEqual([HAIKU, opusTokens(300, 150, 300, 100, 2)]);
    expect(on(2)).toEqual([opusTokens(0, 0, 0, 0)]);
    expect(on(0)).toEqual([]);
    expect(on(5)).toEqual([]);
    // The running worker and the reviewer have no cost.
    expect(tokens).toMatchObject({ runs: 3, notMeasured: 2 });
    expect(tokens.buckets.at(-1)).toMatchObject({ runs: 0, notMeasured: 2, models: [], toolUses: { calls: 2, runs: 1, notMeasured: 1 } });
    expect(tokens.buckets.at(-2)!.toolUses).toEqual({ calls: 14, runs: 2, notMeasured: 0 });
  });

  test("90 days reach the run of 40 days ago; an hour east, the 23:30 run moves to its next day", async () => {
    const wide = await read<InsightTokens>("tokens?days=90&by=day");
    expect(wide.buckets).toHaveLength(90);
    expect(wide.buckets.find((d) => d.from === dayBack(40))!.models).toEqual([opusTokens(1000, 10, 0, 0)]);
    const east = await read<InsightTokens>("tokens?tz_offset=60&by=day");
    const models = (instant: string) => east.buckets.find((d) => d.from === dayOf(instant, 60))!.models;
    expect(models(RUN.finished)).toEqual([opusTokens(100, 50, 300, 100)]);
    expect(models(RUN.lateStopped)).toEqual([HAIKU, opusTokens(200, 100, 0, 0)]);
  });
});

describe("a series' slot", () => {
  test("is the same whatever the period, the filters and the other series they leave", async () => {
    const slotsIn = async (query: string) => new Set((await read<InsightTokens>(`tokens?${query}`)).buckets.flatMap((b) => b.models.filter((m) => m.model === "opus").map((m) => m.slot)));
    for (const query of ["days=30", "days=90", "days=all", "days=30&model_id=opus", "days=30&effort=high", `from=${dayBack(40)}&to=${dayBack(40)}`]) expect(await slotsIn(query)).toEqual(new Set([1]));
  });
});

describe("week, day or hour", () => {
  const WEEK_DAYS = 7;
  const timed = ["tokens", "throughput", "outcomes"] as const;
  type Buckets = { granularity: string; buckets: Array<{ from: string; to: string; partial: boolean }> };

  test("a period of more than 14 days answers by the week, 14 days or fewer by the day, and by names either", async () => {
    const byOf = async (query: string) => Promise.all(timed.map(async (name) => (await read<Buckets>(`${name}?${query}`)).granularity));
    expect(await byOf("days=30")).toEqual(["week", "week", "week"]);
    expect(await byOf("days=7")).toEqual(["day", "day", "day"]);
    expect(await byOf(`from=${dayBack(13)}&to=${dayBack(0)}`)).toEqual(["day", "day", "day"]);
    expect(await byOf(`from=${dayBack(14)}&to=${dayBack(0)}`)).toEqual(["week", "week", "week"]);
    const ofFilters = async (query: string) => (await read<Buckets>(`filters?${query}`)).granularity;
    expect([await ofFilters("days=30"), await ofFilters("days=7")]).toEqual(["week", "day"]);
    expect(await byOf("days=30&by=day")).toEqual(["day", "day", "day"]);
    expect(await byOf("days=7&by=week")).toEqual(["week", "week", "week"]);
  });

  test("weeks start on Monday, cover every day of the period once, and only those its edges cut short are partial", async () => {
    const { buckets } = await read<Buckets>("tokens?days=30");
    expect([buckets[0]!.from, buckets.at(-1)!.to]).toEqual([dayBack(29), dayBack(0)]);
    for (const [i, b] of buckets.entries()) {
      const length = (Date.parse(b.to) - Date.parse(b.from)) / DAY_MS + 1;
      expect(b.partial).toBe(length < WEEK_DAYS);
      if (i > 0) {
        expect(new Date(b.from).getUTCDay()).toBe(1);
        expect(Date.parse(b.from) - Date.parse(buckets[i - 1]!.to)).toBe(DAY_MS);
      }
    }
  });

  test("a week sums its days: the same totals by the week as by the day", async () => {
    const total = (tokens: InsightTokens) => tokens.buckets.flatMap((b) => b.models).reduce((n, m) => n + m.output, 0);
    expect(total(await read<InsightTokens>("tokens?by=week"))).toBe(total(await read<InsightTokens>("tokens?by=day")));
  });

  test("anything but week, day or hour is refused, and hours for more than three days, of any period compared", async () => {
    const refusal = async (route: string) => {
      const res = await fetch(new URL(`api/insights/${route}`, dashboard.url));
      return [res.status, ((await res.json()) as { message: string }).message];
    };
    expect(await refusal("tokens?by=month")).toEqual([400, 'by must be one of week, day, hour, got "month"']);
    const tooLong = [400, "by=hour takes a period of 3 days at most"];
    expect(await refusal("tokens?by=hour")).toEqual(tooLong);
    expect(await refusal(`summary?by=hour&from=${dayBack(1)}&to=${dayBack(0)}&p1_from=${dayBack(9)}&p1_to=${dayBack(2)}`)).toEqual(tooLong);
  });

  test("a two-day period by the hour counts each run in the reader's own hour, and as much as by the day", async () => {
    type Outcomes = { granularity: string; buckets: Array<{ from: string; finished: number; stopped: number }> };
    const startsOn = (tzOffset: number, by: string) => read<Outcomes>(`outcomes?from=${dayBack(2)}&to=${dayBack(1)}&by=${by}&tz_offset=${tzOffset}`);
    const at0530 = await read<Outcomes>(`outcomes?from=${dayBack(1)}&to=${dayBack(0)}&by=hour&tz_offset=330`);
    const inHour = (hour: string) => at0530.buckets.find((b) => b.from === hour);
    expect(inHour(`${dayBack(1)}T15`)).toMatchObject({ finished: 1, stopped: 0 });
    expect(inHour(`${dayBack(0)}T05`)).toMatchObject({ finished: 1, stopped: 1 });
    expect(inHour(`${dayBack(1)}T10`)).toMatchObject({ finished: 0, stopped: 0 });
    for (const tzOffset of [0, 330, -480]) {
      const byHour = await startsOn(tzOffset, "hour");
      const byDay = await startsOn(tzOffset, "day");
      expect(byHour.granularity).toBe("hour");
      expect(byHour.buckets).toHaveLength(48);
      for (const day of byDay.buckets) {
        const hours = byHour.buckets.filter((b) => b.from.startsWith(day.from));
        expect(hours).toHaveLength(24);
        expect([hours.reduce((n, b) => n + b.finished, 0), hours.reduce((n, b) => n + b.stopped, 0)]).toEqual([day.finished, day.stopped]);
      }
    }
  });

  test("every read over time answers by the hour, and compared periods by their hours", async () => {
    const twoDays = `from=${dayBack(1)}&to=${dayBack(0)}&by=hour`;
    for (const name of timed) expect((await read<Buckets>(`${name}?${twoDays}`)).buckets).toHaveLength(48);
    for (const name of ["flow", "summary", `compare`]) expect((await read<Buckets>(`${name}?${twoDays}&p1_from=${dayBack(3)}&p1_to=${dayBack(2)}`)).granularity).toBe("hour");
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
    expect(worker.durationMs).toMatchObject({ count: 2, p50: 300_000, p90: null, outliers: [], outlierCount: 0, notMeasured: 1 });
    expect(worker.durationMs.buckets.reduce((n, b) => n + b.count, 0)).toBe(2);
    expect(worker.toolCalls).toMatchObject({ count: 2, p50: 4, p95: null, max: 10, notMeasured: 1 });
    expect(worker.outputTokens).toMatchObject({ count: 2, p50: 50, p95: null, max: 101, notMeasured: 1 });
    // 300 / (100 + 300 + 100) and 0 / (210 + 0 + 0).
    expect(worker.cacheHitShare).toMatchObject({ count: 2, p50: 0, p95: null, max: 0.6, notMeasured: 1 });
    const reviewer = time.roles.find((r) => r.role === "reviewer")!;
    expect(reviewer.durationMs).toMatchObject({ count: 1, p50: 60_000, p90: null, buckets: [{ from: 60_000, to: 60_000, count: 1 }], notMeasured: 0 });
    expect(reviewer.toolCalls).toMatchObject({ count: 1, p50: 2, notMeasured: 0 });
    expect(reviewer.outputTokens).toEqual({ count: 0, p50: null, p95: null, max: null, buckets: [], notMeasured: 1, ...NO_SESSIONS });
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
      { kind: "pull_request", id: made.pullRequest, name: PR, url: PR, attempts: 3, passed: true },
      { kind: "task", id: made.firstPassTask, name: "Passes first", url: null, attempts: 1, passed: true },
      { kind: "task", id: made.failedTask, name: "Fails once", url: null, attempts: 1, passed: false },
    ]);
  });
});

describe("throughput", () => {
  test("closed tasks over time, the old name closed counted, days with none 0", async () => {
    const throughput = await read<InsightThroughput>("throughput?days=7");
    expect(throughput.buckets.map((d) => d.from)).toEqual([6, 5, 4, 3, 2, 1, 0].map(dayBack));
    const closed = Object.fromEntries(throughput.buckets.map((d) => [d.from, d.closed]));
    expect(closed).toEqual({ [dayBack(6)]: 0, [dayBack(5)]: 0, [dayBack(4)]: 0, [dayBack(3)]: 1, [dayBack(2)]: 0, [dayBack(1)]: 0, [dayBack(0)]: 1 });
    expect(throughput.notMeasured).toBe(0);
  });
});

describe("tools", () => {
  test("calls per tool, most first; runs with no tools not measured", async () => {
    expect(await read<InsightTools>("tools")).toEqual({
      minSample: 10,
      runs: 2,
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
    expect(outcomes.causes).toEqual([["failed", 2], ["max_turns", 5], ["canceled", 0], ["escalated", 1], ["stuck", 7], ["not_started", 6], ["max_budget", 4], ["input_required", 3]].map(([cause, slot]) => ({ cause, slot })) as InsightOutcomes["causes"]);
    expect(outcomes.buckets).toHaveLength(7);
    const none = { failed: 0, max_turns: 0, canceled: 0, escalated: 0, stuck: 0, not_started: 0, max_budget: 0, input_required: 0 };
    const on = (daysAgo: number) => outcomes.buckets.find((d) => d.from === dayBack(daysAgo));
    expect(on(1)).toEqual({ ...oneDay(1), finished: 1, stopped: 1, stopCauses: { ...none, max_turns: 1 } });
    expect(on(2)).toEqual({ ...oneDay(2), finished: 0, stopped: 1, stopCauses: none });
    expect(on(0)).toEqual({ ...oneDay(0), finished: 1, stopped: 0, stopCauses: none });
    expect(on(4)).toEqual({ ...oneDay(4), finished: 0, stopped: 0, stopCauses: none });
    expect(outcomes.notMeasured).toBe(1);
    expect(outcomes.stopCauseNotMeasured).toBe(1);
  });
});

describe("checks", () => {
  test("per command the median and p90, slowest median first; a command with no times not measured", async () => {
    expect(await read<InsightChecks>("checks")).toEqual({
      minSample: 10,
      commands: [
        { command: "bun test", runs: 2, p50Ms: 20_000, p90Ms: null },
        { command: "bun run lint", runs: 1, p50Ms: 10_000, p90Ms: null },
      ],
      notMeasured: 1,
    });
    const wide = await read<InsightChecks>("checks?days=90");
    expect(wide.commands[0]).toEqual({ command: "bun test", runs: 3, p50Ms: 30_000, p90Ms: null });
  });
});

describe("the runs and tasks behind a mark", () => {
  const DRILL = /\. Opens (?:these|this) (\d+) (runs?|tasks?) in (Runs & Gates|Tasks)$/;
  const ROWS = "main li[data-hover-highlight-row]";
  const drawn = (steps: Parameters<typeof renderSteps>[1]) => renderSteps(dashboard.url, steps, [], { TZ: "UTC" });
  const marksOn = (hash: string, card: string) =>
    drawn([{ hash, texts: [card] }])[0]!.links.flatMap(({ name, href }) => {
      const count = DRILL.exec(name)?.[1];
      return count === undefined ? [] : [{ href, count: Number(count) }];
    });
  const listed = (hrefs: string[]) => drawn(hrefs.map((hash) => ({ hash, texts: ["Remote checks"], selectors: [ROWS] }))).map((step) => step.found[ROWS]!.length);

  test("every column and segment of the outcomes and the stop causes opens as many runs as it counted, by week and by hour", () => {
    const byWeek = marksOn("#/insights/quality", "Stop causes");
    const byHour = marksOn(`#/insights/quality?from=${dayBack(1)}&to=${dayBack(0)}&by=hour`, "Stop causes");
    expect(byWeek.map(({ href }) => new URLSearchParams(href.split("?")[1]).getAll("stop_cause")).flat().sort()).toEqual(["max_turns"]);
    expect(byHour.map(({ href }) => href).join(" ")).toContain(`started=${dayBack(1)}T23`);
    for (const marks of [byWeek, byHour]) {
      expect(marks.length).toBeGreaterThanOrEqual(3);
      expect(listed(marks.map(({ href }) => href))).toEqual(marks.map(({ count }) => count));
    }
  });

  test("a row of the outcomes' table opens every run that ended in its bucket", () => {
    const [table] = drawn([{ hash: "#/insights/quality?days=7", texts: ["Finished"], press: ['[aria-label="Runs by outcome options"]', '[data-insights-card="run-outcomes"] [role="menuitem"]'] }]);
    const rows = table!.links.filter(({ name }) => /^\d{4}-\d{2}-\d{2}\. Opens/.test(name));
    expect(rows.map(({ name }) => name)).toEqual([`${dayBack(2)}. Opens this 1 run in Runs & Gates`, `${dayBack(1)}. Opens these 2 runs in Runs & Gates`, `${dayBack(0)}. Opens this 1 run in Runs & Gates`]);
    expect(listed(rows.map(({ href }) => href))).toEqual([1, 2, 1]);
  });

  test("a filtered card hands its filters on, and the period stays with a mark that covers all of it", () => {
    const marks = marksOn("#/insights/quality?days=7&role=worker", "Stop causes");
    const cause = marks.find(({ href }) => href.includes("stop_cause=max_turns"))!;
    expect(cause.href).toBe(`#/runs?kind=run&role=worker&outcome=stopped&stop_cause=max_turns&started=${dayBack(6)}..${dayBack(0)}`);
    expect(listed([cause.href])).toEqual([1]);
  });

  test("a column of closed tasks opens the tasks closed that day on Tasks, with a button that says the day", () => {
    const marks = marksOn("#/insights/flow?days=7", "Closed tasks");
    expect(marks.map(({ href, count }) => [href, count])).toEqual([[`#/tasks?closed=${dayBack(3)}`, 1], [`#/tasks?closed=${dayBack(0)}`, 1]]);
    const [old] = drawn([{ hash: marks[0]!.href, texts: ["Closed under the old name"], selectors: [ROWS] }]);
    expect(old!.found[ROWS]).toHaveLength(1);
    expect(old!.labels.join("\n")).toContain("Filter by closed: ");
  });
});

describe("the period", () => {
  test("from and to name any period, both days inclusive, every read over its days", async () => {
    const period = `from=${dayBack(2)}&to=${dayBack(1)}`;
    const tokens = await read<InsightTokens>(`tokens?${period}`);
    expect(tokens.buckets.map((d) => d.from)).toEqual([dayBack(2), dayBack(1)]);
    expect(tokens.buckets[1]!.models).toEqual([HAIKU, opusTokens(300, 150, 300, 100, 2)]);
    expect(tokens.notMeasured).toBe(0);
    expect((await read<InsightThroughput>(`throughput?${period}`)).buckets).toEqual([
      { ...oneDay(2), closed: 0 },
      { ...oneDay(1), closed: 0 },
    ]);
    expect((await read<InsightOutcomes>(`outcomes?${period}`)).buckets.map((d) => [d.finished, d.stopped])).toEqual([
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
    const tokens = await read<InsightTokens>("tokens?days=all&by=day");
    expect(tokens.buckets[0]!.from).toBe(dayBack(40));
    expect(tokens.buckets.at(-1)!.from).toBe(dayBack(0));
    expect(tokens.buckets[0]!.models).toEqual([opusTokens(1000, 10, 0, 0)]);
    expect((await read<InsightChecks>("checks?days=all")).commands[0]).toEqual({ command: "bun test", runs: 3, p50Ms: 30_000, p90Ms: null });
  });
});

describe("the filters", () => {
  test("role, model and effort narrow every read over runs, ~none naming the runs with none", async () => {
    const tokens = await read<InsightTokens>("tokens?role=reviewer");
    expect(tokens.buckets.every((d) => d.models.length === 0)).toBe(true);
    expect(tokens.notMeasured).toBe(1);
    expect((await read<InsightTime>("time?model_id=opus")).roles.map((r) => [r.role, r.runs])).toEqual([
      ["reviewer", 1],
      ["worker", 1],
    ]);
    expect((await read<InsightTime>("time?effort=~none")).roles.map((r) => [r.role, r.runs])).toEqual([
      ["planner", 1],
      ["worker", 2],
    ]);
    expect((await read<InsightTime>("time?role=planner&role=reviewer")).roles.map((r) => r.role)).toEqual(["planner", "reviewer"]);
    expect(await read<InsightTools>("tools?role=worker&model_id=sonnet")).toEqual({
      minSample: 10,
      runs: 1,
      tools: [
        { tool: "Bash", calls: 6 },
        { tool: "Edit", calls: 4 },
      ],
      other: { tools: 0, calls: 0 },
      notMeasured: 0,
    });
    const outcomes = await read<InsightOutcomes>("outcomes?days=7&role=planner");
    expect(outcomes.buckets.reduce((n, d) => n + d.finished + d.stopped, 0)).toBe(1);
    expect(outcomes.notMeasured).toBe(0);
  });

  test("quality's reviews follow their reviewer run; its check runs, throughput and checks ignore the filters", async () => {
    const quality = await read<InsightQuality>("quality?model_id=opus");
    expect(quality.verdicts).toEqual({ pass: 1, fail: 3 });
    expect(quality.attempts.map((t) => t.kind)).toEqual(["pull_request"]);
    expect(quality.checkRuns).toBe(2);
    expect((await read<InsightQuality>("quality?role=worker")).reviewed).toBe(0);
    expect(await read<InsightThroughput>("throughput?role=planner&model_id=x")).toEqual(await read<InsightThroughput>("throughput"));
    expect(await read<InsightChecks>("checks?effort=high")).toEqual(await read<InsightChecks>("checks"));
  });

  test("the filters' options: the values the period's runs hold, most first and none last on a tie, counted under the other filters, a chosen value kept", async () => {
    type Options = Record<"role" | "vendor" | "family" | "model" | "model_id" | "effort" | "billing", Array<{ value: string | null; runs: number; sessions: number }>>;
    expect(await read<Options & { intent: Options["role"]; intents: Intent[]; granularity: string }>("filters")).toEqual({
      granularity: "week",
      billing: [{ value: "Not recorded", runs: 5, sessions: 0 }],
      role: [
        { value: "worker", runs: 3, sessions: 0 },
        { value: "planner", runs: 1, sessions: 0 },
        { value: "reviewer", runs: 1, sessions: 0 },
      ],
      vendor: [
        { value: "Anthropic", runs: 3, sessions: 0 },
        { value: null, runs: 2, sessions: 0 },
      ],
      family: [
        { value: "Claude", runs: 3, sessions: 0 },
        { value: null, runs: 2, sessions: 0 },
      ],
      model: [
        { value: "Opus", runs: 2, sessions: 0 },
        { value: null, runs: 2, sessions: 0 },
        { value: "Sonnet", runs: 1, sessions: 0 },
      ],
      model_id: [
        { value: "opus", runs: 2, sessions: 0 },
        { value: null, runs: 2, sessions: 0 },
        { value: "sonnet", runs: 1, sessions: 0 },
      ],
      effort: [
        { value: null, runs: 3, sessions: 0 },
        { value: "high", runs: 2, sessions: 0 },
      ],
      intent: [{ value: null, runs: 5, sessions: 0 }],
      intents: [],
    });
    const narrowed = await read<Options>("filters?role=worker&model_id=gpt");
    expect(narrowed.model_id).toEqual([
      { value: "opus", runs: 1, sessions: 0 },
      { value: "sonnet", runs: 1, sessions: 0 },
      { value: null, runs: 1, sessions: 0 },
      { value: "gpt", runs: 0, sessions: 0 },
    ]);
    expect(narrowed.role).toEqual([
      { value: "planner", runs: 0, sessions: 0 },
      { value: "reviewer", runs: 0, sessions: 0 },
      { value: "worker", runs: 0, sessions: 0 },
    ]);
  });

  /** A read without how long each thing has waited by now, which differs between two reads. */
  const untimed = (answer: object) => JSON.parse(JSON.stringify(answer), (key, value) => (key === "waitedMs" ? undefined : value));

  test("a vendor narrows every read over runs to those it served, a family to its models, with AND across settings and OR within one", async () => {
    const runsOf = async (query: string) => (await read<InsightTime>(`time?${query}`)).roles.map((r) => [r.role, r.runs]);
    expect(await runsOf("vendor=Anthropic")).toEqual([["reviewer", 1], ["worker", 2]]);
    expect(await runsOf("vendor=~none")).toEqual([["planner", 1], ["worker", 1]]);
    expect(await runsOf("family=Claude&model=Sonnet")).toEqual([["worker", 1]]);
    expect(await runsOf("model=Sonnet&model=Opus&role=worker")).toEqual([["worker", 2]]);
    expect(await runsOf("vendor=OpenAI&model_id=opus")).toEqual([]);
    for (const [vendor, model] of [["model=Opus", "model_id=opus"], ["family=Claude", "model_id=opus&model_id=sonnet"], ["vendor=Anthropic", "model_id=opus&model_id=sonnet"]]) {
      for (const route of ["tokens", "time", "quality", "tools", "outcomes", "models", "hosts", "prompts", "work-mix", "summary", "flow"]) expect(untimed(await read<object>(`${route}?${vendor}`))).toEqual(untimed(await read<object>(`${route}?${model}`)));
    }
  });

  test("a choice narrows what the settings after it offer, never those before it, and leaves out a chosen value it excludes", async () => {
    type Options = Record<"role" | "vendor" | "family" | "model" | "model_id" | "effort", Array<{ value: string | null }>>;
    const offered = async (query: string) => {
      const options = await read<Options>(`filters?${query}`);
      return Object.fromEntries((["vendor", "family", "model", "model_id", "effort"] as const).map((d) => [d, options[d].map((o) => o.value).sort()]));
    };
    expect(await offered("vendor=~none")).toEqual({ vendor: ["Anthropic", null], family: [null], model: [null], model_id: [null], effort: [null] });
    expect(await offered("model=Sonnet")).toMatchObject({ vendor: ["Anthropic", null], family: ["Claude", null], model: ["Opus", "Sonnet", null], model_id: ["sonnet"], effort: [null] });
    expect(await offered("vendor=~none&family=Claude&model_id=opus&model_id=mystery&effort=high")).toMatchObject({ family: [null], model: [null], model_id: ["mystery", null], effort: ["high"] });
    expect(await offered("vendor=~none&effort=high")).toMatchObject({ effort: [null] });
    expect(await offered("vendor=OpenAI&family=GPT&family=unknown&model_id=gpt-6&effort=max")).toMatchObject({ vendor: ["Anthropic", "OpenAI", null], family: ["GPT", "unknown"], model: [], model_id: ["gpt-6"], effort: ["max"] });
  });
});

describe("compare periods", () => {
  const byKey = (read: InsightCompare) => Object.fromEntries(read.measures.map((m) => [m.key, m])) as Record<string, ComparedMeasure>;
  const PERIOD_1 = `p1_from=${dayBack(41)}&p1_to=${dayBack(39)}`;

  test("each measure in both periods, with what it rests on and its change from Period 1, tokens among them", async () => {
    const compared = await read<InsightCompare>(`compare?days=7&${PERIOD_1}`);
    expect(compared.periods[0]!).toMatchObject({ from: dayBack(41), to: dayBack(39), hasData: true });
    expect(compared.periods[1]!).toMatchObject({ from: dayBack(6), to: dayBack(0), hasData: true });
    expect(compared.overlaps).toEqual([]);
    expect(compared.thresholds).toEqual({ percent: 5, points: 1 });
    expect(compared).toMatchObject({ granularity: "day", minSample: 10 });
    expect(compared.periods[0]!.buckets).toEqual([
      { ...oneDay(41), outputTokens: 0, runs: 0, notMeasured: 0, ...NO_SESSIONS, amount: unpriced() },
      { ...oneDay(40), outputTokens: 10, runs: 1, notMeasured: 0, ...NO_SESSIONS, amount: unpriced(1) },
      { ...oneDay(39), outputTokens: 0, runs: 0, notMeasured: 0, ...NO_SESSIONS, amount: unpriced() },
    ]);
    expect(compared.periods[1]!.buckets.find((d) => d.from === dayBack(1))).toMatchObject({ outputTokens: 151, runs: 2 });
    // The running worker and the reviewer: today's only runs, neither measured, so today has no value.
    expect(compared.periods[1]!.buckets.at(-1)).toMatchObject({ outputTokens: null, runs: 0, notMeasured: 2 });
    expect(compared.periods[1]!).toMatchObject({ runs: 3, notMeasured: 2 });
    const m = byKey(compared);
    expect(compared.measures.map((x) => x.key)).toEqual([
      "outputTokens",
      "inputTokens",
      "cacheReadTokens",
      "cacheWriteTokens",
      "totalTokens",
      "tokensPerRun", "totalAmount", "amountPerRun",
      "cacheHitShare",
      "agentRuns",
      "medianRunDurationMs",
      "closedTasks",
      "firstPassRate",
      "checkPassRate",
      "toolCallsPerRun",
    ]);
    expect(m.totalTokens!).toMatchObject({ unit: "tokens", better: "none", periods: [{ value: 1010, basis: 1 }, { value: 861, basis: 3, change: { kind: "too_few", before: 1, after: 3 } }] });
    expect(m.cacheWriteTokens!.periods[1]!.value).toBe(100);
    expect(m.inputTokens!.periods[1]!.value).toBe(310);
    expect(m.outputTokens!.periods[1]!.value).toBe(151);
    expect(m.cacheReadTokens!.periods[1]!.value).toBe(300);
    expect(m.agentRuns!).toMatchObject({ better: "none", periods: [{ value: 1, basis: 1 }, { value: 5, basis: 5, change: { kind: "too_few", before: 1, after: 5 } }] });
    expect(m.tokensPerRun!).toMatchObject({ periods: [{ value: 1010, basis: 1 }, { value: 287, basis: 3 }] });
    expect(m.medianRunDurationMs!).toMatchObject({ unit: "duration", periods: [{ value: 60_000, basis: 1, p90: null }, { value: 300_000, basis: 4, p90: null }] });
    expect(m.toolCallsPerRun!).toMatchObject({ periods: [{ value: 9, basis: 1 }, { value: 7, basis: 2 }] });
    expect(m.closedTasks!).toMatchObject({ periods: [{ value: 0, basis: 0 }, { value: 2, basis: 2, change: { kind: "too_few", before: 0, after: 2 } }] });
    expect(m.firstPassRate!).toMatchObject({ unit: "rate", periods: [{ value: null, basis: 0 }, { change: { kind: "too_few" } }] });
    expect(m.checkPassRate!).toMatchObject({ periods: [{ value: 1, basis: 1 }, { value: 0.5, basis: 2 }] });
    expect(m.cacheHitShare!.periods[0]!.value).toBe(0);
    expect(m.cacheHitShare!.periods[1]!.value).toBeCloseTo(300 / 710, 10);
    expect(compared.measures.every((x) => x.periods[1]!.change?.kind === "too_few")).toBe(true);
  });

  test("the filters and the repo apply to both periods", async () => {
    const m = byKey(await read<InsightCompare>(`compare?days=7&${PERIOD_1}&role=worker`));
    expect(m.agentRuns!.periods[0]!.value).toBe(1);
    expect(m.agentRuns!.periods[1]!.value).toBe(3);
    const planners = byKey(await read<InsightCompare>(`compare?days=7&${PERIOD_1}&role=planner`));
    expect(planners.agentRuns!).toMatchObject({ periods: [{ value: 0 }, { value: 1, change: { kind: "too_few", before: 0, after: 1 } }] });
    expect((await fetch(new URL(`api/insights/compare?days=7&${PERIOD_1}&repo=nope`, dashboard.url))).status).toBe(404);
  });

  test("Period 1 with no parameters is the 30 days before the last 30; periods that share days name them", async () => {
    const compared = await read<InsightCompare>("compare");
    expect(compared.periods[0]!).toMatchObject({ from: dayBack(59), to: dayBack(30) });
    expect(compared.periods[1]!).toMatchObject({ from: dayBack(29), to: dayBack(0) });
    expect(compared.overlaps).toEqual([]);
    expect((await read<InsightCompare>("compare?days=7&p1_days=30")).overlaps).toEqual([{ periods: [1, 2], from: dayBack(6), to: dayBack(0) }]);
  });

  test("a period with nothing in it says so, and its measures are too few to compare, its token figures no data rather than zero", async () => {
    const compared = await read<InsightCompare>(`compare?from=${dayBack(20)}&to=${dayBack(10)}&${PERIOD_1}`);
    expect(compared.periods[1]!.hasData).toBe(false);
    expect(byKey(compared).checkPassRate!.periods[1]!.change).toEqual({ kind: "too_few", before: 1, after: 0 });
    expect(byKey(compared).outputTokens!.periods[1]!).toMatchObject({ value: null, basis: 0, sessions: 0 });
  });

  test("six periods are each read in order, drawn at Period 2's granularity and set against Period 1, with the days each two share", async () => {
    const one = (place: number, daysAgo: number) => `p${place}_from=${dayBack(daysAgo)}&p${place}_to=${dayBack(daysAgo)}`;
    const compared = await read<InsightCompare>(`compare?days=7&${PERIOD_1}&${one(3, 40)}&${one(4, 1)}&${one(5, 100)}&p6_days=90`);
    expect(compared.periods.map(({ from, to }) => [from, to])).toEqual([[dayBack(41), dayBack(39)], [dayBack(6), dayBack(0)], [dayBack(40), dayBack(40)], [dayBack(1), dayBack(1)], [dayBack(100), dayBack(100)], [dayBack(89), dayBack(0)]]);
    expect(compared.periods.at(-1)!.buckets).toHaveLength(90);
    const { outputTokens } = byKey(compared);
    expect(outputTokens!.periods.map(({ value }) => value)).toEqual([10, 151, 10, 151, null, expect.any(Number)]);
    expect(outputTokens!.periods.map(({ change }) => change)).toMatchObject([null, { kind: "too_few", before: 1, after: 3 }, { kind: "too_few", before: 1, after: 1 }, { kind: "too_few", before: 1, after: 2 }, { kind: "too_few", before: 1, after: 0 }, { kind: "too_few", before: 1 }]);
    expect(compared.overlaps.map(({ periods }) => periods)).toEqual([[1, 3], [1, 6], [2, 4], [2, 6], [3, 6], [4, 6]]);
    expect(compared.overlaps[0]).toEqual({ periods: [1, 3], from: dayBack(40), to: dayBack(40) });
  });

  test("a seventh period, one that leaves a number out, and one it cannot name are refused by their numbers", async () => {
    const refusal = async (query: string) => {
      const res = await fetch(new URL(`api/insights/compare?${query}`, dashboard.url));
      return [res.status, ((await res.json()) as { message: string }).message];
    };
    expect(await refusal([3, 4, 5, 6, 7].map((n) => `p${n}_days=7`).join("&"))).toEqual([400, "at most 6 periods are compared, got Period 7"]);
    expect(await refusal("p4_days=7")).toEqual([400, "Period 3 names no days, though Period 4 is asked for"]);
    expect(await refusal(`p3_from=${dayBack(1)}&p3_to=${dayBack(2)}`)).toEqual([400, `Period 3: p3_from ${dayBack(1)} is after p3_to ${dayBack(2)}`]);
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

  const NO_RATE = { count: 0, total: 0, interval: null };
  const NO_REWORK = { passedFirst: NO_RATE, reopened: NO_RATE };

  const readEmpty = async <T>(route: string): Promise<T> => {
    const res = await fetch(new URL(`api/insights/${route}?days=7`, emptyDashboard.url));
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };

  test("answers every day with zeros, no buckets and no rates", async () => {
    const days = [6, 5, 4, 3, 2, 1, 0].map(dayBack);
    const bucket = (day: string) => ({ from: day, to: day, partial: false });
    const byDay = { granularity: "day", minSample: 10 } as const;
    expect(await readEmpty<InsightTokens>("tokens")).toEqual({ ...byDay, buckets: days.map((day) => ({ ...bucket(day), runs: 0, notMeasured: 0, ...NO_SESSIONS, models: [], mainModels: [], roles: [], toolUses: { calls: 0, runs: 0, notMeasured: 0 }, amount: unpriced() })), amount: unpriced(), roles: [], runs: 0, notMeasured: 0, ...NO_SESSIONS, sessionsLeftOut: [] });
    expect(await readEmpty<InsightTime>("time")).toEqual({ minSample: 10, sessionsLeftOut: [], amount: unpriced(), roles: [], notMeasured: 0 });
    expect(await readEmpty<InsightQuality>("quality")).toEqual({
      minSample: 10,
      firstPassRate: null,
      reviewed: 0,
      passedFirst: 0,
      checkPassRate: null,
      checkRuns: 0,
      checksPassed: 0,
      verdicts: { pass: 0, fail: 0 },
      attempts: [],
      notMeasured: 0,
      notInPullRequest: 0,
      firstChecks: { tasks: 0, passed: 0, failedWork: 0, failedSetup: 0, notMeasured: 0 },
      failingChecks: { commands: { rows: [], more: 0 }, runs: 0, failed: 0, notRun: 0 },
      expensiveTasks: { amount: unpriced(), byAmount: { rows: [], more: 0 }, tasks: { rows: [], more: 0 }, measuredTasks: 0, notMeasured: 0, withoutTask: 0 },
      stoppedRuns: { runs: { rows: [], more: 0 }, stopped: 0, ended: 0, notMeasured: 0 },
      gateRefusals: { refusals: { rows: [], more: 0 }, refused: 0, decisions: 0, notMeasured: 0, withoutRepo: 0 },
      intervals: { firstChecks: null, firstPass: null, checkPass: null, reviewsPassed: null },
      rework: { tasks: NO_REWORK, pullRequests: NO_REWORK, notInPullRequest: 0, causes: [], tasksReopened: 0 },
      remoteFailures: { pullRequestReviews: { failed: NO_RATE, pullRequests: 0, pullRequestsFailed: 0, failedAfter: NO_RATE, pullRequestsFailedAfter: 0, notInPullRequest: 0 }, passedReview: NO_RATE, escapes: [], endings: [], tasks: { failedAfter: NO_RATE, reviewedAlone: 0, reviewedTogether: 0, withoutReview: 0 } },
      taskRuns: { amount: unpriced(), tasks: [], notMeasured: 0 },
      rerunTasks: { tasks: { rows: [], more: 0 }, rerun: 0, withRuns: 0 },
      reviewFailures: { reviews: 0, failed: 0, findings: 0, areas: [], severalAreas: 0, withoutBlocking: 0, notInPullRequest: 0 },
    });
    expect(await readEmpty<InsightPrompts>("prompts")).toEqual({ minSample: 10, amount: unpriced(), runs: 0, historyFrom: null, hosts: 0, models: 0, roles: [], notInPullRequest: 0 });
    expect(await readEmpty<InsightThroughput>("throughput")).toEqual({ ...byDay, buckets: days.map((day) => ({ ...bucket(day), closed: 0 })), notMeasured: 0 });
    expect(await readEmpty<InsightTools>("tools")).toEqual({ minSample: 10, runs: 0, tools: [], other: { tools: 0, calls: 0 }, notMeasured: 0 });
    const outcomes = await readEmpty<InsightOutcomes>("outcomes");
    expect(outcomes.buckets.map((d) => [d.from, d.finished, d.stopped, Object.values(d.stopCauses).every((n) => n === 0)])).toEqual(days.map((day) => [day, 0, 0, true]));
    expect([outcomes.notMeasured, outcomes.stopCauseNotMeasured]).toEqual([0, 0]);
    expect(await readEmpty<InsightChecks>("checks")).toEqual({ minSample: 10, commands: [], notMeasured: 0 });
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
          legacy.query("UPDATE sessions SET cost = ?, started_at = ?, provider = 'firstParty' WHERE id = ?").run(JSON.stringify([opus(10, 2, 3, 4)]), at(40, "10:00"), session);
        } finally {
          legacy.close();
        }
        store.backdated(at(2, "10:00"), open);
        store.backdated(at(2, "10:01"), () => store.endSession("test", "planner", [opus(20, 4, 6, 8)]));
        store.backdated(at(1, "10:00"), open);
        store.backdated(at(1, "10:01"), () => store.endSession("test", "planner", [opus(30, 6, 9, 12)]));
        store.backdated(at(1, "11:00"), () => store.openSession({ host: "test", hostSessionId: "unknown", role: "worker" }));
        const run = store.appendRun(WORKER, { role: "worker", startedAt: at(1, "12:00") });
        store.endRun(WORKER, run, { endedAt: at(1, "12:01"), outcome: "finished", model: "opus", cost: [opus(5, 0, 0, 0)] });
      } finally {
        store.close();
      }
      server = await spawnDashboard(folder);
      const get = async <T>(route: string): Promise<T> => {
        const response = await fetch(new URL(`api/insights/${route}`, server!.url));
        expect(response.status).toBe(200);
        return await response.json() as T;
      };
      const all = await get<InsightTokens>("tokens?days=all&by=day&role=planner&model_id=opus");
      expect(all.buckets[0]!.from).toBe(dayBack(40));
      const main = (n: number) => ({ role: "planner", model: "opus", input: 10 * n, output: 2 * n, cacheRead: 3 * n, cacheWrite: 4 * n, sessions: 1, slot: 0, amount: unpriced(0, 1) });
      for (const day of [40, 2, 1]) expect(all.buckets.find((b) => b.from === dayBack(day))!.mainModels).toEqual([main(1)]);
      expect(all.sessions).toBe(1);
      expect((await get<InsightTokens>("tokens?role=planner&model_id=other")).buckets.every((d) => d.mainModels.length === 0)).toBe(true);
      const mixed = await get<InsightTokens>("tokens?days=all");
      expect(mixed.sessionsNotMeasured).toBe(1);
      const compare = await get<InsightCompare>("compare?days=all");
      const total = mixed.buckets.flatMap((b) => [...b.models, ...b.mainModels]).reduce((n, m) => n + m.input + m.output + m.cacheRead + m.cacheWrite, 0);
      expect(total).toBe(62);
      const measures = Object.fromEntries(compare.measures.map((m) => [m.key, m]));
      expect(measures.totalTokens!.periods[1]!.value).toBe(total);
      expect(measures.tokensPerRun!.periods[1]!).toMatchObject({ value: 5, basis: 1 });
      expect(measures.agentRuns!.periods[1]!.value).toBe(1);
      expect((await get<InsightTokens>("tokens?effort=high")).sessionsLeftOut).toEqual(["effort"]);
      const facets = await get<{ role: Array<{ value: string; sessions: number }>; model_id: Array<{ value: string; sessions: number }> }>("filters?days=all");
      expect(facets.role).toContainEqual(expect.objectContaining({ value: "planner", sessions: 1 }));
      expect(facets.model_id).toContainEqual(expect.objectContaining({ value: "opus", sessions: 1 }));
      const ofModel = (await get<InsightTokens>("tokens?days=all&by=day&role=planner&model_id=opus")).buckets;
      expect((await get<InsightTokens>("tokens?days=all&by=day&role=planner&vendor=Anthropic&family=Claude&model=Opus")).buckets).toEqual(ofModel);
      expect((await get<InsightTokens>("tokens?role=planner&vendor=OpenAI")).buckets.every((d) => d.mainModels.length === 0)).toBe(true);
    } finally {
      server?.process.kill("SIGTERM");
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
