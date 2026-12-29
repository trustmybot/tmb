// The Quality section's tasks with the most worker runs and why reviews fail, run as
// `tmb dashboard` over a workspace of two repos: the ranks, what each card rests on, the period, the
// repo and the run filters, and both cards in words on the page, each bar with its name and number.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { InsightQuality } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { readApi } from "./api-fixtures.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const DAY_MS = 86_400_000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY_MS).toISOString();
const TWICE_RUN = 10;

let scratch: string;
let dashboard: RunningDashboard;
const ids = {} as { most: string; lint: string };

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-rework-")));
  for (const repo of ["shop", "lint"]) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, lint: { base_branch: "main" } });
    const repoIds = { shop: store.registerRepo(HUMAN, "shop"), lint: store.registerRepo(HUMAN, "lint") };
    const task = (title: string, { repo = "shop", labels = [], featureId }: { repo?: "shop" | "lint"; labels?: string[]; featureId?: string } = {}) =>
      store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title, repoId: repoIds[repo], labels }), title, state: "in_progress", kind: "code", repo, baseCommit: COMMIT, ...(featureId === undefined ? {} : { featureId }) });
    const run = (role: "worker" | "reviewer", days: number, { model = "opus", ...of }: { taskId?: string; featureId?: string; model?: string; effort?: string }) => {
      const actor: Actor = { kind: "agent", role, host: "claude-code" };
      const id = store.appendRun(actor, { role, startedAt: ago(days), ...of });
      store.endRun(actor, id, { endedAt: ago(days), outcome: "finished", model });
      return id;
    };

    ids.most = task("Most runs");
    for (let i = 0; i < 4; i++) run("worker", 2, { taskId: ids.most, effort: i < 3 ? "high" : "low" });
    run("worker", 20, { taskId: ids.most });
    run("reviewer", 2, { taskId: ids.most });
    for (let i = 0; i < TWICE_RUN; i++) {
      const id = task(`Twice ${i}`);
      run("worker", 2, { taskId: id });
      run("worker", 1, { taskId: id });
    }
    const once = task("Once");
    run("worker", 2, { taskId: once });
    run("reviewer", 2, { taskId: once });
    const earlier = task("Rerun long after");
    run("worker", 20, { taskId: earlier });
    run("worker", 2, { taskId: earlier });
    ids.lint = task("Lint twice", { repo: "lint" });
    run("worker", 2, { taskId: ids.lint });
    run("worker", 2, { taskId: ids.lint });

    let pulls = 0;
    const branch = (name: string, issueLabels: string[][], repo: "shop" | "lint" = "shop") => {
      const featureId = store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit: COMMIT, repo });
      issueLabels.forEach((labels, i) => task(`${name} ${i}`, { repo, labels, featureId }));
      pulls += 1;
      store.updateFeature(PLANNER, featureId, { state: "pr_open", prUrl: `https://github.com/o/${repo}/pull/${pulls}`, prHeadCommit: COMMIT });
      return featureId;
    };
    const review = (of: { featureId?: string; taskId?: string }, verdict: string, blocking: number, { days = 2, model = "opus", notes = 0 } = {}) => {
      const reviewer: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
      const findings = [...Array.from({ length: blocking }, (_, i) => ({ text: `area/none defect ${i}`, blocking: true })), ...Array.from({ length: notes }, (_, i) => ({ text: `note ${i}`, blocking: false }))];
      return store.backdated(ago(days), () => store.appendReview(reviewer, { ...of, commitSha: COMMIT, verdict, findings, runId: run("reviewer", days, { ...of, model }) }));
    };
    const engine = branch("feat/engine", [["area/engine"], ["area/engine", "size/large"]]);
    review({ featureId: engine }, "fail", 3, { notes: 5 });
    review({ featureId: engine }, "fail", 1, { model: "sonnet" });
    review({ featureId: engine }, "fail", 9, { days: 20 });
    const passed = review({ featureId: engine }, "pass", 0, { notes: 2 });
    store.backdated(ago(1), () => store.appendReview({ kind: "tmb", source: "lifecycle" }, { featureId: engine, commitSha: COMMIT, verdict: "pass", carriedFrom: passed }));
    const wide = branch("feat/wide", [["area/engine"], ["area/dashboard"]]);
    review({ featureId: wide }, "fail", 2);
    const unopened = store.createFeature(PLANNER, { name: "feat/unopened", baseBranch: "main", baseCommit: COMMIT, repo: "shop" });
    review({ featureId: unopened }, "fail", 4);
    const bare = branch("feat/bare", [["size/small"], []], "lint");
    review({ featureId: bare }, "fail", 2);
    review({ featureId: bare }, "fail", 0, { notes: 1 });
    review({ taskId: once }, "fail", 7);
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function quality(params = "days=7"): Promise<InsightQuality> {
  return readApi<InsightQuality>(new URL(`api/insights/quality?${params}`, dashboard.url));
}

describe("the tasks with the most worker runs", () => {
  test("most first and cut to the first ten, a task with one run left out and reviewer runs not counted", async () => {
    const { rerunTasks } = await quality();
    expect(rerunTasks).toMatchObject({ rerun: TWICE_RUN + 2, withRuns: TWICE_RUN + 4, tasks: { more: 2 } });
    expect(rerunTasks.tasks.rows).toHaveLength(10);
    expect(rerunTasks.tasks.rows.slice(0, 3)).toEqual([
      { id: ids.most, title: "Most runs", runs: 4 },
      { id: ids.lint, title: "Lint twice", runs: 2 },
      { id: expect.any(String), title: "Twice 0", runs: 2 },
    ]);
  });

  test("it follows the period, the repo and the model settings, and ignores the role", async () => {
    expect((await quality("days=30")).rerunTasks.tasks.rows[0]).toMatchObject({ title: "Most runs", runs: 5 });
    expect((await quality("days=7&repo=lint")).rerunTasks).toEqual({ tasks: { rows: [{ id: ids.lint, title: "Lint twice", runs: 2 }], more: 0 }, rerun: 1, withRuns: 1 });
    expect((await quality("days=7&effort=high")).rerunTasks).toEqual({ tasks: { rows: [{ id: ids.most, title: "Most runs", runs: 3 }], more: 0 }, rerun: 1, withRuns: 1 });
    expect((await quality("days=7&role=reviewer")).rerunTasks).toEqual((await quality()).rerunTasks);
  });
});

describe("why reviews fail", () => {
  test("blocking findings alone count, by the area labels of the issues of the pull request's tasks, under each area of one in several, and a review in no pull request apart", async () => {
    expect((await quality()).reviewFailures).toEqual({
      reviews: 6,
      failed: 5,
      findings: 8,
      areas: [
        { area: "area/engine", findings: 6, reviews: 3 },
        { area: "area/dashboard", findings: 2, reviews: 1 },
        { area: null, findings: 2, reviews: 1 },
      ],
      severalAreas: 1,
      withoutBlocking: 1,
      notInPullRequest: 1,
    });
  });

  test("it follows the period, the repo and the reviewer's run filters", async () => {
    expect((await quality("days=30")).reviewFailures).toMatchObject({ failed: 6, findings: 17 });
    expect((await quality("days=7&repo=lint")).reviewFailures).toMatchObject({ reviews: 2, failed: 2, areas: [{ area: null, findings: 2, reviews: 1 }], severalAreas: 0 });
    expect((await quality("days=7&model_id=sonnet")).reviewFailures).toMatchObject({ reviews: 1, failed: 1, areas: [{ area: "area/engine", findings: 1, reviews: 1 }] });
  });
});

test("the page draws both cards after the rework cards, each bar with its name and number, a task's name a link, and a table view", () => {
  const RERUN = '[data-insights-card="rerun-tasks"]';
  const FAILURES = '[data-insights-card="review-failures"]';
  const steps: RenderStep[] = [
    { hash: "#/insights/quality?days=7&role=reviewer", texts: ["Tasks with the most runs", "Why reviews fail"], selectors: ["[data-insights-card] h3", RERUN, `${RERUN} [data-item]`, `${RERUN} a[href="#/tasks/${ids.most}"]`, `${RERUN} button`, FAILURES, `${FAILURES} [data-item]`, `${FAILURES} button`] },
  ];
  const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, path.join(import.meta.dir, "render-page.ts"), dashboard.url, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
  const { found } = (JSON.parse(result.stdout) as RenderedStep[])[0]!;
  const titles = found["[data-insights-card] h3"]!;
  expect(titles.slice(titles.indexOf("Runs and tokens per task") + 1).slice(0, 2)).toEqual(["Tasks with the most runs", "Why reviews fail"]);
  expect(found[`${RERUN} [data-item]`]![0]).toBe("Most runs4 runs");
  expect(found[`${RERUN} a[href="#/tasks/${ids.most}"]`]).toEqual(["Most runs"]);
  for (const words of ["On 12 tasks with more than one run, of 14 tasks with a worker run", "and 2 more tasks", "The role filter does not apply here: only worker runs are counted."]) expect(found[RERUN]![0]).toContain(words);
  expect(found[`${FAILURES} [data-item]`]![0]).toBe("area/engineblocking 6on 3 failed reviews, too few to compare");
  for (const words of ["On 5 failed reviews, too few to compare, of 6 pull request reviews", "1 failed review with no blocking finding", "1 review of work not in a pull request yet, left out", "The record stores no category for a finding"]) expect(found[FAILURES]![0]).toContain(words);
  for (const card of [RERUN, FAILURES]) expect(found[`${card} button`]!.join(" ")).toContain("View as table Download CSV");
});
