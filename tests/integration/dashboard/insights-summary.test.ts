// The Insights page's Summary tab, run as `tmb dashboard` over a workspace of two repos: the headline
// measures over a period and against a baseline, each narrowed by the repo and the run filters, a
// change called only when it is clear, and the tiles in words on the page.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FILTER_NONE, TRIAGE_LABEL } from "../../../src/dashboard/record/index.ts";
import type { InsightSummary, SummaryValue } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const COMMIT = "a".repeat(40);
const NOW = Date.now();
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const TASKS = 12;

const dayBack = (daysAgo: number) => new Date(NOW - daysAgo * DAY_MS).toISOString().slice(0, 10);
const noon = (daysAgo: number, hours = 0) => new Date(Date.parse(`${dayBack(daysAgo)}T12:00:00.000Z`) + hours * HOUR_MS).toISOString();

const PERIOD = `from=${dayBack(4)}&to=${dayBack(2)}`;
const BASELINE = `p1_from=${dayBack(31)}&p1_to=${dayBack(29)}`;

let scratch: string;
let dashboard: RunningDashboard;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-summary-")));
  for (const repo of ["shop", "lint"]) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, lint: { base_branch: "main" } });
    const repoId = Object.fromEntries(["shop", "lint"].map((repo) => [repo, store.registerRepo(HUMAN, repo)]));
    const deliver = (daysAgo: number, repo: string, { passes, output, feature }: { passes: boolean; output: number; feature?: string }) => {
      const issueId = store.backdated(noon(daysAgo), () => store.createIssue(PLANNER, { title: "Work", repoId: repoId[repo]! }));
      const featureId = feature === undefined ? undefined : store.backdated(noon(daysAgo), () => store.createFeature(PLANNER, { name: feature, baseBranch: "main", baseCommit: COMMIT, repo }));
      const taskId = store.backdated(noon(daysAgo), () => store.appendTask(PLANNER, { issueId, title: "Work", state: "in_progress", kind: "code", repo, baseCommit: COMMIT, ...(featureId === undefined ? {} : { featureId }) }));
      const run = (role: string, tokens: number) => {
        const actor: Actor = { kind: "agent", role: role as "worker", host: "claude-code" };
        const id = store.appendRun(actor, { role, taskId, startedAt: noon(daysAgo) });
        store.endRun(actor, id, { endedAt: noon(daysAgo, 1), outcome: "finished", model: "opus", cost: [{ model: "opus", inputTokens: 1, outputTokens: tokens, cacheReadTokens: 0, cacheWriteTokens: 0 }], usage: { usageSource: "transcript" } });
      };
      run("worker", output);
      run("reviewer", 10);
      const result = passes ? "passed" : "failed";
      const check = store.appendCheckRun(WORKER, { taskId, commitSha: COMMIT, startedAt: noon(daysAgo, 1) });
      store.endCheckRun(WORKER, check, { result, commands: [{ command: "bun test", status: result, exitCode: passes ? 0 : 1, outputTail: "" }] });
      if (featureId !== undefined) store.backdated(noon(daysAgo, 2), () => store.updateFeature(PLANNER, featureId, { state: "pr_open", prUrl: `https://github.com/o/${repo}/pull/1`, prHeadCommit: COMMIT }));
      store.backdated(noon(daysAgo, 3), () => {
        store.updateTask(WORKER, taskId, { state: "done", move: { cause: "folded", causeRef: null } });
        store.updateIssue(HUMAN, issueId, { state: "closed" });
      });
    };
    for (let i = 0; i < TASKS; i++) deliver(30, "shop", { passes: false, output: 100 });
    for (let i = 0; i < TASKS; i++) deliver(3, "shop", { passes: true, output: 1000, ...(i === 0 ? { feature: "feat/one" } : {}) });
    deliver(3, "lint", { passes: false, output: 50 });
    // The record's only reopening, of a task with no check run, in neither PERIOD nor BASELINE.
    const reworked = store.backdated(noon(21), () => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "Reworked", repoId: repoId.shop! }), title: "Reworked", state: "done", kind: "code", repo: "shop", baseCommit: COMMIT }));
    store.backdated(noon(20), () => store.updateTask(PLANNER, reworked, { state: "in_progress", move: { cause: "reopened", causeRef: reworked, note: "more" } }));
    store.createIssue(HUMAN, { title: "Sort me", repoId: repoId.shop!, labels: [TRIAGE_LABEL] });
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function summary(params: string): Promise<InsightSummary & { by: Record<SummaryValue["key"], SummaryValue> }> {
  const res = await fetch(new URL(`api/insights/summary?${params}`, dashboard.url));
  expect(res.status).toBe(200);
  const read = (await res.json()) as InsightSummary;
  return { ...read, by: Object.fromEntries(read.measures.map((m) => [m.key, m])) as Record<SummaryValue["key"], SummaryValue> };
}

describe("the summary read", () => {
  test("seven measures in order, each with its value, its count and a point per bucket", async () => {
    const { measures, by, baseline } = await summary(`${PERIOD}&repo=shop&by=day`);
    expect(measures.map((m) => m.key)).toEqual(["firstCheckRate", "reopenRate", "closedTasks", "medianLeadMs", "tokensPerClosedIssue", "outputTokensPerRun", "waitingOnHuman"]);
    expect(by.firstCheckRate.period).toMatchObject({ value: 1, basis: TASKS });
    expect(by.reopenRate.period).toEqual({ value: null, basis: TASKS, interval: null });
    expect(by.reopenRate.series!.every((p) => p.value === null)).toBe(true);
    expect(by.closedTasks.period).toMatchObject({ value: TASKS, basis: TASKS });
    expect(by.medianLeadMs.period).toEqual({ value: 2 * HOUR_MS, basis: 1, interval: null });
    expect(by.tokensPerClosedIssue.period).toEqual({ value: 1010, basis: TASKS, interval: { low: 1010, high: 1010 } });
    expect(by.outputTokensPerRun.period).toMatchObject({ value: 10, basis: 2 * TASKS });
    expect(by.firstCheckRate.series!.map((p) => [p.from, p.value, p.basis])).toEqual([[dayBack(4), null, 0], [dayBack(3), 1, TASKS], [dayBack(2), null, 0]]);
    expect(by.closedTasks.series!.map((p) => p.value)).toEqual([0, TASKS, 0]);
    expect(baseline).toBeNull();
    expect(measures.every((m) => m.baseline === null && m.change === null)).toBe(true);
  });

  test("a reopen rate is a true zero only where the period holds a reopening", async () => {
    const { by } = await summary(`from=${dayBack(31)}&to=${dayBack(20)}&${PERIOD.replace("from", "p1_from").replace("to=", "p1_to=")}&repo=shop`);
    expect(by.reopenRate.period).toMatchObject({ value: 0, basis: TASKS });
    expect(by.reopenRate.baseline).toEqual({ value: null, basis: TASKS, interval: null });
    expect((await summary(`${PERIOD}&p1_from=${dayBack(31)}&p1_to=${dayBack(20)}&repo=shop`)).by.reopenRate.change).toEqual({ kind: "no_data" });
  });

  test("what waits on the user is the present whatever the period, with no series and no baseline", async () => {
    const { by } = await summary(`${PERIOD}&${BASELINE}`);
    expect(by.waitingOnHuman).toMatchObject({ period: { value: 2, interval: null }, series: null, baseline: null, change: { kind: "no_baseline" } });
    expect((await summary(`${PERIOD}&repo=lint`)).by.waitingOnHuman.period.value).toBe(0);
  });

  test("the run filters reach the two token measures alone", async () => {
    const { by } = await summary(`${PERIOD}&repo=shop&role=worker`);
    expect(by.outputTokensPerRun.period).toMatchObject({ value: 1000, basis: TASKS });
    expect(by.tokensPerClosedIssue.period.value).toBe(1000);
    expect(by.firstCheckRate.period.basis).toBe(TASKS);
    expect((await summary(`${PERIOD}&model_id=gpt`)).by.outputTokensPerRun.period).toEqual({ value: null, basis: 0, interval: null });
    expect((await summary(`${PERIOD}&effort=high`)).by.outputTokensPerRun.period.basis).toBe(0);
  });

  test("a clear change is called, a token one with no better or worse; overlapping intervals and too few rows call none", async () => {
    const { by, baseline } = await summary(`${PERIOD}&${BASELINE}&repo=shop&role=worker`);
    expect(baseline).toEqual({ from: dayBack(31), to: dayBack(29) });
    expect(by.firstCheckRate.change).toEqual({ kind: "change", amount: 100, scale: "points", direction: "up", word: "better" });
    expect(by.outputTokensPerRun).toMatchObject({ baseline: { value: 100, basis: TASKS }, change: { kind: "change", direction: "up", word: "more" } });
    expect(by.reopenRate.change).toEqual({ kind: "no_baseline" });
    expect(by.closedTasks.change).toEqual({ kind: "no_clear_difference" });
    expect(by.medianLeadMs.change).toEqual({ kind: "too_few", before: 0, after: 1 });
    expect((await summary(`${PERIOD}&${BASELINE}&repo=lint`)).by.firstCheckRate.change).toEqual({ kind: "too_few", before: 0, after: 1 });
  });

  test("Periods 3 and on each have their days, and each measure's value and change from the same Period 1", async () => {
    const read = await summary(`${PERIOD}&${BASELINE}&p3_from=${dayBack(3)}&p3_to=${dayBack(3)}&p4_from=${dayBack(1)}&p4_to=${dayBack(0)}&repo=shop&role=worker`);
    expect(read.later).toEqual([{ from: dayBack(3), to: dayBack(3) }, { from: dayBack(1), to: dayBack(0) }]);
    const { firstCheckRate, tokensPerClosedIssue, waitingOnHuman } = read.by;
    expect(firstCheckRate.later).toMatchObject([{ value: 1, basis: TASKS, change: { kind: "change", amount: 100, word: "better" } }, { value: null, basis: 0, change: { kind: "too_few", before: TASKS, after: 0 } }]);
    expect(tokensPerClosedIssue.later[0]).toMatchObject({ value: 1000, change: { kind: "change", word: "more" } });
    expect(tokensPerClosedIssue.amount!.later).toMatchObject([{ value: null, tally: { totals: [] } }, { value: null }]);
    expect(waitingOnHuman.later).toEqual([]);
    expect((await summary(`${PERIOD}&repo=shop`)).later).toEqual([]);
  });

  test("a baseline from before the record began is no baseline, and its days no zero", async () => {
    const early = await summary(`${PERIOD}&p1_from=${dayBack(90)}&p1_to=${dayBack(80)}`);
    expect(early.measures.every((m) => m.change?.kind === "no_baseline")).toBe(true);
    const { by } = await summary(`from=${dayBack(40)}&to=${dayBack(29)}&by=day`);
    expect(by.closedTasks.series!.at(0)!.value).toBeNull();
    expect(by.closedTasks.series!.at(-1)!.value).toBe(0);
    const compared = (await (await fetch(new URL(`api/insights/compare?${PERIOD}&p1_from=${dayBack(90)}&p1_to=${dayBack(80)}`, dashboard.url))).json()) as { measures: Array<{ periods: Array<{ change: { kind: string } | null }> }> };
    expect(compared.measures.every((m) => m.periods[1]!.change!.kind === "no_baseline")).toBe(true);
  });

  test("a bad period is refused, the baseline's by its own name", async () => {
    const res = await fetch(new URL("api/insights/summary?days=7&p1_from=2026-13-01&p1_to=2026-12-01", dashboard.url));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toContain("Period 1");
  });
});

describe("the Summary tab", () => {
  const TILE = "[data-kpi-tile]";
  const render = (steps: RenderStep[]): RenderedStep[] => {
    const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, path.join(import.meta.dir, "render-page.ts"), dashboard.url, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, TZ: "UTC" } });
    if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
    return JSON.parse(result.stdout) as RenderedStep[];
  };

  test("a tile's address opens the tab that explains it at its card, from Summary as from anywhere", () => {
    const rendered = render([
      { hash: `#/insights/summary?${PERIOD}&repo=shop`, texts: ["As of now, whatever the period"], selectors: [] },
      { hash: `#/insights/flow?${PERIOD}&repo=shop&section=lead-time`, texts: ["First task to pull request"], selectors: [] },
      { hash: `#/insights/summary?${PERIOD}&repo=shop`, texts: ["As of now, whatever the period"], selectors: [] },
      { hash: `#/insights/flow?${PERIOD}&repo=shop&section=waiting`, texts: ["Waiting on you"], selectors: [] },
    ]);
    expect(rendered[1]!.scrolledTo.at(-1)).toStartWith("Lead time per pull request");
    expect(rendered[3]!.scrolledTo.at(-1)).toStartWith("Waiting on you");
  });

  test("seven tiles in both modes, with the comparison under them only in Compare Periods", () => {
    const [single, compared] = render([
      { hash: `#/insights/summary?${PERIOD}&repo=shop&by=day`, texts: ["Waiting on you", "As of now, whatever the period"], selectors: [TILE, `${TILE} [data-sparkline]`, "[data-compare]"] },
      { hash: `#/insights/summary?${PERIOD}&${BASELINE}&repo=shop&role=worker&by=day&compare=1`, texts: ["Output tokens, both periods", "no baseline"], selectors: [TILE, `${TILE} [data-change]`, "[data-compare]", "[data-filters-ignored]"] },
    ]);
    expect(single!.found[TILE]).toHaveLength(7);
    expect(single!.found[TILE]![0]).toContain("on 12 tasks with a check run");
    expect(single!.found[TILE]![1]).toStartWith("Reopen rateNot measuredon 12 tasks with a check run");
    expect(single!.found[TILE]!.find((t) => t.startsWith("Median lead time"))).toContain("too few to compare");
    expect(single!.found[`${TILE} [data-sparkline]`]).toHaveLength(4);
    expect(single!.found["[data-compare]"] ?? []).toHaveLength(0);
    expect(compared!.found[TILE]).toHaveLength(7);
    const changes = compared!.found[`${TILE} [data-change]`]!;
    expect(changes[0]).toContain("+100 ppbetter");
    expect(changes[3]).toBe("too few to compare");
    expect(changes[5]).toContain("more");
    expect(compared!.found["[data-compare]"]!.length).toBeGreaterThan(0);
    expect(compared!.found["[data-filters-ignored]"]![0]).toContain("only the two token measures");
  });

  test("Compare Periods says which measures ignore the filters while one other than the intent is set", () => {
    const NOTE = "[data-compare] [data-filters-ignored]";
    const compared = (filters: string): RenderStep => ({ hash: `#/insights/summary?${PERIOD}&${BASELINE}&repo=shop&by=day&compare=1${filters}`, texts: ["Output tokens, both periods"], selectors: ["[data-compare]", NOTE] });
    const [byRole, unfiltered, byIntent] = render([compared("&role=worker"), compared(""), compared(`&intent=${FILTER_NONE}`)]);
    expect(byRole!.found[NOTE]).toEqual(["Closed tasks and the check pass rate ignore the role, vendor, family, model, model ID, effort and billing filters: a closed task or a check run has no one role, model, effort or billing."]);
    for (const step of [unfiltered!, byIntent!]) {
      expect(step.found["[data-compare]"]!.length).toBeGreaterThan(0);
      expect(step.found[NOTE] ?? []).toHaveLength(0);
    }
  });
});
