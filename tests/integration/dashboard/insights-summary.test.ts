// The Insights page's Summary tab, run as `tmb dashboard` over a workspace of two repos: a link to a card from it,
// and its comparison of periods. insights-signals.test.ts covers its signals.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { InsightCompare } from "../../../src/dashboard/answers/insights.ts";
import { FILTER_NONE, TRIAGE_LABEL } from "../../../src/dashboard/record/index.ts";
import { COMPARE_MEASURES } from "../../../src/dashboard/record/insights.ts";
import { type Actor, openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import { readApi } from "./api-fixtures.ts";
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

type Compared = { message?: string; measures: Array<{ periods: Array<{ change: { kind: string } | null }> }> };
const compared = (query: string) => fetch(new URL(`api/insights/compare?${query}`, dashboard.url));

describe("the compare read", () => {
  test("a baseline from before the record began is no baseline", async () => {
    const read = (await (await compared(`${PERIOD}&p1_from=${dayBack(90)}&p1_to=${dayBack(80)}`)).json()) as Compared;
    expect(read.measures.every((m) => m.periods[1]!.change!.kind === "no_baseline")).toBe(true);
  });

  test("a bad period is refused, the baseline's by its own name", async () => {
    const res = await compared("days=7&p1_from=2026-13-01&p1_to=2026-12-01");
    expect(res.status).toBe(400);
    expect(((await res.json()) as Compared).message).toContain("Period 1");
  });
});

describe("the compare read on an empty record", () => {
  let folder: string;
  let empty: RunningDashboard;

  beforeAll(async () => {
    folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-empty-")));
    gitRepo(folder, { "README.md": "empty\n" });
    const opened = openProjectStore(folder, { create: true });
    if (!opened.ok) throw opened.error;
    opened.store.close();
    empty = await spawnDashboard(folder);
  }, 60_000);

  afterAll(() => {
    empty?.process.kill("SIGTERM");
    rmSync(folder, { recursive: true, force: true });
  });

  /** The measures that count rows, whose value over no rows is a true zero; any other has no value then. */
  const ROW_COUNTS = ["agentRuns", "closedTasks"];

  test.each([
    ["two periods", "p1_days=30&days=7", 2],
    ["three periods", "p1_days=30&days=7&p3_days=90", 3],
    ["All time as Period 1", "p1_days=all&days=7", 2],
    ["All time as Period 2", "p1_days=7&days=all", 2],
    ["All time as Period 3", "p1_days=30&days=7&p3_days=all", 3],
  ])("%s: every measure of every period has nothing to measure and no change", async (_, query, count) => {
    const read = await readApi<InsightCompare>(new URL(`api/insights/compare?${query}`, empty.url));
    expect(read.heldFrom).toBeNull();
    expect(read.periods).toHaveLength(count);
    for (const period of read.periods) {
      expect(period).toMatchObject({ hasData: false, runs: 0, notMeasured: 0, conversations: 0, conversationsNotMeasured: 0, amount: { totals: [] } });
      expect(period.buckets.length).toBeGreaterThan(0);
      for (const bucket of period.buckets) expect(bucket).toMatchObject({ outputTokens: null, runs: null, conversations: null, amount: null });
    }
    expect(read.measures.map(({ key }) => key)).toEqual(COMPARE_MEASURES.map(({ key }) => key));
    for (const { key, periods } of read.measures) {
      expect([key, periods.map(({ value, basis, interval, change }) => ({ value, basis, interval, change }))]).toEqual([
        key,
        Array.from({ length: count }, (_, place) => ({ value: ROW_COUNTS.includes(key) ? 0 : null, basis: 0, interval: null, change: place === 0 ? null : { kind: "no_baseline" } })),
      ]);
    }
  });
});

describe("the Summary tab", () => {
  const render = (steps: RenderStep[]): RenderedStep[] => {
    const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, path.join(import.meta.dir, "render-page.ts"), dashboard.url, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, TZ: "UTC" } });
    if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
    return JSON.parse(result.stdout) as RenderedStep[];
  };

  test("a key figure's address opens the tab that explains it at its card, from Summary as from anywhere", () => {
    const rendered = render([
      { hash: `#/insights/summary?${PERIOD}&repo=shop`, texts: ["on you, as of now"], selectors: [] },
      { hash: `#/insights/flow?${PERIOD}&repo=shop&section=lead-time`, texts: ["First task to pull request"], selectors: [] },
      { hash: `#/insights/summary?${PERIOD}&repo=shop`, texts: ["on you, as of now"], selectors: [] },
      { hash: `#/insights/flow?${PERIOD}&repo=shop&section=waiting`, texts: ["Waiting on you"], selectors: [] },
    ]);
    expect(rendered[1]!.scrolledTo.at(-1)).toStartWith("Lead time per pull request");
    expect(rendered[3]!.scrolledTo.at(-1)).toStartWith("Waiting on you");
  });

  test("the comparison stands under the signals only in Compare Periods", () => {
    const at = `#/insights/summary?${PERIOD}&${BASELINE}&repo=shop`;
    const [single, both] = render([
      { hash: at, texts: ["on you, as of now"], selectors: ["[data-signal]", "[data-compare]"] },
      { hash: `${at}&compare=1`, texts: ["on you, as of now", "Output tokens, both periods"], selectors: ["[data-signal]", "[data-compare]"] },
    ]);
    expect(single!.found).toMatchObject({ "[data-signal]": { length: 6 }, "[data-compare]": [] });
    expect(both!.found["[data-signal]"]).toHaveLength(6);
    expect(both!.found["[data-compare]"]!.length).toBeGreaterThan(0);
  });

  test("Compare Periods says which measures ignore the filters while one other than the intent is set", () => {
    const NOTE = "[data-compare] [data-filters-ignored]";
    const comparedWith = (filters: string): RenderStep => ({ hash: `#/insights/summary?${PERIOD}&${BASELINE}&repo=shop&compare=1${filters}`, texts: ["Output tokens, both periods"], selectors: ["[data-compare]", NOTE] });
    const [byRole, unfiltered, byIntent] = render([comparedWith("&role=worker"), comparedWith(""), comparedWith(`&intent=${FILTER_NONE}`)]);
    expect(byRole!.found[NOTE]).toEqual(["Closed tasks and the check pass rate ignore the role, vendor, family, model, model ID, effort and billing filters: a closed task or a check run has no one role, model, effort or billing."]);
    for (const step of [unfiltered!, byIntent!]) {
      expect(step.found["[data-compare]"]!.length).toBeGreaterThan(0);
      expect(step.found[NOTE] ?? []).toHaveLength(0);
    }
  });
});
