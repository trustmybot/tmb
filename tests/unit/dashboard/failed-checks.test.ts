// The failed remote checks the dashboard reads: the engine's own links shaped for the pages, narrowed by
// repo, on the Tasks list and a task's page, and each ending's one wording and icon.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { type InsightScope, NO_FILTERS } from "../../../src/dashboard/record/insights.ts";
import { type Actor, openProjectStore, projectDbPath, type Store } from "../../../src/engine/index.ts";
import { FAILED_CHECK_ENDINGS } from "../../../src/engine/record/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const url = (number: number) => `https://github.com/o/r/pull/${number}`;
const ended = (hour: number) => `2099-01-01T0${hour}:00:00Z`;

let dir: string;
let store: Store;
let db: Database;
let queries: RecordQueries;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-failed-checks-")));
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  for (const repo of ["shop", "tools"]) store.registerRepo(HUMAN, repo);
  db = new Database(projectDbPath(dir), { readonly: true });
  queries = new RecordQueries(db);
});
afterEach(() => {
  db.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A feature branch with an open pull request and one task folded per commit. */
function branch(number: number, commits: string[], repo = "tools") {
  const feature = store.createFeature(PLANNER, { name: `feat/${number}`, baseBranch: "dev", baseCommit: "base", repo });
  store.updateFeature(PLANNER, feature, { prUrl: url(number), state: "pr_open" });
  const issueId = store.createIssue(PLANNER, { title: "Goal", repoId: store.registerRepo(HUMAN, repo) });
  const tasks = commits.map((commitSha) => {
    const task = store.appendTask(PLANNER, { issueId, title: `Task ${commitSha}`, featureId: feature, state: "in_progress", repo });
    store.updateTask(PLANNER, task, { state: "done", move: { cause: "folded", causeRef: null }, commitSha });
    return task;
  });
  return { feature, issueId, tasks, pullRequest: store.mirror.pullRequestAt(url(number))!.id };
}
function fail(pullRequest: string, name: string, headCommit: string, endedAt: string | null): string {
  store.recordFailedChecks(SYNCER, pullRequest, [{ remoteId: name, name, headCommit, conclusion: "failure", endedAt, url: null }]);
  return store.listFailedChecks(pullRequest).find((check) => check.name === name)!.id;
}
const remoteChecks = () => Object.fromEntries(queries.tasks().map((task) => [task.id, task.remote_checks]));
const idsOf = (checks: unknown) => (checks as { id: string }[]).map((check) => check.id);

const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "h" };
const review = (featureId: string, commitSha: string, verdict: string, at: string) => store.backdated(at, () => store.appendReview(REVIEWER, { featureId, commitSha, verdict }));
const quality = (from: string, to: string, repo?: string) => queries.insightQuality({ period: { from, to }, filters: NO_FILTERS, tzOffset: 0, repo } satisfies InsightScope);

describe("the dashboard's failed remote checks", () => {
  test("are empty on every page of a record that holds none", () => {
    const { tasks } = branch(1, ["aaa"]);
    expect(queries.failedChecks(300)).toEqual([]);
    expect(remoteChecks()).toEqual({ [tasks[0]!]: [] });
    expect(queries.taskDetail(tasks[0]!)).toMatchObject({ failed_checks: [], fixes: [] });
  });

  test("carry the engine's ending, candidates and fix tasks, newest failure first, up to the limit", () => {
    const { issueId, tasks, pullRequest } = branch(1, ["aaa", "bbb", "ccc"]);
    const older = fail(pullRequest, "lint", "bbb", ended(1));
    const newer = fail(pullRequest, "test", "ccc", ended(2));
    store.failedChecks.recordPasses(SYNCER, older, { nextPass: { commit: "ddd", at: ended(3) }, lastPass: null, noPass: false });
    const fix = store.appendTask(PLANNER, { issueId, title: "The fix", repo: "tools", move: { cause: "failed_check", causeRef: older } });
    const [first, second] = queries.failedChecks(300);
    expect([first!.id, second!.id]).toEqual([newer, older]);
    expect(first).toMatchObject({ name: "test", pull_request_url: url(1), url: null, ended_at: ended(2), ending: "open", fixed_by: [] });
    expect(second).toMatchObject({ ending: "fixed", may_come_from: [{ id: tasks[0], title: "Task aaa" }, { id: tasks[1], title: "Task bbb" }], fixed_by: [{ id: fix, title: "The fix" }] });
    expect(queries.failedChecks(1)).toHaveLength(1);
    expect(queries.runTotals(0).failedChecks).toBe(queries.failedChecks(300).length);

    expect(remoteChecks()).toEqual({ [tasks[0]!]: ["may_come_from"], [tasks[1]!]: ["may_come_from"], [tasks[2]!]: ["may_come_from"], [fix]: ["fixes"] });
    expect(idsOf(queries.taskDetail(tasks[0]!)!.failed_checks)).toEqual([newer, older]);
    expect(idsOf(queries.taskDetail(tasks[2]!)!.failed_checks)).toEqual([newer]);
    expect(queries.taskDetail(fix)).toMatchObject({ failed_checks: [], fixes: [{ id: older }] });
  });

  test("narrowed to a repo are those of its pull requests, and a failure whose pull request ended unread has no ending", () => {
    const [here, there] = [branch(1, ["aaa"]), branch(2, ["bbb"], "shop")];
    const other = fail(here.pullRequest, "lint", "aaa", ended(1));
    const shop = fail(there.pullRequest, "test", "bbb", null);
    store.mirror.updateMirrored(SYNCER, "pull_request", there.pullRequest, { remote_id: "R2", state: "merged" });
    expect(idsOf(queries.failedChecks(300)).sort()).toEqual([other, shop].sort());
    expect(queries.failedChecks(300, "shop")).toMatchObject([{ id: shop, ending: null, ended_at: null }]);
    expect(queries.tasks("shop").map((task) => task.remote_checks)).toEqual([["may_come_from"]]);
  });
});

describe("the Quality section's failed remote checks", () => {
  const DAY = "2099-01-01";

  test("count the record's failures, how each ended, and those our own review had passed first", () => {
    const { feature, pullRequest } = branch(1, ["aaa", "bbb", "ccc"]);
    review(feature, "aaa", "pass", ended(0));
    review(feature, "bbb", "pass", ended(0));
    review(feature, "bbb", "fail", ended(1));
    review(feature, "ccc", "pass", ended(4));
    const escaped = fail(pullRequest, "lint", "aaa", ended(1));
    fail(pullRequest, "test", "bbb", ended(2));
    fail(pullRequest, "build", "ccc", ended(3));
    store.failedChecks.recordPasses(SYNCER, escaped, { nextPass: { commit: "bbb", at: ended(2) }, lastPass: null, noPass: false });
    expect(queries.failedChecks(300).map((check) => [check.name, check.escaped_review])).toEqual([["build", false], ["test", false], ["lint", true]]);
    expect(quality(DAY, DAY).remoteFailures).toEqual({
      passedReview: { count: 1, total: 3, interval: { low: expect.any(Number), high: expect.any(Number) } },
      endings: [{ ending: "open", failed: 2, passedReview: 0 }, { ending: "fixed", failed: 1, passedReview: 1 }],
    });
  });

  test("follow the period and the repo, and hold nothing for a period with none", () => {
    fail(branch(1, ["aaa"]).pullRequest, "lint", "aaa", ended(1));
    fail(branch(2, ["bbb"], "shop").pullRequest, "test", "bbb", "2099-01-03T00:00:00Z");
    expect(quality(DAY, "2099-01-03").remoteFailures.passedReview).toMatchObject({ count: 0, total: 2 });
    expect(quality(DAY, "2099-01-03", "shop").remoteFailures.passedReview.total).toBe(1);
    expect(quality(DAY, DAY, "shop").remoteFailures).toEqual({ passedReview: { count: 0, total: 0, interval: null }, endings: [] });
    expect(quality("2098-01-01", "2098-12-31").remoteFailures.endings).toEqual([]);
  });

  test("a task sent back for a failed check, a pull request comment or the Human's words counts as reopened by that cause; a new fix task does not", () => {
    const { issueId, tasks, pullRequest } = branch(1, ["aaa", "bbb", "ccc"]);
    const check = fail(pullRequest, "lint", "aaa", ended(1));
    const causes = ["failed_check", "review_comment", "human_feedback"] as const;
    store.backdated(ended(2), () => {
      causes.forEach((cause, i) => store.updateTask(PLANNER, tasks[i]!, { state: "in_progress", move: { cause, causeRef: check } }));
      store.appendTask(PLANNER, { issueId, title: "The fix", state: "in_progress", repo: "tools", move: { cause: "failed_check", causeRef: check } });
    });
    const { rework } = quality(DAY, DAY);
    expect(rework.causes).toEqual([...causes].sort().map((cause) => ({ cause, count: 1 })));
    expect(rework.tasksReopened).toBe(3);
  });
});

test("each way a failed check ended, and one not known yet, has its own words and icon", async () => {
  const shared = path.join(REPO_ROOT, "src", "dashboard", "web", "shared");
  const { endingStatus } = await import(path.join(shared, "remoteChecks.tsx"));
  const { STATUS } = await import(path.join(shared, "status.ts"));
  const looks = [...FAILED_CHECK_ENDINGS, null].map((ending) => STATUS[endingStatus(ending)]);
  expect(looks.map((look) => look?.word)).toEqual(["fixed", "passed on a rerun", "merged while failing", "closed while failing", "still failing", "not known yet"]);
  expect(new Set(looks.map((look) => look.icon)).size).toBe(looks.length);
});
