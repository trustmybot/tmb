// The Insights reads over a small, lopsided record, run as `tmb dashboard`: cache reads far
// above output tokens, one worker run of 7 days among runs of minutes, runs whose usage was not
// measured, and two periods with enough runs to compare.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore } from "../../../src/engine/index.ts";
import type { ComparedMeasure, InsightCompare, InsightTokens } from "../../../src/dashboard/web/api/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { readApi } from "./api-fixtures.ts";

setDefaultTimeout(30_000);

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

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-lopsided-")));
  gitRepo(scratch, { "README.md": "lopsided\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const run = (daysAgo: number, ms: number, output: number, options: { notMeasured?: boolean } = {}) => {
      const startedAt = noon(daysAgo);
      const id = store.appendRun(WORKER, { role: "worker", startedAt });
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
    run(10, LONG_RUN_MS, 50);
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
  return readApi<T>(new URL(`api/insights/${route}`, dashboard.url));
}

/** Four days, so that it is drawn by the day. */
const PERIOD_2 = `from=${dayBack(12)}&to=${dayBack(9)}`;
const PERIOD_1 = `p1_from=${dayBack(30)}&p1_to=${dayBack(30)}`;

describe("a small, lopsided record", () => {
  test("a run whose usage source says not measured is in no token sum, whatever cost it holds", async () => {
    const tokens = await read<InsightTokens>(`tokens?${PERIOD_2}`);
    expect(tokens).toMatchObject({ runs: RUNS_PER_PERIOD, notMeasured: 2 });
    expect(tokens.buckets).toMatchObject([
      { from: dayBack(12), runs: 0 },
      { from: dayBack(11), runs: 0 },
      { from: dayBack(10), runs: RUNS_PER_PERIOD, notMeasured: 0, models: [{ model: "opus", output: 500, input: 100, cacheRead: 85_000, cacheWrite: 50, runs: RUNS_PER_PERIOD }] },
      { from: dayBack(9), runs: 0, notMeasured: 2, models: [] },
    ]);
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
    expect(compared.periods[1]!.buckets.map((b) => b.outputTokens)).toEqual([0, 0, 500, null]);
  });
});
