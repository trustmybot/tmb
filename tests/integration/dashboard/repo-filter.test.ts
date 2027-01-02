// The dashboard's Repo filter (dashboard-skin-design, "Repo filter"), run as `tmb dashboard` over a
// workspace of two repos: each page's read named with a repo answers only the rows that belong to it
// by the record's repo foreign key, without one every row, and a repo the workspace has not is refused.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { writeGateDecision } from "../../lib/record-rows.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { readApi } from "./api-fixtures.ts";
import { DECISION_WAITS, NEEDS_HUMAN_LABEL } from "../../../src/dashboard/record/index.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const REPOS = ["shop", "tools/lint"] as const;
type RepoName = (typeof REPOS)[number];

/** One repo's rows, as the seed made them. */
type RepoRows = { issue: string; closedIssue: string; pullRequest: string; task: string; failedTask: string; run: string; check: string; gate: string; recentRun: string; recentCheck: string };

/** An instant `daysAgo` days before now, so the Insights reads' ranges hold it. */
const recently = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();

let scratch: string;
let dashboard: RunningDashboard;
const made = {} as Record<RepoName, RepoRows>;
/** Rows of no repo of the workspace, which only the reads of every repo answer. */
const unattributed = {} as { folderIssue: string; plannerRun: string; gate: string };

function seedRepo(store: Store, repo: RepoName, sessionActor: Actor): RepoRows {
  const repoId = store.registerRepo(HUMAN, repo);
  const issue = store.createIssue(PLANNER, { title: `Open issue of ${repo}`, repoId });
  const closedIssue = store.createIssue(PLANNER, { title: `Closed issue of ${repo}`, repoId });
  store.updateIssue(HUMAN, closedIssue, { state: "closed" });
  const feature = store.createFeature(PLANNER, { name: `feat-${repo.replace("/", "-")}`, baseBranch: "main", baseCommit: COMMIT, repo });
  const prUrl = `https://github.com/o/${repo.replace("/", "-")}/pull/1`;
  store.updateFeature(PLANNER, feature, { state: "pr_open", prUrl, prHeadCommit: COMMIT });
  const pullRequest = String(store.mirror.pullRequestAt(prUrl)!.id);
  const task = store.appendTask(PLANNER, { issueId: issue, title: `Task of ${repo}`, state: "in_progress", featureId: feature, kind: "code", repo });
  store.appendTask(PLANNER, { issueId: closedIssue, title: `Closed issue's task of ${repo}`, state: "done", kind: "code", repo });
  const failedTask = store.appendTask(PLANNER, { issueId: issue, title: `Failed task of ${repo}`, state: "in_progress", kind: "code", repo });
  store.updateTask(PLANNER, failedTask, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "broke" } });
  const run = store.appendRun(sessionActor, { taskId: task, role: "worker", startedAt: "2026-01-01T10:00:00.000Z" });
  const check = store.appendCheckRun(WORKER, { taskId: task, commitSha: COMMIT, startedAt: "2026-01-01T10:04:00.000Z" });
  const gate = writeGateDecision(store, WORKER, { event: "PreToolUse", decision: "deny", reason: `denied in ${repo}`, runId: run });
  // What the Insights reads count, in range: a measured run, a check run with a timed command and a review.
  const recentRun = store.appendRun(sessionActor, { taskId: task, role: "worker", startedAt: recently(1) });
  store.endRun(sessionActor, recentRun, {
    endedAt: recently(1),
    outcome: "finished",
    cost: [{ model: `model-of-${repo}`, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }],
    usage: { usageSource: "transcript", toolCalls: 1, tools: { [`tool-of-${repo}`]: { calls: 1, resultChars: 1 } } },
  });
  const recentCheck = store.appendCheckRun(WORKER, { taskId: task, commitSha: COMMIT, startedAt: recently(1) });
  store.endCheckRun(WORKER, recentCheck, { result: "passed", commands: [{ command: `check-of-${repo}`, status: "passed", exitCode: 0, startedAt: recently(1), endedAt: recently(1), outputTail: "" }] });
  store.appendReview(WORKER, { featureId: feature, commitSha: COMMIT, verdict: "pass" });
  return { issue, closedIssue, pullRequest, task, failedTask, run, check, gate, recentRun, recentCheck };
}

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-repos-")));
  for (const repo of REPOS) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, "tools/lint": { base_branch: "main" } });
    const sessionId = store.openSession({ host: "claude-code", hostSessionId: "s-1", role: "worker", parentId: store.openSession({ host: "claude-code", hostSessionId: "s-0", role: "planner" }) });
    for (const repo of REPOS) made[repo] = seedRepo(store, repo, { ...WORKER, session: sessionId });
    unattributed.folderIssue = store.createIssue(PLANNER, { title: "Issue of the project folder", repoId: store.registerRepo(HUMAN, null) });
    unattributed.plannerRun = store.appendRun(PLANNER, { role: "planner", startedAt: "2026-01-02T09:00:00.000Z" });
    unattributed.gate = writeGateDecision(store, WORKER, { event: "PreToolUse", decision: "deny", reason: "no run", runId: null });
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

type Row = Record<string, unknown>;

async function read<T>(route: string, repo?: string): Promise<T> {
  return readApi<T>(new URL(`api/${route}`, dashboard.url), repo);
}

const ids = (rows: Row[]) => rows.map((r) => String(r["id"])).sort();
const sorted = (values: string[]) => [...values].sort();
const all = <K extends keyof RepoRows>(key: K) => REPOS.map((repo) => made[repo][key]);

describe.each(REPOS)("narrowed to %s", (repo) => {
  const other = () => made[REPOS.find((r) => r !== repo)!];
  const mine = () => made[repo];

  test("Issues: the issues that name the repo", async () => {
    expect(ids(await read<Row[]>("issues", repo))).toEqual(sorted([mine().issue, mine().closedIssue]));
  });

  test("Issues: each row names its repo, with and without the filter", async () => {
    const repoOf = async (named?: string) => (await read<Row[]>("issues", named)).find((row) => row["id"] === mine().issue)!["repo"];
    expect([await repoOf(repo), await repoOf()]).toEqual([repo, repo]);
  });

  test("Tasks: its tasks and pull requests by their repo", async () => {
    const tasks = await read<Row[]>("tasks", repo);
    expect(tasks).toHaveLength(3);
    expect(tasks.map((t) => t["id"])).toContain(mine().task);
    expect(tasks.map((t) => t["id"])).not.toContain(other().task);
    expect(ids(await read<Row[]>("pull-requests", repo))).toEqual([mine().pullRequest]);
  });

  test("Runs & Gates: runs, check runs and gate decisions through their task", async () => {
    expect(ids(await read<Row[]>("runs?limit=50", repo))).toEqual(sorted([mine().run, mine().recentRun]));
    expect(ids(await read<Row[]>("checks?limit=50", repo))).toEqual(sorted([mine().check, mine().recentCheck]));
    const list = await read<{ rows: Array<{ row: Row }>; matching: number }>("run-list", repo);
    expect(ids(list.rows.map(({ row }) => row))).toEqual(sorted([mine().run, mine().recentRun, mine().check, mine().recentCheck]));
    expect(list).toMatchObject({ matching: 4 });
    expect(ids((await read<{ rows: Row[] }>("gate-decisions", repo)).rows)).toEqual([mine().gate]);
    expect(await read<Row>("run-totals", repo)).toEqual({ runs: 2, conversations: 1, runsInNoConversation: 0, days: 2, checks: 2, failedChecks: 0, gateDecisions: 1 });
    const [conversation, ...more] = await read<Row[]>("run-measures/conversations?limit=50", repo);
    expect(more).toEqual([]);
    expect(conversation).toMatchObject({ runs: 2 });
    expect((await read<Row[]>("run-measures/days?limit=50", repo)).map((d) => [d["day"], d["runs"]])).toEqual([
      [recently(1).slice(0, 10), 1],
      ["2026-01-01", 1],
    ]);
  });

  test("Overview: its counts, its needs attention and its live activity", async () => {
    const summary = await read<Row>("summary", repo);
    expect(summary).toMatchObject({ issues: { open: 1, closed: 1 }, tasks_in_no_pull_request: 2, open_runs: 1 });
    expect(summary["tasks_by_state"]).toEqual([
      { state: "done", count: 1 },
      { state: "failed", count: 1 },
      { state: "in_progress", count: 1 },
    ]);
    expect(ids(summary["recent_runs"] as Row[])).toEqual(sorted([mine().run, mine().recentRun]));
    const attention = await read<Array<{ work_id: string }>>("needs-attention", repo);
    expect(attention.map((e) => e.work_id)).toEqual([mine().failedTask]);
    expect(ids(await read<Row[]>("live-activity", repo))).toEqual(sorted([mine().run, mine().recentRun]));
  });

  test("Live: its projects, each with the repo's own issues", async () => {
    const { projects } = await read<{ projects: Array<Row & { now: Row[] }> }>("live-projects", repo);
    expect(projects.map(({ name, kind, now }) => [name, kind, now.map((item) => item["issue_id"])])).toEqual([[repo, "repo", [mine().issue]]]);
    expect((await read<{ projects: Row[] }>("live-projects?search=nothing-of-it", repo)).projects).toEqual([]);
  });

  test("Insights: every read counts only the repo's runs, reviews, check runs and tasks", async () => {
    const models = (await read<{ buckets: Array<{ models: Array<{ model: string }> }> }>("insights/tokens", repo)).buckets.flatMap((d) => d.models.map((m) => m.model));
    expect(models).toEqual([`model-of-${repo}`]);
    expect((await read<{ cells: Row[] }>("insights/explore?pivot_measure=runs&pivot_group=role", repo)).cells).toMatchObject([{ group: "worker", runs: 1 }]);
    expect(await read<Row>("insights/cost", repo)).toMatchObject({ tasks: { amount: { runs: 2 } } });
    expect(await read<Row>("insights/quality", repo)).toMatchObject({ reviewFailures: { reviews: 1, failed: 0 }, stoppedRuns: { stopped: 0, ended: 1 }, expensiveTasks: { tasks: { rows: [{ id: mine().task, runs: 1 }] } } });
    const closed = (await read<{ buckets: Array<{ closed: number }> }>("insights/throughput", repo)).buckets.reduce((n, d) => n + d.closed, 0);
    expect(closed).toBe(1);
    expect((await read<{ commands: Array<{ command: string }> }>("insights/checks", repo)).commands.map((c) => c.command)).toEqual([`check-of-${repo}`]);
  });
});

describe("without a repo", () => {
  test("every read answers every repo's rows and those of no repo", async () => {
    expect(ids(await read<Row[]>("issues"))).toEqual(sorted([...all("issue"), ...all("closedIssue"), unattributed.folderIssue]));
    expect((await read<Row[]>("issues")).find((row) => row["id"] === unattributed.folderIssue)!["repo"]).toBeNull();
    expect(await read<Row[]>("tasks")).toHaveLength(6);
    expect(ids(await read<Row[]>("pull-requests"))).toEqual(sorted(all("pullRequest")));
    expect(ids(await read<Row[]>("runs?limit=50"))).toEqual(sorted([...all("run"), ...all("recentRun"), unattributed.plannerRun]));
    expect(ids(await read<Row[]>("checks?limit=50"))).toEqual(sorted([...all("check"), ...all("recentCheck")]));
    expect(ids((await read<{ rows: Row[] }>("gate-decisions")).rows)).toEqual(sorted([...all("gate"), unattributed.gate]));
    expect(await read<Row>("run-totals")).toMatchObject({ runs: 5, checks: 4, failedChecks: 0, gateDecisions: 3 });
    expect(await read<Row>("summary")).toMatchObject({ issues: { open: 3, closed: 2 }, tasks_in_no_pull_request: 4, open_runs: 3 });
    expect((await read<Array<{ work_id: string }>>("needs-attention")).map((e) => e.work_id).sort()).toEqual(sorted(all("failedTask")));
    expect(await read<Row[]>("live-activity")).toHaveLength(5);
    expect((await read<{ projects: Row[] }>("live-projects")).projects.map(({ name }) => name)).toEqual([...REPOS, path.basename(scratch)].sort((a, b) => a.localeCompare(b)));
    expect(await read<Row>("insights/quality")).toMatchObject({ reviewFailures: { reviews: 2 }, stoppedRuns: { ended: 2 } });
  });

  test("an empty repo parameter reads every repo", async () => {
    expect(await read<Row[]>("issues", "")).toHaveLength(5);
  });
});

const INSIGHTS = ["signals", "flow", "tokens", "quality", "throughput", "outcomes", "checks", "cost", "explore"].map((read) => `insights/${read}`);

test("a repo the workspace does not have is refused, with its repos named", async () => {
  for (const route of ["issues", "tasks", "pull-requests", "runs", "run-list", "run-totals", "checks", "gate-decisions", "summary", "needs-attention", "live-activity", "live-projects", "run-measures/conversations", "run-measures/days", ...INSIGHTS]) {
    const res = await fetch(new URL(`api/${route}?repo=nope`, dashboard.url));
    expect(res.status).toBe(404);
    expect(((await res.json()) as { message: string }).message).toContain("its repos are shop, tools/lint");
  }
});

test("a search of the projects longer than 200 characters is refused", async () => {
  const status = async (length: number) => (await fetch(new URL(`api/live-projects?search=${"a".repeat(length)}`, dashboard.url))).status;
  expect([await status(200), await status(201)]).toEqual([200, 400]);
});

test("Needs attention's decisions that wait for the user follow the repo filter", async () => {
  const opened = openProjectStore(scratch, { create: false });
  if (!opened.ok) throw opened.error;
  const waiting = {} as Record<RepoName, string>;
  try {
    for (const repo of REPOS) waiting[repo] = opened.store.createIssue(PLANNER, { title: `Decision of ${repo}`, labels: [NEEDS_HUMAN_LABEL], repoId: opened.store.registerRepo(HUMAN, repo) });
  } finally {
    opened.store.close();
  }
  const decisions = async (repo?: string) => (await read<Array<{ work_id: string; cause: string }>>("needs-attention", repo)).filter((e) => e.cause === DECISION_WAITS).map((e) => e.work_id);
  for (const repo of REPOS) expect(await decisions(repo)).toEqual([waiting[repo]]);
  expect(sorted(await decisions())).toEqual(sorted(Object.values(waiting)));
});
