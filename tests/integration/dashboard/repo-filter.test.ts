// The dashboard's Repo filter (dashboard-skin-design, "Repo filter"), run as `tmb dashboard` over a
// workspace of two repos: each page's read named with a repo answers only the rows that belong to it
// by the record's repo foreign key, without one every row, and a repo the workspace has not is refused.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const REPOS = ["shop", "tools/lint"] as const;
type RepoName = (typeof REPOS)[number];

/** One repo's rows, as the seed made them. */
type RepoRows = { issue: string; closedIssue: string; feature: string; task: string; failedTask: string; run: string; check: string; gate: string; setting: string };

let scratch: string;
let dashboard: RunningDashboard;
const made = {} as Record<RepoName, RepoRows>;
/** Rows of no repo of the workspace, which only the reads of every repo answer. */
const unattributed = {} as { folderIssue: string; plannerRun: string; gate: string; setting: string };

function seedRepo(store: Store, repo: RepoName, sessionActor: Actor): RepoRows {
  const repoId = store.registerRepo(HUMAN, repo);
  const issue = store.createIssue(PLANNER, { title: `Open issue of ${repo}`, repoId });
  const closedIssue = store.createIssue(PLANNER, { title: `Closed issue of ${repo}`, repoId });
  store.updateIssue(HUMAN, closedIssue, { state: "closed" });
  const feature = store.createFeature(PLANNER, { name: `feat-${repo.replace("/", "-")}`, baseBranch: "main", baseCommit: COMMIT, repo });
  const task = store.appendTask(PLANNER, { issueId: issue, title: `Task of ${repo}`, state: "in_progress", featureId: feature, kind: "code", repo });
  store.appendTask(PLANNER, { issueId: closedIssue, title: `Closed issue's task of ${repo}`, state: "done", kind: "code", repo });
  const failedTask = store.appendTask(PLANNER, { issueId: issue, title: `Failed task of ${repo}`, state: "in_progress", kind: "code", repo });
  store.updateTask(PLANNER, failedTask, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "broke" } });
  const run = store.appendRun(sessionActor, { taskId: task, role: "worker", startedAt: "2026-01-01T10:00:00.000Z" });
  const check = store.appendCheckRun(WORKER, { taskId: task, commitSha: COMMIT, startedAt: "2026-01-01T10:04:00.000Z" });
  const gate = store.appendGateDecision(WORKER, { event: "PreToolUse", decision: "deny", reason: `denied in ${repo}`, runId: run });
  const setting = store.recordSettingChange(HUMAN, { key: "checks", oldValue: null, newValue: '["bun test"]', repo });
  return { issue, closedIssue, feature, task, failedTask, run, check, gate, setting };
}

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-repos-")));
  for (const repo of REPOS) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, "tools/lint": { base_branch: "main" } });
    const sessionId = store.openSession({ host: "claude-code", hostSessionId: "s-1", role: "worker" });
    for (const repo of REPOS) made[repo] = seedRepo(store, repo, { ...WORKER, session: sessionId });
    unattributed.folderIssue = store.createIssue(PLANNER, { title: "Issue of the project folder", repoId: store.registerRepo(HUMAN, null) });
    unattributed.plannerRun = store.appendRun(PLANNER, { role: "planner", startedAt: "2026-01-02T09:00:00.000Z" });
    unattributed.gate = store.appendGateDecision(WORKER, { event: "PreToolUse", decision: "allow", reason: "no run", runId: null });
    unattributed.setting = store.recordSettingChange(HUMAN, { key: "host", oldValue: null, newValue: '"claude-code"' });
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
  const url = new URL(`api/${route}`, dashboard.url);
  if (repo !== undefined) url.searchParams.set("repo", repo);
  const res = await fetch(url);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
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

  test("Tasks: its tasks and feature branches by their repo_id", async () => {
    const tasks = await read<Row[]>("tasks", repo);
    expect(tasks).toHaveLength(3);
    expect(tasks.map((t) => t["id"])).toContain(mine().task);
    expect(tasks.map((t) => t["id"])).not.toContain(other().task);
    expect(ids(await read<Row[]>("features", repo))).toEqual([mine().feature]);
  });

  test("Runs & Gates: runs, check runs and gate decisions through their task", async () => {
    expect(ids(await read<Row[]>("runs?limit=50", repo))).toEqual([mine().run]);
    expect(ids(await read<Row[]>("checks?limit=50", repo))).toEqual([mine().check]);
    expect(ids(await read<Row[]>("gate-decisions?limit=50", repo))).toEqual([mine().gate]);
    const [session, ...more] = await read<Row[]>("run-measures/sessions?limit=50", repo);
    expect(more).toEqual([]);
    expect(session).toMatchObject({ runs: 1 });
    expect((await read<Row[]>("run-measures/days?limit=50", repo)).map((d) => [d["day"], d["runs"]])).toEqual([["2026-01-01", 1]]);
  });

  test("Overview: its counts, its needs attention and its live activity", async () => {
    const summary = await read<Row>("summary", repo);
    expect(summary).toMatchObject({ issues: { open: 1, closed: 1 }, open_features: 1, open_runs: 1 });
    expect(summary["tasks_by_state"]).toEqual([
      { state: "done", count: 1 },
      { state: "failed", count: 1 },
      { state: "in_progress", count: 1 },
    ]);
    expect(ids(summary["recent_runs"] as Row[])).toEqual([mine().run]);
    const attention = await read<Array<{ work_id: string }>>("needs-attention", repo);
    expect(attention.map((e) => e.work_id)).toEqual([mine().failedTask]);
    expect(ids(await read<Row[]>("live-activity", repo))).toEqual([mine().run]);
  });

  test("Audit: the rows that name the repo", async () => {
    expect(ids(await read<Row[]>("audit?limit=50", repo))).toEqual([mine().setting]);
  });
});

describe("without a repo", () => {
  test("every read answers every repo's rows and those of no repo", async () => {
    expect(ids(await read<Row[]>("issues"))).toEqual(sorted([...all("issue"), ...all("closedIssue"), unattributed.folderIssue]));
    expect(await read<Row[]>("tasks")).toHaveLength(6);
    expect(ids(await read<Row[]>("features"))).toEqual(sorted(all("feature")));
    expect(ids(await read<Row[]>("runs?limit=50"))).toEqual(sorted([...all("run"), unattributed.plannerRun]));
    expect(ids(await read<Row[]>("checks?limit=50"))).toEqual(sorted(all("check")));
    expect(ids(await read<Row[]>("gate-decisions?limit=50"))).toEqual(sorted([...all("gate"), unattributed.gate]));
    // The workspace's repos setting is a setting change of no repo as well.
    expect(ids(await read<Row[]>("audit?limit=50"))).toEqual(expect.arrayContaining([...all("setting"), unattributed.setting]));
    expect(await read<Row>("summary")).toMatchObject({ issues: { open: 3, closed: 2 }, open_features: 2, open_runs: 3 });
    expect((await read<Array<{ work_id: string }>>("needs-attention")).map((e) => e.work_id).sort()).toEqual(sorted(all("failedTask")));
    expect(await read<Row[]>("live-activity")).toHaveLength(3);
  });

  test("an empty repo parameter reads every repo", async () => {
    expect(await read<Row[]>("issues", "")).toHaveLength(5);
  });
});

test("a repo the workspace does not have is refused, with its repos named", async () => {
  for (const route of ["issues", "tasks", "features", "runs", "checks", "gate-decisions", "audit", "summary", "needs-attention", "live-activity", "run-measures/sessions", "run-measures/days"]) {
    const res = await fetch(new URL(`api/${route}?repo=nope`, dashboard.url));
    expect(res.status).toBe(404);
    expect(((await res.json()) as { message: string }).message).toContain("its repos are shop, tools/lint");
  }
});
