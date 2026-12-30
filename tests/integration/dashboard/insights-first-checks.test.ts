// The first check runs and the rework of the Quality tab over `tmb dashboard`: GET /api/insights/quality rates
// tasks and pull requests apart, and the tab draws them with their intervals in words.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { readApi, renderSteps } from "./api-fixtures.ts";
import type { InsightQuality } from "../../../src/dashboard/answers/index.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const NOW = Date.now();
const ago = (days: number, minutes = 0) => new Date(NOW - days * DAY_MS + minutes * MINUTE_MS).toISOString();
const PER_PERIOD = 12;

let scratch: string;
let dashboard: RunningDashboard;
const ids = {} as { reworked: string; branch: string };

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-first-checks-")));
  gitRepo(scratch, { "README.md": "first checks\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const task = (title: string, featureId?: string) =>
      store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title }), title, state: "in_progress", kind: "code", baseCommit: COMMIT, ...(featureId === undefined ? {} : { featureId }) });
    const run = (days: number, of: { taskId?: string; featureId?: string; output: number; minutes: number; role?: "worker" | "reviewer"; host?: string; effort?: string }) => {
      const actor: Actor = { kind: "agent", role: of.role ?? "worker", host: of.host ?? "claude-code" } as Actor;
      const { taskId, featureId, effort } = of;
      const id = store.appendRun(actor, { role: of.role ?? "worker", startedAt: ago(days), ...(taskId ? { taskId } : {}), ...(featureId ? { featureId } : {}), ...(effort ? { effort } : {}) });
      store.endRun(actor, id, { endedAt: ago(days, of.minutes), outcome: "finished", model: of.host === "codex" ? "gpt-6" : "opus", cost: [{ model: "opus", inputTokens: 1, outputTokens: of.output, cacheReadTokens: 0, cacheWriteTokens: 0 }], usage: { usageSource: "transcript", toolCalls: 1 } });
    };
    const check = (taskId: string, days: number, result: "passed" | "failed", minutes = 0) => store.endCheckRun(WORKER, store.appendCheckRun(WORKER, { taskId, commitSha: COMMIT, startedAt: ago(days, minutes) }), { result, commands: [{ command: "bun test", status: result, exitCode: result === "passed" ? 0 : 1, outputTail: "" }] });

    // Eight days ago no task passes its first check, on 1,000 tokens in 30 minutes; three days ago all do, on 100 tokens in 5.
    for (let i = 0; i < PER_PERIOD; i++) {
      const before = task(`Old ${i}`);
      run(8, { taskId: before, output: 1000 + i, minutes: 30 });
      check(before, 8, "failed");
      check(before, 8, "passed", 1);
      const after = task(`New ${i}`);
      run(3, { taskId: after, output: 100 + i, minutes: 5, host: i === 0 ? "codex" : "claude-code", ...(i < 2 ? { effort: "high" } : {}) });
      check(after, 3, "passed");
      if (i === 0) {
        ids.reworked = after;
        store.backdated(ago(2), () => store.updateTask(PLANNER, after, { state: "done", move: { cause: "checks_passed", causeRef: null } }));
        store.backdated(ago(2, 1), () => store.updateTask(PLANNER, after, { state: "in_progress", move: { cause: "reopened", causeRef: after, note: "more" } }));
        run(2, { taskId: after, output: 5, minutes: 1 });
      }
    }
    const pr = task("Own pull request");
    run(3, { taskId: pr, output: 7, minutes: 1 });
    check(pr, 3, "passed");
    store.backdated(ago(3, 2), () => store.updateTask(PLANNER, pr, { state: "in_review", prUrl: "https://github.com/acme/shop/pull/1", prHeadCommit: COMMIT, move: { cause: "checks_passed", causeRef: null } }));
    store.backdated(ago(3, 3), () => store.updateTask(PLANNER, pr, { state: "in_progress", move: { cause: "pull_request_fix", causeRef: null, note: "CI failed" } }));

    // One branch failed its first review and its checks on the remote; the other passed both.
    const branch = (name: string, verdicts: string[], n: number, remote: string) => {
      const id = store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit: COMMIT });
      run(3, { taskId: task(`Work on ${name}`, id), output: 105, minutes: 5 });
      for (const [i, verdict] of verdicts.entries()) store.backdated(ago(3, 10 + i), () => store.appendReview(REVIEWER, { featureId: id, commitSha: COMMIT, verdict }));
      run(3, { featureId: id, output: 50, minutes: 2, role: "reviewer" });
      const url = `https://github.com/acme/shop/pull/${n}`;
      store.backdated(ago(2), () => store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: url, prHeadCommit: COMMIT }));
      store.mirror.updateMirrored(SYNCER, "pull_request", String(store.mirror.pullRequestAt(url)!.id), { checks: remote, remote_id: `PR_${n}` });
      return id;
    };
    ids.branch = branch("feat/hard", ["fail", "fail", "pass"], 2, "failure");
    branch("feat/easy", ["pass"], 3, "success");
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

describe("the rework of the quality read", () => {
  test("tasks and pull requests apart, and no failed remote check inferred from a pull request's result or a fix of it", async () => {
    const { rework, remoteFailures, intervals, firstChecks } = await read<InsightQuality>("quality");
    expect(rework.tasks).toMatchObject({ passedFirst: { count: 13, total: 25 }, reopened: { count: 2, total: 25 } });
    expect(remoteFailures).toMatchObject({ passedReview: { count: 0, total: 0, interval: null }, endings: [], tasks: { failedAfter: { count: 0 } } });
    expect(rework.pullRequests).toMatchObject({ passedFirst: { count: 1, total: 2 }, reopened: { count: 0, total: 2 } });
    expect(rework.tasks.passedFirst.interval).toEqual(intervals.firstChecks);
    expect(rework.tasks.passedFirst.count).toBe(firstChecks.passed);
    expect(rework).toMatchObject({ causes: [{ cause: "pull_request_fix", count: 1 }, { cause: "reopened", count: 1 }], tasksReopened: 2 });
  });

  test("the period places a task by its first check run; the rework ignores the filters, the runs per task follow them", async () => {
    expect((await read<InsightQuality>("quality?days=7")).rework.tasks.passedFirst).toMatchObject({ count: 13, total: 13 });
    const high = await read<InsightQuality>("quality?effort=high");
    expect(high.rework.tasks.passedFirst.total).toBe(25);
    expect(high.taskRuns.tasks).toHaveLength(2);
    expect((await read<InsightQuality>("quality?model_id=gpt-6")).taskRuns.tasks.map((task) => task.id)).toEqual([ids.reworked]);
    expect((await read<InsightQuality>("quality?role=reviewer")).taskRuns.tasks).toEqual([]);
  });

  test("each task's runs, tokens and outcome", async () => {
    const { tasks, notMeasured } = (await read<InsightQuality>("quality")).taskRuns;
    expect(notMeasured).toBe(0);
    expect(tasks.find((task) => task.id === ids.reworked)).toMatchObject({ runs: 2, outputTokens: 105, outcome: "reworked" });
    expect(tasks.filter((task) => task.outcome === "not_checked").map((task) => task.title).sort()).toEqual(["Work on feat/easy", "Work on feat/hard"]);
  });
});

function render(steps: RenderStep[]): RenderedStep[] {
  return renderSteps(dashboard.url, steps, ["[]"]);
}

test("the tab draws them: the rate strips, the causes and the tasks as shapes", async () => {
  const STRIPS = "[data-rate-strip] h4";
  const { tasks } = (await read<InsightQuality>("quality?role=worker")).taskRuns;
  const toReworked = Array<string>(tasks.findIndex((task) => task.id === ids.reworked)).fill("ArrowRight");
  const [quality] = render([
    { hash: "#/insights/quality?role=worker", texts: ["fix for its open pull request", "Runs and tokens per task"], keys: { selector: '[data-insights-card="task-runs"] [data-mark]', pressed: toReworked }, selectors: [STRIPS] },
  ]);
  expect(quality!.found[STRIPS]).toEqual(["Tasks", "Pull requests"]);
  expect(quality!.text).toContain("13 of 25 tasks · 95% interval 33% to 70%");
  expect(quality!.text).toContain("a task or a pull request has no one role, model, effort or billing");
  expect(quality!.labels.join("\n")).toContain("New 0: 2 runs, 105 output tokens, failed its first check or was reopened");
});
