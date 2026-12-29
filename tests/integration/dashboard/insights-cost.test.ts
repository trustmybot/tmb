// The Cost section over `tmb dashboard`: which runs each figure takes from the record, which merged
// pull request a task's amount goes to, and a page of cards that stay about money in both measures.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { renderSteps } from "./api-fixtures.ts";
import type { InsightCost } from "../../../src/dashboard/answers/index.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const COMMIT = "a".repeat(40);
const NOW = Date.now();
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const prUrl = (n: number) => `https://github.com/acme/shop/pull/${n}`;

let scratch: string;
let dashboard: RunningDashboard;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insight-cost-")));
  gitRepo(scratch, { "README.md": "cost\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  const amounts: [id: string, low: number][] = [];
  try {
    const issueId = store.createIssue(PLANNER, { title: "Charts", labels: ["area/web"] });
    const featureId = store.createFeature(PLANNER, { name: "feat/charts", baseBranch: "main", baseCommit: COMMIT });
    const task = (title: string) => store.backdated(hoursAgo(100), () => store.appendTask(PLANNER, { issueId, featureId, title, state: "in_progress", kind: "code" }));
    const run = (role: string, hours: number, low: number | null, taskId?: string, model = "opus") => {
      const actor: Actor = { kind: "agent", role, host: "claude-code" };
      const id = store.appendRun(actor, { role, startedAt: hoursAgo(hours), ...(taskId === undefined ? { featureId } : { taskId }) });
      const cost = [{ model, inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 800_000, cacheWriteTokens: 0 }];
      store.endRun(actor, id, { endedAt: hoursAgo(hours - 1), outcome: "finished", model, cost, usage: { usageSource: "transcript", toolCalls: 1 } });
      if (low !== null) amounts.push([id, low]);
      return id;
    };
    const move = (id: string, hours: number, state: string, cause: "folded" | "reopened") => store.backdated(hoursAgo(hours), () => store.updateTask(PLANNER, id, { state, ...(state === "done" ? { commitSha: "d".repeat(40) } : {}), move: { cause, causeRef: cause === "reopened" ? id : null, note: "more" } }));
    const merge = (n: number, openedHours: number, mergedHours: number) => {
      store.backdated(hoursAgo(openedHours), () => store.updateFeature(PLANNER, featureId, { state: "pr_open", prUrl: prUrl(n), prHeadCommit: COMMIT }));
      store.backdated(hoursAgo(mergedHours), () => store.updateFeature(PLANNER, featureId, { state: "merged" }));
    };

    const reworked = task("Reworked");
    run("worker", 90, 1, reworked);
    move(reworked, 88, "done", "folded");
    move(reworked, 86, "in_progress", "reopened");
    run("worker", 85, 3, reworked);
    move(reworked, 83, "done", "folded");

    const failed = task("Failed its review");
    run("worker", 90, 2, failed);
    const review = run("reviewer", 82, 0.5, undefined, "sonnet");
    store.backdated(hoursAgo(81), () => store.appendReview({ kind: "agent", role: "reviewer", host: "claude-code" }, { taskId: failed, commitSha: COMMIT, verdict: "fail", runId: review }));
    run("worker", 80, null, failed);

    run("reviewer", 79, 5);
    // Linked by its commit alone, its commits hold none of the branch's tasks, so it carries none.
    const syncer: Actor = { kind: "tmb", source: "syncer" };
    const linked = store.backdated(hoursAgo(82), () => store.mirror.createMirrored(syncer, "pull_request", { repo_id: store.mirror.repoId(syncer, "."), url: prUrl(9), state: "merged", head_commit: COMMIT, feature_id: featureId, link_source: "commit", remote: "github.com/acme/shop", remote_id: "PR_9" }));
    store.pullRequestCommits.recordCommits(syncer, linked, [COMMIT], false);
    merge(1, 78, 77);
  } finally {
    store.close();
  }
  const db = new Database(projectDbPath(scratch));
  for (const [id, low] of amounts) {
    const model = (db.query("SELECT model FROM runs WHERE id = ?").get(id) as { model: string }).model;
    db.run("UPDATE runs SET amount = ? WHERE id = ?", [JSON.stringify({ lines: [{ model, day: hoursAgo(90).slice(0, 10), currency: "USD", low, high: low, prices: [1] }], missing: [] }), id]);
  }
  db.close();
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read(query = ""): Promise<InsightCost> {
  const res = await fetch(new URL(`api/insights/cost${query}`, dashboard.url));
  expect(res.status).toBe(200);
  return (await res.json()) as InsightCost;
}

describe("the read", () => {
  test("a model's cost is over every kind of token of its priced runs", async () => {
    const { models, amount } = await read();
    expect(amount).toMatchObject({ runs: 6, priced: 5 });
    expect(models.map(({ model, perMillion }) => [model, perMillion])).toEqual([["opus", 2.75], ["sonnet", 0.5]]);
  });

  test("a task's own runs are those on it and the reviews of it, not the reviews of its branch", async () => {
    const { tasks } = await read();
    expect(tasks.amount).toMatchObject({ runs: 5, priced: 4 });
    expect(tasks).toMatchObject({ notPriced: 1, tasks: [{ title: "Reworked", runs: 2, totalTokens: 2_000_000 }] });
    expect(tasks.groups.area.map(({ name, amount }) => [name, amount.median, amount.notMeasured])).toEqual([["area/web", 4, 1]]);
  });

  test("rework starts at a task's first way back after a close, or its first failed review", async () => {
    const { rework } = await read();
    expect(rework).toMatchObject({ withoutTask: 1, firstAttempt: { amount: { runs: 3, priced: 3, totals: [{ low: 3.5 }] } }, rework: { amount: { runs: 2, priced: 1, totals: [{ low: 3 }] } } });
  });

  test("a merged pull request carries the tasks done by its merge", async () => {
    const { pullRequests } = await read();
    expect(pullRequests).toMatchObject({ withoutRuns: 0, amount: { count: 1, median: 4 }, pullRequests: [{ url: prUrl(1), name: prUrl(1), tasks: 1 }] });
  });

  test("the model filter and the period narrow every figure", async () => {
    const sonnet = await read("?model_id=sonnet");
    expect(sonnet.models.map(({ model }) => model)).toEqual(["sonnet"]);
    expect(sonnet.tasks.amount).toMatchObject({ runs: 1, priced: 1 });
    expect(sonnet.roles.roles.map(({ role }) => role)).toEqual(["reviewer"]);
    const before = await read("?from=2020-01-01&to=2020-01-02");
    expect(before).toMatchObject({ amount: { runs: 0 }, models: [], pullRequests: { pullRequests: [], withoutRuns: 0 } });
  });
});

function render(steps: RenderStep[]): RenderedStep[] {
  return renderSteps(dashboard.url, steps, ["[]"]);
}

describe("the section", () => {
  const CARDS = "[data-insights-card]";
  const COVERAGE = "[data-amount-coverage]";
  const GROUPING = '[aria-label="Group tasks by"] [aria-checked="true"]';

  test("its seven cards are the same in Tokens and in Amount, each saying how many runs it covers", () => {
    const [tokens, amount] = render(["", "?measure=amount"].map((query) => ({ hash: `#/insights/cost${query}`, texts: ["Cost per million tokens", "Tokens per week"], selectors: [CARDS, COVERAGE] })));
    expect(tokens!.found[CARDS]).toHaveLength(7);
    expect(tokens!.found[COVERAGE]).toHaveLength(7);
    for (const words of tokens!.found[COVERAGE]!) expect(words).toMatch(/\d+ of \d+ runs? priced/);
    expect(amount!.found).toEqual(tokens!.found);
  });

  test("the grouping of the amount per task is a switch in its card, kept in the address", () => {
    const [first, area] = render([
      { hash: "#/insights/cost", texts: ["Amount per task"], selectors: [GROUPING] },
      { hash: "#/insights/cost", texts: ["by area label"], press: ['[aria-label="Group tasks by"] button:nth-of-type(2)'], selectors: [GROUPING] },
    ]);
    expect(first!.found[GROUPING]).toEqual(["Type"]);
    expect(area!.found[GROUPING]).toEqual(["Area"]);
    expect(area!.hash).toBe("#/insights/cost?cost_by=area");
  });

  test("with nothing priced a card says so and draws no chart", () => {
    const [none] = render([{ hash: "#/insights/cost?model_id=none-such", texts: ["No data"], selectors: [`${CARDS} [data-bar]`, `${CARDS} [data-shape]`] }]);
    expect(Object.values(none!.found)).toEqual([[], []]);
  });
});
