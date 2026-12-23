// The Insights reads and page over a small, lopsided record, run as `tmb dashboard`: cache reads far
// above output tokens, one worker run of 7 days among runs of minutes, runs whose usage was not
// measured, and two periods with enough runs to compare.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore } from "../../../src/engine/index.ts";
import type { ComparedMeasure, InsightCompare, InsightTime, InsightTokens } from "../../../src/dashboard/web/api/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const RUNS_PER_PERIOD = 10;
const LONG_RUN_MS = 7 * DAY_MS;

const dayBack = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
const noon = (daysAgo: number) => `${dayBack(daysAgo)}T12:00:00.000Z`;
const cost = (output: number) => [{ model: "opus", inputTokens: 10, outputTokens: output, cacheReadTokens: 170 * output, cacheWriteTokens: 5 }];

let scratch: string;
let dashboard: RunningDashboard;
let longTask: string;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-lopsided-")));
  gitRepo(scratch, { "README.md": "lopsided\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const issueId = store.createIssue(PLANNER, { title: "Charts" });
    longTask = store.appendTask(PLANNER, { issueId, title: "Left open for a week", state: "in_progress", kind: "code" });
    const run = (daysAgo: number, ms: number, output: number, options: { taskId?: string; notMeasured?: boolean } = {}) => {
      const startedAt = noon(daysAgo);
      const id = store.appendRun(WORKER, { role: "worker", startedAt, ...(options.taskId === undefined ? {} : { taskId: options.taskId }) });
      store.endRun(WORKER, id, {
        endedAt: new Date(Date.parse(startedAt) + ms).toISOString(),
        outcome: "finished",
        model: "opus",
        cost: cost(output),
        usage: { usageSource: options.notMeasured ? "not_measured" : "transcript", toolCalls: 1 },
      });
    };
    // Period 1, 30 days ago: ten runs of 1 to 10 minutes, 100 output tokens each.
    for (let i = 1; i <= RUNS_PER_PERIOD; i++) run(30, i * MINUTE_MS, 100);
    // Period 2, 10 days ago: nine runs of 1 to 9 minutes and one of 7 days, 50 output tokens each.
    for (let i = 1; i < RUNS_PER_PERIOD; i++) run(10, i * MINUTE_MS, 50);
    run(10, LONG_RUN_MS, 50, { taskId: longTask });
    // Two runs alone on their day, whose cost the record says was not measured.
    for (let i = 0; i < 2; i++) run(9, 5 * MINUTE_MS, 1_000_000, { notMeasured: true });
  } finally {
    store.close();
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

const PERIOD_2 = `from=${dayBack(10)}&to=${dayBack(9)}`;
const PERIOD_1 = `p1_from=${dayBack(30)}&p1_to=${dayBack(30)}`;

describe("a small, lopsided record", () => {
  test("a run whose usage source says not measured is in no token sum or median, whatever cost it holds", async () => {
    const tokens = await read<InsightTokens>(`tokens?${PERIOD_2}`);
    expect(tokens).toMatchObject({ runs: RUNS_PER_PERIOD, notMeasured: 2 });
    expect(tokens.buckets).toMatchObject([
      { from: dayBack(10), runs: RUNS_PER_PERIOD, notMeasured: 0, models: [{ model: "opus", output: 500, input: 100, cacheRead: 85_000, cacheWrite: 50, runs: RUNS_PER_PERIOD }] },
      { from: dayBack(9), runs: 0, notMeasured: 2, models: [] },
    ]);
    const worker = (await read<InsightTime>(`time?${PERIOD_2}`)).roles[0]!;
    expect(worker.outputTokens).toMatchObject({ count: RUNS_PER_PERIOD, p50: 50, max: 50, notMeasured: 2 });
  });

  test("the 7-day run is listed apart with its task, out of the buckets and still in the median", async () => {
    const { durationMs } = (await read<InsightTime>(`time?${PERIOD_2}`)).roles[0]!;
    expect(durationMs).toMatchObject({ count: 12, p50: 5 * MINUTE_MS, p90: null, outlierCount: 1 });
    expect(durationMs.outliers).toMatchObject([{ taskId: longTask, taskTitle: "Left open for a week", durationMs: LONG_RUN_MS }]);
    expect(durationMs.buckets.reduce((n, b) => n + b.count, 0)).toBe(11);
    expect(durationMs.buckets.at(-1)!.to).toBe(9 * MINUTE_MS);
  });

  test("with ten runs in each period, a change is called where the intervals stand apart, and a total whose intervals overlap has none", async () => {
    const compared = await read<InsightCompare>(`compare?${PERIOD_2}&${PERIOD_1}`);
    const byKey = Object.fromEntries(compared.measures.map((m) => [m.key, m])) as Record<string, ComparedMeasure>;
    expect(compared.measures[0]!.key).toBe("outputTokens");
    expect(byKey.outputTokens).toMatchObject({ periods: [{ value: 1000, basis: 10 }, { value: 500, basis: 10, change: { kind: "no_clear_difference" } }] });
    expect(byKey.tokensPerRun).toMatchObject({ periods: [{ basis: 10 }, { basis: 10, change: { kind: "change", word: "fewer" } }] });
    expect(byKey.tokensPerRun!.periods[1]!.change).toMatchObject({ amount: expect.closeTo(-49.96, 1) });
    expect(byKey.medianRunDurationMs).toMatchObject({ periods: [{ value: 5 * MINUTE_MS, p90: null }, { value: 5 * MINUTE_MS, p90: null, change: { kind: "no_clear_difference" } }] });
    expect(byKey.closedTasks!.periods[1]!.change).toEqual({ kind: "too_few", before: 0, after: 0 });
    expect(compared.periods[1]!.buckets.map((b) => b.outputTokens)).toEqual([500, null]);
  });

  test("the page links the 7-day run to its task, states each count and says how many runs were not measured", () => {
    const steps = [{ hash: `#/insights/models?${PERIOD_2}`, texts: ["Listed apart", "Output tokens per run"], selectors: ['[data-outliers="worker"]', "[data-not-measured]", "[data-basis]"] }];
    const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, path.join(import.meta.dir, "render-page.ts"), dashboard.url, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, TZ: "UTC" } });
    if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
    const [page] = JSON.parse(result.stdout) as RenderedStep[];
    const apart = page!.found['[data-outliers="worker"]']![0]!;
    expect(apart).toContain("Listed apart: 1 run longer than");
    expect(apart).toContain("168 hLeft open for a week");
    expect(page!.found["[data-not-measured]"]).toContain("2 runs not measured");
    expect(page!.found["[data-basis]"]).toContain("On 10 measured runs");
    expect(page!.found["[data-basis]"]).toContain("On 12 ended runs, too few to compare at the 90th percentile");
    expect(page!.labels.some((label) => label.startsWith("500 output tokens from"))).toBe(true);
  });
});
