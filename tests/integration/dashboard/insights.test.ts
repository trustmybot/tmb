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
import { usageOf } from "../../../src/engine/record/index.ts";
import { newId } from "../../../src/engine/platform/index.ts";
import type { ComparedMeasure, Intent, InsightChecks, InsightCompare, InsightExplore, InsightFlow, InsightOutcomes, InsightQuality, InsightThroughput, InsightTokens } from "../../../src/dashboard/web/api/index.ts";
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

/** A record with no conversation: each count of conversations is 0. */
const NO_CONVERSATIONS = { conversations: 0, conversationsNotMeasured: 0 };
const opusTokens = (input: number, output: number, cacheRead: number, cacheWrite: number, runs = 1) => ({ model: "opus", input, output, cacheRead, cacheWrite, runs, amount: unpriced(runs) });
const HAIKU = { model: "haiku", input: 10, output: 1, cacheRead: 0, cacheWrite: 0, runs: 1, amount: unpriced(1) };
const BEFORE_RECORD = { outputTokens: null, runs: null, notMeasured: null, conversations: null, conversationsNotMeasured: null, amount: null };
const oneDay = (daysAgo: number) => ({ from: dayBack(daysAgo), to: dayBack(daysAgo), partial: false });

/** The longest period drawn by the day. */
const FORTNIGHT = `from=${dayBack(13)}&to=${dayBack(0)}`;

describe("tokens over time, by model", () => {
  test("14 days by the day, oldest first, a day with no runs present with no models, a run with no cost not measured", async () => {
    const tokens = await read<InsightTokens>(`tokens?${FORTNIGHT}`);
    expect(tokens).toMatchObject({ granularity: "day", minSample: 10 });
    expect(tokens.buckets).toHaveLength(14);
    expect(tokens.buckets.at(-1)!.from).toBe(dayBack(0));
    expect(tokens.buckets[0]!.from).toBe(dayBack(13));
    const on = (daysAgo: number) => tokens.buckets.find((d) => d.from === dayBack(daysAgo))!.models;
    expect(on(1)).toEqual([HAIKU, opusTokens(300, 150, 300, 100, 2)]);
    expect(on(2)).toEqual([opusTokens(0, 0, 0, 0)]);
    expect(on(0)).toEqual([]);
    expect(on(5)).toEqual([]);
    // The running worker and the reviewer have no cost.
    expect(tokens).toMatchObject({ runs: 3, notMeasured: 2 });
    expect(tokens.buckets.at(-1)).toMatchObject({ runs: 0, notMeasured: 2, models: [] });
  });

  test("no period named is the last 7 days", async () => {
    const tokens = await read<InsightTokens>("tokens");
    expect(tokens).toEqual(await read<InsightTokens>("tokens?days=7&tz_offset=0"));
    expect([tokens.buckets[0]!.from, tokens.buckets.at(-1)!.to]).toEqual([dayBack(6), dayBack(0)]);
  });

  test("90 days reach the run of 40 days ago; an hour east, the 23:30 run moves to its next day", async () => {
    const wide = await read<InsightTokens>("tokens?days=90");
    expect(wide.buckets.find((d) => d.from <= dayBack(40) && dayBack(40) <= d.to)!.models).toEqual([opusTokens(1000, 10, 0, 0)]);
    const east = await read<InsightTokens>(`tokens?tz_offset=60&${FORTNIGHT}`);
    const models = (instant: string) => east.buckets.find((d) => d.from === dayOf(instant, 60))!.models;
    expect(models(RUN.finished)).toEqual([opusTokens(100, 50, 300, 100)]);
    expect(models(RUN.lateStopped)).toEqual([HAIKU, opusTokens(200, 100, 0, 0)]);
  });
});

describe("week, day or hour", () => {
  const WEEK_DAYS = 7;
  const timed = ["tokens", "throughput"] as const;
  type Buckets = { granularity: string; buckets: Array<{ from: string; to: string; partial: boolean }> };

  test("a period answers by the hour up to three days, by the day up to 14, else by the week, whatever an old link's by says", async () => {
    const reads = [...timed, "flow"];
    const byOf = async (query: string) => [...new Set(await Promise.all(reads.map(async (name) => (await read<Buckets>(`${name}?${query}`)).granularity)))];
    const lasting = (days: number) => byOf(`from=${dayBack(days - 1)}&to=${dayBack(0)}`);
    expect([await lasting(1), await lasting(3), await lasting(4), await lasting(14), await lasting(15)]).toEqual([["hour"], ["hour"], ["day"], ["day"], ["week"]]);
    expect(await byOf("days=7&by=week")).toEqual(["day"]);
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

  test("a week sums its days: the same output by the week as by the day", async () => {
    const outputOf = (tokens: InsightTokens, from: string) => tokens.buckets.filter((b) => b.to >= from).flatMap((b) => b.models).reduce((n, m) => n + m.output, 0);
    const weeks = await read<InsightTokens>(`tokens?from=${dayBack(14)}&to=${dayBack(0)}`);
    expect(weeks.granularity).toBe("week");
    expect(outputOf(weeks, dayBack(14))).toBe(outputOf(await read<InsightTokens>(`tokens?${FORTNIGHT}`), dayBack(13)));
  });

  test("a two-day period by the hour counts each run in the reader's own hour, and as much as by the day", async () => {
    const runsIn = (bucket: InsightTokens["buckets"][number] | undefined) => bucket && [bucket.runs, bucket.notMeasured];
    const startsFrom = (tzOffset: number, daysAgo: number) => read<InsightTokens>(`tokens?from=${dayBack(daysAgo)}&to=${dayBack(1)}&tz_offset=${tzOffset}`);
    const at0530 = await read<InsightTokens>(`tokens?from=${dayBack(1)}&to=${dayBack(0)}&tz_offset=330`);
    const inHour = (hour: string) => at0530.buckets.find((b) => b.from === hour);
    expect(runsIn(inHour(`${dayBack(1)}T15`))).toEqual([1, 0]);
    expect(runsIn(inHour(`${dayBack(0)}T05`))).toEqual([1, 2]);
    expect(runsIn(inHour(`${dayBack(1)}T10`))).toEqual([0, 0]);
    for (const tzOffset of [0, 330, -480]) {
      const byHour = await startsFrom(tzOffset, 2);
      const byDay = await startsFrom(tzOffset, 4);
      expect(byHour.granularity).toBe("hour");
      expect(byHour.buckets).toHaveLength(48);
      for (const day of byDay.buckets.slice(-2)) {
        const hours = byHour.buckets.filter((b) => b.from.startsWith(day.from));
        expect(hours).toHaveLength(24);
        expect([hours.reduce((n, b) => n + b.runs, 0), hours.reduce((n, b) => n + b.notMeasured, 0)]).toEqual(runsIn(day)!);
      }
    }
  });

  test("every read over time answers by the hour, and compared periods by their hours unless one is too long", async () => {
    const twoDays = `from=${dayBack(1)}&to=${dayBack(0)}`;
    for (const name of timed) expect((await read<Buckets>(`${name}?${twoDays}`)).buckets).toHaveLength(48);
    for (const name of ["flow", "compare"]) expect((await read<Buckets>(`${name}?${twoDays}&p1_from=${dayBack(3)}&p1_to=${dayBack(2)}`)).granularity).toBe("hour");
    for (const long of [`p1_from=${dayBack(9)}&p1_to=${dayBack(2)}`, `p1_from=${dayBack(3)}&p1_to=${dayBack(2)}&p3_days=all`]) expect((await read<Buckets>(`compare?${twoDays}&${long}`)).granularity).toBe("day");
  });
});

describe("a period from the year 1", () => {
  const CENTURIES = `from=0001-01-01&to=${dayBack(0)}`;
  const COMPARED = `${CENTURIES}&p1_from=0001-01-01&p1_to=${dayBack(1)}`;
  const reads = [
    ...["tokens", "quality", "flow", "throughput", "outcomes", "checks", "explore", "cost", "signals", "filters"].map((name) => `${name}?${CENTURIES}`),
    `signals?${CENTURIES}&split=0001-01-01..${dayBack(0)}`,
    `explore?${COMPARED}`,
    `compare?${COMPARED}`,
  ];

  /** The first and last day of each column of tokens, closed tasks and the backlog. */
  const daysDrawn = async (query: string) => {
    const [tokens, throughput, flow] = await Promise.all([read<InsightTokens>(`tokens?${query}`), read<InsightThroughput>(`throughput?${query}`), read<InsightFlow>(`flow?${query}`)]);
    return [tokens.buckets, throughput.buckets, flow.backlog.buckets].map((buckets) => buckets.map(({ from, to }) => [from, to]));
  };

  test.each(reads)("%s answers within a second", async (route) => {
    const start = performance.now();
    await read(route);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  test("draws the weeks All time draws, from the record's first day, and keeps the days it was asked for", async () => {
    const allTime = await daysDrawn("days=all");
    expect(allTime.map((columns) => columns[0]![0])).toEqual([dayBack(40), dayBack(40), dayBack(40)]);
    expect(await daysDrawn(CENTURIES)).toEqual(allTime);
    const { periods, heldFrom } = await read<InsightCompare>(`compare?${COMPARED}`);
    expect([heldFrom, ...periods.map(({ isCut }) => isCut)]).toEqual([dayBack(40), true, true]);
    expect(periods.map(({ from, to, buckets }) => [from, to, buckets[0]!.from])).toEqual([["0001-01-01", dayBack(1), dayBack(40)], ["0001-01-01", dayBack(0), dayBack(40)]]);
  });

  test("its whole length chooses weeks even where the record holds few of its days, and one that ends before the record draws nothing", async () => {
    const ended = await read<InsightTokens>(`tokens?from=0001-01-01&to=${dayBack(39)}`);
    expect(ended.granularity).toBe("week");
    expect(ended.buckets.at(-1)!.to).toBe(dayBack(39));
    for (const route of reads) await read(route.replaceAll(dayBack(0), dayBack(41)).replaceAll(dayBack(1), dayBack(42)));
    expect(await daysDrawn(`from=0001-01-01&to=${dayBack(41)}`)).toEqual([[], [], []]);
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

describe("outcomes", () => {
  test("the stopped runs of the period by cause, each cause at its own place; a stop with no cause not measured", async () => {
    const outcomes = await read<InsightOutcomes>("outcomes?days=7");
    expect(outcomes.causes).toEqual(([["failed", 2, 0], ["max_turns", 5, 1], ["canceled", 0, 0], ["escalated", 1, 0], ["stuck", 7, 0], ["not_started", 6, 0], ["max_budget", 4, 0], ["input_required", 3, 0]] as const).map(([cause, slot, runs]) => ({ cause, slot, runs })));
    expect(outcomes.notMeasured).toBe(1);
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

  test("every segment of the stop causes opens as many runs as it counted, whatever the columns over time", () => {
    const marks = marksOn("#/insights/quality", "Stop causes");
    expect(marks.map(({ href }) => new URLSearchParams(href.split("?")[1]).getAll("stop_cause")).flat()).toEqual(["max_turns"]);
    expect(listed(marks.map(({ href }) => href))).toEqual(marks.map(({ count }) => count));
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
    const period = `from=${dayBack(4)}&to=${dayBack(1)}`;
    const tokens = await read<InsightTokens>(`tokens?${period}`);
    expect(tokens.buckets.map((d) => d.from)).toEqual([4, 3, 2, 1].map(dayBack));
    expect(tokens.buckets[3]!.models).toEqual([HAIKU, opusTokens(300, 150, 300, 100, 2)]);
    expect(tokens.notMeasured).toBe(0);
    expect((await read<InsightThroughput>(`throughput?${period}`)).buckets).toEqual([
      { ...oneDay(4), closed: 0 },
      { ...oneDay(3), closed: 1 },
      { ...oneDay(2), closed: 0 },
      { ...oneDay(1), closed: 0 },
    ]);
    expect((await read<InsightOutcomes>(`outcomes?${period}`)).causes.filter(({ runs }) => runs > 0)).toMatchObject([{ cause: "max_turns", runs: 1 }]);
    expect((await read<InsightQuality>(`quality?${period}`)).stoppedRuns).toMatchObject({ stopped: 2, ended: 3 });
    expect((await read<InsightChecks>(`checks?${period}`)).commands.map((c) => c.command)).toEqual(["bun test", "bun run lint"]);
  });

  test("All Time starts on the record's first day, the run of 40 days ago included, and ends today", async () => {
    const tokens = await read<InsightTokens>("tokens?days=all");
    expect(tokens.buckets[0]!.from).toBe(dayBack(40));
    expect(tokens.buckets.at(-1)!.to).toBe(dayBack(0));
    expect(tokens.buckets[0]!.models).toEqual([opusTokens(1000, 10, 0, 0)]);
    expect((await read<InsightChecks>("checks?days=all")).commands[0]).toEqual({ command: "bun test", runs: 3, p50Ms: 30_000, p90Ms: null });
  });
});

describe("the filters", () => {
  test("role, model and effort narrow every read over runs, ~none naming the runs with none", async () => {
    const tokens = await read<InsightTokens>("tokens?role=reviewer");
    expect(tokens.buckets.every((d) => d.models.length === 0)).toBe(true);
    expect(tokens.notMeasured).toBe(1);
    const endedOf = async (query: string) => (await read<InsightQuality>(`quality?${query}`)).stoppedRuns;
    expect(await endedOf("model_id=opus")).toMatchObject({ stopped: 0, ended: 2 });
    expect(await endedOf("effort=~none")).toMatchObject({ stopped: 2, ended: 2 });
    expect(await endedOf("role=planner&role=reviewer")).toMatchObject({ stopped: 1, ended: 2 });
    expect(await read<InsightOutcomes>("outcomes?days=7&role=planner")).toMatchObject({ notMeasured: 1 });
  });

  test("the reviews that failed follow their reviewer run; the first check runs, throughput and checks ignore the filters", async () => {
    const quality = await read<InsightQuality>("quality?model_id=opus");
    expect(quality.reviewFailures).toMatchObject({ reviews: 4, failed: 3 });
    expect(quality.firstChecks).toEqual((await read<InsightQuality>("quality")).firstChecks);
    expect((await read<InsightQuality>("quality?role=worker")).reviewFailures.reviews).toBe(0);
    expect(await read<InsightThroughput>("throughput?role=planner&model_id=x")).toEqual(await read<InsightThroughput>("throughput"));
    expect(await read<InsightChecks>("checks?effort=high")).toEqual(await read<InsightChecks>("checks"));
  });

  test("the filters' options: the values the period's runs hold, most first and none last on a tie, counted under the other filters, a chosen value kept", async () => {
    type Options = Record<"role" | "vendor" | "family" | "model" | "model_id" | "effort" | "billing", Array<{ value: string | null; runs: number; conversations: number }>>;
    expect(await read<Options & { intent: Options["role"]; intents: Intent[] }>("filters")).toEqual({
      billing: [{ value: "Not recorded", runs: 5, conversations: 0 }],
      role: [
        { value: "worker", runs: 3, conversations: 0 },
        { value: "planner", runs: 1, conversations: 0 },
        { value: "reviewer", runs: 1, conversations: 0 },
      ],
      vendor: [
        { value: "Anthropic", runs: 3, conversations: 0 },
        { value: null, runs: 2, conversations: 0 },
      ],
      family: [
        { value: "Claude", runs: 3, conversations: 0 },
        { value: null, runs: 2, conversations: 0 },
      ],
      model: [
        { value: "Opus", runs: 2, conversations: 0 },
        { value: null, runs: 2, conversations: 0 },
        { value: "Sonnet", runs: 1, conversations: 0 },
      ],
      model_id: [
        { value: "opus", runs: 2, conversations: 0 },
        { value: null, runs: 2, conversations: 0 },
        { value: "sonnet", runs: 1, conversations: 0 },
      ],
      effort: [
        { value: null, runs: 3, conversations: 0 },
        { value: "high", runs: 2, conversations: 0 },
      ],
      intent: [{ value: null, runs: 5, conversations: 0 }],
      intents: [],
    });
    const narrowed = await read<Options>("filters?role=worker&model_id=gpt");
    expect(narrowed.model_id).toEqual([
      { value: "opus", runs: 1, conversations: 0 },
      { value: "sonnet", runs: 1, conversations: 0 },
      { value: null, runs: 1, conversations: 0 },
      { value: "gpt", runs: 0, conversations: 0 },
    ]);
    expect(narrowed.role).toEqual([
      { value: "planner", runs: 0, conversations: 0 },
      { value: "reviewer", runs: 0, conversations: 0 },
      { value: "worker", runs: 0, conversations: 0 },
    ]);
  });

  /** A read without how long each thing has waited by now, which differs between two reads. */
  const untimed = (answer: object) => JSON.parse(JSON.stringify(answer), (key, value) => (key === "waitedMs" ? undefined : value));

  test("a vendor narrows every read over runs to those it served, a family to its models, with AND across settings and OR within one", async () => {
    const runsOf = async (query: string) => (await read<InsightExplore>(`explore?pivot_measure=runs&pivot_group=role&${query}`)).cells.map(({ group, runs }) => [group, runs]);
    expect(await runsOf("vendor=Anthropic")).toEqual([["reviewer", 1], ["worker", 2]]);
    expect(await runsOf("vendor=~none")).toEqual([["planner", 1], ["worker", 1]]);
    expect(await runsOf("family=Claude&model=Sonnet")).toEqual([["worker", 1]]);
    expect(await runsOf("model=Sonnet&model=Opus&role=worker")).toEqual([["worker", 2]]);
    expect(await runsOf("vendor=OpenAI&model_id=opus")).toEqual([]);
    for (const [vendor, model] of [["model=Opus", "model_id=opus"], ["family=Claude", "model_id=opus&model_id=sonnet"], ["vendor=Anthropic", "model_id=opus&model_id=sonnet"]]) {
      for (const route of ["tokens", "quality", "outcomes", "cost", "explore", "flow"]) expect(untimed(await read<object>(`${route}?${vendor}`))).toEqual(untimed(await read<object>(`${route}?${model}`)));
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
    expect(compared.heldFrom).toBe(dayBack(40));
    expect(compared.periods[0]!.buckets).toEqual([
      { ...oneDay(41), ...BEFORE_RECORD },
      { ...oneDay(40), outputTokens: 10, runs: 1, notMeasured: 0, ...NO_CONVERSATIONS, amount: unpriced(1) },
      { ...oneDay(39), outputTokens: 0, runs: 0, notMeasured: 0, ...NO_CONVERSATIONS, amount: unpriced() },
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

  test("Period 1 with no parameters is the 7 days before the last 7; periods that share days name them", async () => {
    const compared = await read<InsightCompare>("compare");
    expect(compared.periods[0]!).toMatchObject({ from: dayBack(13), to: dayBack(7) });
    expect(compared.periods[1]!).toMatchObject({ from: dayBack(6), to: dayBack(0) });
    expect(compared.overlaps).toEqual([]);
    expect((await read<InsightCompare>("compare?days=7&p1_days=30")).overlaps).toEqual([{ periods: [1, 2], from: dayBack(6), to: dayBack(0) }]);
  });

  test("a period with nothing in it says so, and its measures are too few to compare, its token figures no data rather than zero", async () => {
    const compared = await read<InsightCompare>(`compare?from=${dayBack(20)}&to=${dayBack(10)}&${PERIOD_1}`);
    expect(compared.periods[1]!.hasData).toBe(false);
    expect(byKey(compared).checkPassRate!.periods[1]!.change).toEqual({ kind: "too_few", before: 1, after: 0 });
    expect(byKey(compared).outputTokens!.periods[1]!).toMatchObject({ value: null, basis: 0, conversations: 0 });
  });

  test("six periods are each read in order, drawn at Period 2's granularity and set against Period 1, with the days each two share", async () => {
    const one = (place: number, daysAgo: number) => `p${place}_from=${dayBack(daysAgo)}&p${place}_to=${dayBack(daysAgo)}`;
    const compared = await read<InsightCompare>(`compare?days=7&${PERIOD_1}&${one(3, 40)}&${one(4, 1)}&${one(5, 100)}&p6_days=90`);
    expect(compared.periods.map(({ from, to }) => [from, to])).toEqual([[dayBack(41), dayBack(39)], [dayBack(6), dayBack(0)], [dayBack(40), dayBack(40)], [dayBack(1), dayBack(1)], [dayBack(100), dayBack(100)], [dayBack(89), dayBack(0)]]);
    expect(compared.periods.at(-1)!.buckets).toHaveLength(90);
    expect(compared.periods[4]!.buckets).toEqual([{ ...oneDay(100), ...BEFORE_RECORD }]);
    const { outputTokens } = byKey(compared);
    expect(outputTokens!.periods.map(({ value }) => value)).toEqual([10, 151, 10, 151, null, expect.any(Number)]);
    expect(outputTokens!.periods.map(({ change }) => change)).toMatchObject([null, { kind: "too_few", before: 1, after: 3 }, { kind: "too_few", before: 1, after: 1 }, { kind: "too_few", before: 1, after: 2 }, { kind: "too_few", before: 1, after: 0 }, { kind: "too_few", before: 1 }]);
    expect(compared.overlaps.map(({ periods }) => periods)).toEqual([[1, 3], [1, 6], [2, 4], [2, 6], [3, 6], [4, 6]]);
    expect(compared.overlaps[0]).toEqual({ periods: [1, 3], from: dayBack(40), to: dayBack(40) });
  });

  test("each column of a period that starts before the record is its hour, day or week as picked, not measured before the record's first day", async () => {
    const first = async (query: string) => (await read<InsightCompare>(`compare?${query}`)).periods[0]!;
    const unheld = ({ buckets }: InsightCompare["periods"][number]) => buckets.filter(({ runs }) => runs === null);
    const hours = await first(`p1_from=${dayBack(41)}&p1_to=${dayBack(40)}&from=${dayBack(1)}&to=${dayBack(0)}`);
    expect([hours.buckets.length, unheld(hours).length, hours.buckets[0]!.from, unheld(hours).at(-1)!.to]).toEqual([48, 24, `${dayBack(41)}T00`, `${dayBack(41)}T23`]);
    const weeks = await first(`p1_from=${dayBack(80)}&p1_to=${dayBack(30)}&days=30`);
    expect([weeks.isCut, weeks.buckets[0]!.from]).toEqual([false, dayBack(80)]);
    expect(unheld(weeks).length).toBeGreaterThan(0);
    for (const { from, to, outputTokens } of weeks.buckets) expect([from, outputTokens === null]).toEqual([from, to < dayBack(40)]);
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

describe("All time compared on a young record", () => {
  const RECORD_DAYS = [1, 20] as const;
  const folders: string[] = [];
  const running = new Map<number, RunningDashboard>();

  beforeAll(async () => {
    for (const days of RECORD_DAYS) {
      const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-young-")));
      folders.push(folder);
      gitRepo(folder, { "README.md": "young\n" });
      const opened = openProjectStore(folder, { create: true });
      if (!opened.ok) throw opened.error;
      opened.store.appendRun(WORKER, { role: "worker", startedAt: at(days - 1, "00:00") });
      opened.store.close();
      running.set(days, await spawnDashboard(folder));
    }
  }, 60_000);

  afterAll(() => {
    for (const { process } of running.values()) process.kill("SIGTERM");
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  });

  const columnsOf = async (recordDays: number, query: string) => {
    const { granularity, periods } = await readApi<InsightCompare>(new URL(`api/insights/compare?${query}`, running.get(recordDays)!.url));
    return { granularity, columns: periods.map(({ buckets }) => buckets.length) };
  };
  const thirtyDays = `p1_from=${dayBack(30)}&p1_to=${dayBack(1)}`;
  const daysFrom2020 = (Date.parse(dayBack(1)) - Date.parse("2020-01-01")) / DAY_MS + 1;

  test("as Period 2 on a record of today, hours only beside a period short enough for them, else days", async () => {
    expect(await columnsOf(1, `${thirtyDays}&days=all`)).toEqual({ granularity: "day", columns: [30, 1] });
    expect(await columnsOf(1, `p1_from=2020-01-01&p1_to=${dayBack(1)}&days=all`)).toEqual({ granularity: "day", columns: [daysFrom2020, 1] });
    expect(await columnsOf(1, `p1_from=${dayBack(1)}&p1_to=${dayBack(1)}&days=all`)).toEqual({ granularity: "hour", columns: [24, 24] });
  });

  test("as Period 1 on a record of today, it counts as one day", async () => {
    expect(await columnsOf(1, `p1_days=all&from=${dayBack(1)}&to=${dayBack(0)}`)).toEqual({ granularity: "hour", columns: [24, 48] });
    expect(await columnsOf(1, "p1_days=all&days=7")).toMatchObject({ granularity: "day" });
  });

  test("on a record of twenty days, weeks as Period 2 and never hours as Period 1", async () => {
    expect((await columnsOf(20, `${thirtyDays}&days=all`)).granularity).toBe("week");
    expect(await columnsOf(20, `p1_days=all&from=${dayBack(1)}&to=${dayBack(0)}`)).toEqual({ granularity: "day", columns: [20, 2] });
  });
});

describe("the parameters and the time zone", () => {
  const routes = ["tokens", "quality", "throughput", "outcomes", "checks", "filters"];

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

  const readEmpty = async <T>(route: string): Promise<T> => {
    const res = await fetch(new URL(`api/insights/${route}?days=7`, emptyDashboard.url));
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };

  test("answers its last day alone with zeros, no buckets and no rates", async () => {
    const byDay = { granularity: "day", minSample: 10 } as const;
    expect(await readEmpty<InsightTokens>("tokens")).toEqual({ ...byDay, buckets: [{ ...oneDay(0), runs: 0, notMeasured: 0, ...NO_CONVERSATIONS, models: [], mainModels: [], amount: unpriced() }], amount: unpriced(), runs: 0, notMeasured: 0, ...NO_CONVERSATIONS, undatedSessions: 0, conversationsLeftOut: [] });
    expect(await readEmpty<InsightQuality>("quality")).toEqual({
      minSample: 10,
      firstChecks: { tasks: 0, passed: 0, failedWork: 0, failedSetup: 0, notMeasured: 0, interval: null },
      failingChecks: { commands: { rows: [], more: 0 }, runs: 0, failed: 0, notRun: 0 },
      expensiveTasks: { amount: unpriced(), byAmount: { rows: [], more: 0 }, tasks: { rows: [], more: 0 }, measuredTasks: 0, notPriced: 0, notMeasured: 0, withoutTask: 0 },
      stoppedRuns: { runs: { rows: [], more: 0 }, stopped: 0, ended: 0, notMeasured: 0 },
      rework: { tasks: { reopened: NO_RATE }, pullRequests: { passedFirst: NO_RATE, reopened: NO_RATE }, notInPullRequest: 0, causes: [], tasksReopened: 0 },
      remoteFailures: { pullRequestReviews: { failed: NO_RATE, pullRequests: 0, pullRequestsFailed: 0, failedAfter: NO_RATE, pullRequestsFailedAfter: 0, notInPullRequest: 0 }, passedReview: NO_RATE, escapes: [], endings: [], tasks: { failedAfter: NO_RATE, reviewedAlone: 0, reviewedTogether: 0, withoutReview: 0 } },
      rerunTasks: { tasks: { rows: [], more: 0 }, rerun: 0, withRuns: 0 },
      reviewFailures: { reviews: 0, failed: 0, findings: 0, areas: [], severalAreas: 0, withoutBlocking: 0, notInPullRequest: 0 },
    });
    expect(await readEmpty<InsightThroughput>("throughput")).toEqual({ ...byDay, buckets: [{ ...oneDay(0), closed: 0 }], notMeasured: 0 });
    const outcomes = await readEmpty<InsightOutcomes>("outcomes");
    expect([outcomes.causes.length, outcomes.causes.every(({ runs }) => runs === 0), outcomes.notMeasured]).toEqual([8, true, 0]);
    expect(await readEmpty<InsightChecks>("checks")).toEqual({ minSample: 10, commands: [], notMeasured: 0 });
  });
});

describe("conversation attribution", () => {
  test("a session used on several days shows on each what it used there, and adds up with the runs without changing their measures", async () => {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-insights-sessions-")));
    let server: RunningDashboard | undefined;
    try {
      gitRepo(folder, { "README.md": "sessions\n" });
      const opened = openProjectStore(folder, { create: true });
      if (!opened.ok) throw opened.error;
      const store = opened.store;
      try {
        const open = () => store.openSession({ host: "test", hostSessionId: "planner", role: "planner" });
        const session = store.backdated(at(40, "10:00"), open);
        const started = new Database(projectDbPath(folder));
        try {
          started.query("UPDATE sessions SET started_at = ?, provider = 'firstParty' WHERE id = ?").run(at(40, "10:00"), session);
        } finally {
          started.close();
        }
        // A reading holds the whole transcript so far: one request a day, each of the same tokens.
        const { model, ...tokens } = opus(10, 2, 3, 4);
        const requests = [40, 2, 1].map((day) => ({ id: `m${day}`, model, last: at(day, "10:00"), request: { firstUsedAt: at(day, "10:00"), tier: null, region: null, promptOver: null, promptUpTo: null, ...tokens } }));
        for (const read of [1, 2, 3]) {
          store.backdated(at([40, 2, 1][read - 1]!, "10:00"), open);
          store.endSession("test", "planner", usageOf(requests.slice(0, read)), false, { requests: requests.slice(0, read) });
        }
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
      const all = await get<InsightTokens>("tokens?days=all&role=planner&model_id=opus");
      expect(all.buckets[0]!.from).toBe(dayBack(40));
      const main = (n: number) => ({ role: "planner", model: "opus", input: 10 * n, output: 2 * n, cacheRead: 3 * n, cacheWrite: 4 * n, conversations: 1, amount: unpriced(0, 1) });
      expect(all.buckets[0]!.mainModels).toEqual([main(1)]);
      const lately = await get<InsightTokens>(`tokens?${FORTNIGHT}&role=planner&model_id=opus`);
      for (const day of [2, 1]) expect(lately.buckets.find((b) => b.from === dayBack(day))!.mainModels).toEqual([main(1)]);
      expect(all.conversations).toBe(1);
      expect((await get<InsightTokens>("tokens?role=planner&model_id=other")).buckets.every((d) => d.mainModels.length === 0)).toBe(true);
      const mixed = await get<InsightTokens>("tokens?days=all");
      // The worker's session with no cost of its own is no conversation, and has its usage on its run.
      expect(mixed.conversationsNotMeasured).toBe(0);
      const compare = await get<InsightCompare>("compare?days=all");
      const total = mixed.buckets.flatMap((b) => [...b.models, ...b.mainModels]).reduce((n, m) => n + m.input + m.output + m.cacheRead + m.cacheWrite, 0);
      expect(total).toBe(62);
      const measures = Object.fromEntries(compare.measures.map((m) => [m.key, m]));
      expect(measures.totalTokens!.periods[1]!.value).toBe(total);
      expect(measures.tokensPerRun!.periods[1]!).toMatchObject({ value: 5, basis: 1 });
      expect(measures.agentRuns!.periods[1]!.value).toBe(1);
      expect((await get<InsightTokens>("tokens?effort=high")).conversationsLeftOut).toEqual(["effort"]);
      const facets = await get<{ role: Array<{ value: string; conversations: number }>; model_id: Array<{ value: string; conversations: number }> }>("filters?days=all");
      expect(facets.role).toContainEqual(expect.objectContaining({ value: "planner", conversations: 1 }));
      expect(facets.model_id).toContainEqual(expect.objectContaining({ value: "opus", conversations: 1 }));
      const ofModel = (await get<InsightTokens>("tokens?days=all&role=planner&model_id=opus")).buckets;
      expect((await get<InsightTokens>("tokens?days=all&role=planner&vendor=Anthropic&family=Claude&model=Opus")).buckets).toEqual(ofModel);
      expect((await get<InsightTokens>("tokens?role=planner&vendor=OpenAI")).buckets.every((d) => d.mainModels.length === 0)).toBe(true);
    } finally {
      server?.process.kill("SIGTERM");
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
