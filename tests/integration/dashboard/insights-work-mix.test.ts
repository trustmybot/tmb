// The Work mix tab over `tmb dashboard`: GET /api/insights/work-mix reaches a run's issue through its
// task, counts a review of a whole branch apart, and follows the period and the filters; and the tab
// shows its charts, the label group the address names, and the way from a tile to an issue.
import { unpriced } from "../../unit/dashboard/usage-amounts.ts";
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
import type { InsightCost, InsightExplore, InsightTokens, InsightWorkMix } from "../../../src/dashboard/answers/index.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const HOUR_MS = 3_600_000;
const NOW = Date.now();
const hoursAgo = (hours: number) => new Date(NOW - hours * HOUR_MS).toISOString();

let scratch: string;
let dashboard: RunningDashboard;
const made = {} as { charts: string; crash: string; loose: string };

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-work-mix-")));
  gitRepo(scratch, { "README.md": "work mix\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    made.charts = store.createIssue(PLANNER, { title: "Charts", type: "feature", labels: ["area/dashboard", "theme/tech-debt"] });
    made.crash = store.createIssue(PLANNER, { title: "Crash", type: "bug", labels: ["area/engine", "area/dashboard"] });
    made.loose = store.createIssue(PLANNER, { title: "Loose end" });
    const feature = store.createFeature(PLANNER, { name: "charts", baseBranch: "main", baseCommit: COMMIT });
    const taskOf = (issueId: string, featureId?: string) => store.appendTask(PLANNER, { issueId, title: "Task", state: "in_progress", kind: "code", ...(featureId ? { featureId } : {}) });
    const run = (actor: Actor, role: string, of: { taskId?: string; featureId?: string }, hours: number, output: number | null) => {
      const id = store.appendRun(actor, { role, startedAt: hoursAgo(hours), ...of });
      const cost = output === null ? null : [{ model: "opus", inputTokens: 1, outputTokens: output, cacheReadTokens: 100, cacheWriteTokens: 0 }];
      store.endRun(actor, id, { endedAt: hoursAgo(hours - 1), outcome: "finished", cost, usage: { usageSource: "transcript", toolCalls: 1 } });
    };
    const charts = taskOf(made.charts, feature);
    run(WORKER, "worker", { taskId: charts }, 30, 600);
    run(REVIEWER, "reviewer", { taskId: charts }, 28, 100);
    run(WORKER, "worker", { taskId: taskOf(made.crash, feature) }, 26, 200);
    run(WORKER, "worker", { taskId: taskOf(made.loose) }, 24, null);
    run(REVIEWER, "reviewer", { featureId: feature }, 22, 100);
    run(WORKER, "worker", { taskId: charts }, 24 * 40, 5000);
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read(query = ""): Promise<InsightWorkMix> {
  const res = await fetch(new URL(`api/insights/work-mix${query}`, dashboard.url));
  expect(res.status).toBe(200);
  return (await res.json()) as InsightWorkMix;
}

const tokensBy = (groups: Array<{ name: string | null; outputTokens: number | null }>) => Object.fromEntries(groups.map((g) => [g.name ?? "none", g.outputTokens]));

describe("the read", () => {
  test("tokens and time by area, type and issue, no label and not measured kept as such", async () => {
    const mix = await read();
    expect(mix).toMatchObject({ minSample: 10, labelGroup: "area", labelGroups: ["area", "theme"], coverage: { labelled: 3, withArea: 3, typed: 3 }, counted: { severalLabels: 1 } });
    expect(tokensBy(mix.labels)).toEqual({ "area/dashboard": 900, "area/engine": 200, none: null });
    expect(tokensBy(mix.types)).toEqual({ feature: 700, bug: 200, none: null });
    expect(mix.taskRuns).toMatchObject({ runs: 4, notMeasured: 1, issues: 3, outputTokens: 900, totalTokens: 1203, durationMs: 4 * HOUR_MS });
    expect(mix.issues.map((issue) => [issue.id, issue.outputTokens])).toEqual([[made.charts, 700], [made.crash, 200], [made.loose, null]]);
    expect(mix.areaByType.cells).toHaveLength(4);
  });

  test("a type held in two cases counts once in the work mix, the pivot and the cost, as most issues spell it and as the capitalised of a tie", async () => {
    const db = new Database(projectDbPath(scratch));
    const setType = (type: string | null, id: string) => db.run("UPDATE issues SET type = ? WHERE id = ?", [type, id]);
    const readOf = async <T>(route: string) => (await (await fetch(new URL(`api/insights/${route}`, dashboard.url))).json()) as T;
    const typesRead = async () => {
      const [mix, pivot, cost] = [await read(), await readOf<InsightExplore>("explore?pivot_measure=runs&pivot_group=type"), await readOf<InsightCost>("cost")];
      return { mix: tokensBy(mix.types), cells: mix.areaByType.cells.filter(({ area }) => area === "area/dashboard").map(({ type, runs }) => [type, runs]), pivot: pivot.groups.filter((type) => type !== null), cost: cost.tasks.groups.type.map(({ name }) => name).filter((name) => name !== null) };
    };
    try {
      setType("Feature", made.crash);
      expect(await typesRead()).toEqual({ mix: { Feature: 900, none: null }, cells: [["Feature", 3]], pivot: ["Feature"], cost: ["Feature"] });
      setType("feature", made.loose);
      expect(await typesRead()).toEqual({ mix: { feature: 900 }, cells: [["feature", 3]], pivot: ["feature"], cost: ["feature"] });
      expect(db.query("SELECT type FROM issues WHERE id = ?").get(made.crash)).toEqual({ type: "Feature" });
    } finally {
      setType("bug", made.crash);
      setType(null, made.loose);
      db.close();
    }
  });

  test("a review of the whole branch is counted apart, with the issues of the work it judged, and says it is in no pull request yet", async () => {
    expect((await read()).pullRequestReviews).toMatchObject({ notInPullRequest: 1, runs: 1, issues: 2, outputTokens: 100, share: 0.1 });
  });

  test("the label group, the period and the role filter each narrow it, the slots staying", async () => {
    expect(tokensBy((await read("?label_group=theme")).labels)).toEqual({ "theme/tech-debt": 700, none: 200 });
    expect(tokensBy((await read("?label_group=nowhere")).labels)).toEqual({ none: 900 });
    expect(tokensBy((await read("?days=90")).labels)).toMatchObject({ "area/dashboard": 5900 });
    const reviews = await read("?role=reviewer");
    expect(tokensBy(reviews.labels)).toEqual({ "area/dashboard": 100 });
    expect((await read("?role=worker")).pullRequestReviews.runs).toBe(0);
    expect((await read("?days=30&model_id=none-such")).taskRuns.runs).toBe(0);
    const slots = new Map((await read()).labels.map((l) => [l.name, l.slot]));
    for (const label of reviews.labels) expect(label.slot).toBe(slots.get(label.name)!);
    expect((await fetch(new URL("api/insights/work-mix?days=5", dashboard.url))).status).toBe(400);
  });
});

function render(steps: RenderStep[]): RenderedStep[] {
  return renderSteps(dashboard.url, steps, ["[]"]);
}

test("the tab: tiles by area, bars by type, area by type and the issues that used the most, each issue a link; the address picks the group", () => {
  const CHOSEN = '[aria-label="Tokens by label group"] [aria-checked="true"]';
  const LINK = `[data-insights-card="top-issues"] a[href="#/issues/${made.charts}"]`;
  const [area, theme] = render([
    { hash: "#/insights/work-mix", texts: ["3 with an area label", "3 with a type", "These 2 issues hold"], selectors: [CHOSEN, LINK] },
    { hash: "#/insights/work-mix?label_group=theme&role=worker", texts: ["1 with a theme label"], selectors: [CHOSEN] },
  ]);
  expect(area!.found[CHOSEN]).toEqual(["Area"]);
  expect(area!.found[LINK]).toHaveLength(1);
  const labels = area!.labels.join("\n");
  for (const words of ["dashboard: 900, 90% of all run tokens, 3 runs on 2 issues, too few to compare", "Feature: 700", "dashboard, Feature: 700 output tokens", "pull request review: 100"]) expect(labels).toContain(words);
  expect(area!.text).toContain("1 of those reviews judged work not in a pull request yet.");
  expect(theme!.found[CHOSEN]).toEqual(["Theme"]);
  expect(theme!.labels.join("\n")).toContain("tech-debt: 600");
  expect(theme!.reads.some((url) => url.includes("/api/insights/work-mix?") && url.includes("role=worker&label_group=theme"))).toBe(true);
});

test("the tab: output tokens over time stacked by role, each role's share beside its name, from the tokens read", async () => {
  const tokens = (await (await fetch(new URL("api/insights/tokens?by=week", dashboard.url))).json()) as InsightTokens;
  expect(tokens.roles).toEqual([
    { role: "worker", slot: 1, runs: 2, sessions: 0, outputTokens: 800, share: 0.8, amount: unpriced(2), amountShare: null },
    { role: "reviewer", slot: 0, runs: 2, sessions: 0, outputTokens: 200, share: 0.2, amount: unpriced(2), amountShare: null },
  ]);
  const inBuckets = tokens.buckets.flatMap((bucket) => bucket.roles);
  expect(inBuckets.reduce((sum, held) => sum + held.outputTokens, 0)).toBe(1000);
  const CARD = '[data-insights-card="role-tokens"]';
  const [week, reviews] = render([
    { hash: "#/insights/work-mix?by=week", texts: ["Output tokens per week, stacked by role", "200, 20%"], selectors: [`${CARD} [aria-label="Legend"] li`] },
    { hash: "#/insights/work-mix?by=day&role=reviewer", texts: ["Output tokens per day, stacked by role", "200, 100%"], selectors: [`${CARD} [aria-label="Legend"] li`] },
  ]);
  expect(week!.found[`${CARD} [aria-label="Legend"] li`]).toEqual(["worker800, 80%", "reviewer200, 20%"]);
  expect(reviews!.found[`${CARD} [aria-label="Legend"] li`]).toEqual(["reviewer200, 100%"]);
});
