// The failed remote checks the dashboard reads: the engine's own links shaped for the pages, narrowed by
// repo, on the Tasks list and a task's page, and each ending's one wording and icon.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { type InsightScope, NO_FILTERS } from "../../../src/dashboard/record/insights.ts";
import { parseRunFilters, parseRunSort } from "../../../src/dashboard/record/run-filters.ts";
import { taskTimeline } from "../../../src/dashboard/web/views/tasks/timeline.ts";
import type { Actor, FailedCheckEnding, Store } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const url = (number: number) => `https://github.com/o/r/pull/${number}`;
const ended = (hour: number) => `2099-01-01T0${hour}:00:00Z`;

let record: TestRecord;
let store: Store;
let db: Database;
let queries: RecordQueries;

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  for (const repo of ["shop", "tools"]) store.registerRepo(HUMAN, repo);
  db = new Database(record.path, { readonly: true });
  queries = new RecordQueries(db);
});
afterEach(() => {
  db.close();
  record.close();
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
const quality = (from: string, to: string, repo?: string) => queries.insights.insightQuality({ period: { from, to }, filters: NO_FILTERS, tzOffset: 0, repo } satisfies InsightScope);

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

describe("the pages over a record with a failed remote check", () => {
  test("Runs & Gates lists it apart from the task's check run, and keeps it by its kind and by how it ended", () => {
    const { tasks, pullRequest } = branch(1, ["aaa"]);
    const local = store.appendCheckRun(PLANNER, { taskId: tasks[0]!, commitSha: "aaa", startedAt: ended(1) });
    const open = fail(pullRequest, "test", "aaa", ended(2));
    const fixed = fail(pullRequest, "lint", "aaa", ended(3));
    store.failedChecks.recordPasses(SYNCER, fixed, { nextPass: { commit: "bbb", at: ended(4) }, lastPass: null, noPass: false });
    const listed = (address: string) => {
      const params = new URLSearchParams(address);
      return queries.runList({ filters: parseRunFilters(params), sort: parseRunSort(params), offset: 0 }).rows.map(({ kind, row }) => [kind, row.id]);
    };
    expect(listed("")).toEqual([["remote_check", fixed], ["remote_check", open], ["check", local]]);
    expect(listed("kind=remote_check")).toEqual([["remote_check", fixed], ["remote_check", open]]);
    expect(listed("kind=check")).toEqual([["check", local]]);
    expect(listed("ended_as=fixed")).toEqual([["remote_check", fixed]]);
    expect(listed("ended_as=open")).toEqual([["remote_check", open]]);
  });

  test("the timeline of each task it may come from shows it after the review that passed its commit", () => {
    const { feature, tasks, pullRequest } = branch(1, ["aaa", "bbb"]);
    review(feature, "bbb", "pass", ended(1));
    const check = fail(pullRequest, "test", "bbb", ended(2));
    for (const task of tasks) {
      const detail = queries.taskDetail(task) as unknown as Parameters<typeof taskTimeline>[0];
      expect(taskTimeline(detail).map(({ kind }) => kind)).toEqual(["review", "remote_check"]);
      expect(detail.failed_checks).toMatchObject([{ id: check, name: "test", ending: "open", may_come_from: tasks.map((id) => ({ id })) }]);
    }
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
      pullRequestReviews: { failed: { count: 3, total: 3, interval: { low: expect.any(Number), high: expect.any(Number) } }, pullRequests: 1, pullRequestsFailed: 1, failedAfter: { count: 1, total: 3, interval: { low: expect.any(Number), high: expect.any(Number) } }, pullRequestsFailedAfter: 1, notInPullRequest: 0 },
      passedReview: { count: 1, total: 3, interval: { low: expect.any(Number), high: expect.any(Number) } },
      escapes: [{ id: pullRequest, url: url(1), name: url(1), verdict: "pass", reviewedAt: new Date(ended(0)).toISOString(), checks: [{ id: escaped, name: "lint", url: null }] }],
      endings: [{ ending: "open", failed: 2, passedReview: 0 }, { ending: "fixed", failed: 1, passedReview: 1 }],
      tasks: { failedAfter: { count: 0, total: 3, interval: { low: 0, high: expect.any(Number) } }, reviewedAlone: 0, reviewedTogether: 3, withoutReview: 0 },
    });
  });

  test("follow the period and the repo, and hold nothing for a period with none", () => {
    fail(branch(1, ["aaa"]).pullRequest, "lint", "aaa", ended(1));
    fail(branch(2, ["bbb"], "shop").pullRequest, "test", "bbb", "2099-01-03T00:00:00Z");
    expect(quality(DAY, "2099-01-03").remoteFailures.passedReview).toMatchObject({ count: 0, total: 2 });
    expect(quality(DAY, "2099-01-03", "shop").remoteFailures.passedReview.total).toBe(1);
    expect(quality(DAY, DAY, "shop").remoteFailures).toMatchObject({ passedReview: { count: 0, total: 0, interval: null }, endings: [] });
    expect(quality("2098-01-01", "2098-12-31").remoteFailures.endings).toEqual([]);
  });

  test("the headline counts the pull request reviews that passed in the period and had a failed check on their commit, each once, as a separate count in SQL does", () => {
    const [first, second, third] = [branch(1, ["aaa", "bbb"]), branch(2, ["ccc"], "shop"), branch(3, ["ddd"])];
    const original = review(first.feature, "aaa", "pass", ended(1));
    review(first.feature, "bbb", "pass", ended(2));
    review(first.feature, "bbb", "fail", ended(2));
    review(second.feature, "ccc", "pass", ended(1));
    review(third.feature, "aaa", "pass", ended(1));
    review(third.feature, "ddd", "pass", "2099-01-03T00:00:00Z");
    store.backdated(ended(3), () => {
      store.appendReview(REVIEWER, { featureId: first.feature, commitSha: "aaa", verdict: "pass", carriedFrom: original });
      store.appendReview(REVIEWER, { taskId: first.tasks[0], commitSha: "aaa", verdict: "pass" });
    });
    fail(first.pullRequest, "lint", "aaa", ended(4));
    fail(first.pullRequest, "test", "aaa", "2099-01-09T00:00:00Z");
    fail(second.pullRequest, "build", "ccc", ended(4));
    fail(third.pullRequest, "types", "ddd", "2099-01-04T00:00:00Z");

    const { pullRequestReviews } = quality(DAY, DAY).remoteFailures;
    expect(pullRequestReviews).toEqual({ failed: { count: 2, total: 4, interval: { low: expect.closeTo(0.15, 2), high: expect.closeTo(0.85, 2) } }, pullRequests: 3, pullRequestsFailed: 2, failedAfter: { count: 2, total: 4, interval: expect.anything() }, pullRequestsFailedAfter: 2, notInPullRequest: 0 });
    const counted = db
      .query(
        `SELECT count(DISTINCT r.id) AS total, count(DISTINCT CASE WHEN c.id IS NOT NULL THEN r.id END) AS failed, count(DISTINCT r.feature_id) AS pullRequests, count(DISTINCT CASE WHEN c.id IS NOT NULL THEN r.feature_id END) AS pullRequestsFailed
        FROM reviews r LEFT JOIN pull_requests p ON p.feature_id = r.feature_id LEFT JOIN failed_checks c ON c.pull_request_id = p.id AND c.head_commit = r.commit_sha
        WHERE r.feature_id IS NOT NULL AND r.carried_from IS NULL AND r.verdict = 'pass' AND r.created_at LIKE '2099-01-01%'`,
      )
      .get();
    expect(counted).toEqual({ total: pullRequestReviews.failed.total, failed: pullRequestReviews.failed.count, pullRequests: pullRequestReviews.pullRequests, pullRequestsFailed: pullRequestReviews.pullRequestsFailed });

    expect(quality(DAY, DAY, "shop").remoteFailures.pullRequestReviews).toMatchObject({ failed: { count: 1, total: 1 }, pullRequests: 1, pullRequestsFailed: 1 });
    expect(quality("2099-01-03", "2099-01-03").remoteFailures.pullRequestReviews).toMatchObject({ failed: { count: 1, total: 1 } });
    expect(quality("2098-01-01", "2098-12-31").remoteFailures.pullRequestReviews).toEqual({ failed: { count: 0, total: 0, interval: null }, pullRequests: 0, pullRequestsFailed: 0, failedAfter: { count: 0, total: 0, interval: null }, pullRequestsFailedAfter: 0, notInPullRequest: 0 });
  });

  test("the headline can count only a check that failed after the review, while the latest verdict on its commit was a pass", () => {
    const { feature, pullRequest } = branch(1, ["aaa", "bbb", "ccc"]);
    fail(pullRequest, "before", "aaa", ended(1));
    review(feature, "aaa", "pass", ended(2));
    review(feature, "bbb", "pass", ended(2));
    review(feature, "bbb", "fail", ended(3));
    fail(pullRequest, "caught", "bbb", ended(4));
    review(feature, "ccc", "pass", ended(2));
    expect(quality(DAY, DAY).remoteFailures.pullRequestReviews).toMatchObject({ failed: { count: 2, total: 3 }, pullRequestsFailed: 1, failedAfter: { count: 0, total: 3 }, pullRequestsFailedAfter: 0 });
    fail(pullRequest, "escaped", "ccc", ended(5));
    expect(quality(DAY, DAY).remoteFailures.pullRequestReviews).toMatchObject({ failed: { count: 3 }, failedAfter: { count: 1, total: 3 }, pullRequestsFailedAfter: 1 });
  });

  test("the review and task rates are not measured without a remote check result, and a true zero once one is recorded", () => {
    const { feature, pullRequest } = branch(1, ["aaa"]);
    review(feature, "aaa", "pass", ended(1));
    const counts = () => {
      const { pullRequestReviews, tasks } = quality(DAY, DAY).remoteFailures;
      return [pullRequestReviews.failed, pullRequestReviews.failedAfter, tasks.failedAfter];
    };
    const unmeasured = Array(3).fill({ count: null, total: 1, interval: null });
    const see = (checks: string) => store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { remote_id: "R1", checks });
    expect(counts()).toEqual(unmeasured);
    see("pending");
    expect(counts()).toEqual(unmeasured);
    see("success");
    expect(counts()).toEqual(Array(3).fill({ count: 0, total: 1, interval: { low: 0, high: expect.any(Number) } }));
  });

  test("a check that failed in the period on other work makes a zero measured", () => {
    review(branch(1, ["aaa"]).feature, "aaa", "pass", ended(1));
    fail(branch(2, ["bbb"]).pullRequest, "lint", "bbb", ended(2));
    expect(quality(DAY, DAY).remoteFailures).toMatchObject({ pullRequestReviews: { failed: { count: 0, total: 1 } }, tasks: { failedAfter: { count: 0, total: 1 } } });
  });

  test("count the tasks whose own review passed in the period and then failed a remote check or went back for one", () => {
    const { tasks: [escaped, caught, clean, reopened], pullRequest } = branch(1, ["aaa", "bbb", "ccc", "ddd"]);
    const judge = (taskId: string | undefined, verdict: string, at: string) => store.backdated(at, () => store.appendReview(REVIEWER, { taskId, commitSha: "own", verdict }));
    for (const task of [escaped, caught, clean, reopened]) judge(task, "pass", ended(1));
    judge(caught, "fail", ended(2));
    const check = fail(pullRequest, "lint", "bbb", ended(3));
    store.backdated("2099-01-05T00:00:00Z", () => store.updateTask(PLANNER, reopened!, { state: "in_progress", move: { cause: "failed_check", causeRef: check } }));
    expect(quality(DAY, DAY).remoteFailures.tasks.failedAfter).toEqual({ count: 2, total: 4, interval: { low: expect.any(Number), high: expect.any(Number) } });
    expect(quality("2099-01-02", "2099-01-05").remoteFailures.tasks.failedAfter).toEqual({ count: 0, total: 0, interval: null });
    expect(quality(DAY, DAY, "shop").remoteFailures.tasks.failedAfter.total).toBe(0);
  });

  test("a failure before the task's review passed does not count against that review", () => {
    const { tasks, pullRequest } = branch(1, ["aaa"]);
    fail(pullRequest, "lint", "aaa", ended(1));
    store.backdated(ended(2), () => store.appendReview(REVIEWER, { taskId: tasks[0], commitSha: "own", verdict: "pass" }));
    expect(quality(DAY, DAY).remoteFailures.tasks.failedAfter).toMatchObject({ count: 0, total: 1 });
  });

  test("a task reviewed alone, two reviewed together and one no review covers each land in their figure", () => {
    const { feature, tasks: [alone, , , uncovered], pullRequest } = store.backdated(ended(1), () => branch(1, ["aaa", "bbb", "ccc", "ddd"]));
    store.backdated(ended(2), () => store.appendReview(REVIEWER, { taskId: alone, commitSha: "own", verdict: "pass" }));
    review(feature, "ccc", "pass", ended(2));
    fail(pullRequest, "lint", "bbb", ended(3));
    expect(quality(DAY, DAY).remoteFailures.tasks).toEqual({ failedAfter: { count: 2, total: 3, interval: { low: expect.any(Number), high: expect.any(Number) } }, reviewedAlone: 1, reviewedTogether: 2, withoutReview: 1 });
    expect(quality(DAY, DAY, "shop").remoteFailures.tasks).toMatchObject({ failedAfter: { total: 0 }, withoutReview: 0 });
    store.backdated(ended(4), () => store.appendReview(REVIEWER, { taskId: uncovered, commitSha: "own", verdict: "pass" }));
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { count: 2, total: 4 }, reviewedAlone: 2, reviewedTogether: 2, withoutReview: 0 });
  });

  test("a branch review counts in the period it passed in, and a later failed one before the failure takes its tasks out", () => {
    const { feature, tasks, pullRequest } = store.backdated(ended(1), () => branch(1, ["aaa", "bbb"]));
    review(feature, "bbb", "pass", ended(2));
    review(feature, "aaa", "fail", ended(3));
    const check = fail(pullRequest, "lint", "bbb", ended(4));
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { count: 1, total: 2 }, reviewedAlone: 0, reviewedTogether: 2 });
    store.backdated("2099-01-05T00:00:00Z", () => store.updateTask(PLANNER, tasks[1]!, { state: "in_progress", move: { cause: "failed_check", causeRef: check } }));
    expect(quality(DAY, DAY).remoteFailures.tasks.failedAfter).toMatchObject({ count: 1, total: 2 });
    expect(quality("2099-01-02", "2099-01-05").remoteFailures.tasks).toMatchObject({ failedAfter: { total: 0 }, reviewedTogether: 0, withoutReview: 0 });
  });

  test("a branch review of a merge of the base branch covers the tasks folded before it, and keeps covering one that went back to work", () => {
    const { feature, issueId, tasks: [task] } = store.backdated(ended(1), () => branch(1, ["aaa"]));
    store.updateFeature(PLANNER, feature, { baseMergedCommit: "base2" }, { from: "aaa", to: "merge", how: "merge" });
    const later = store.appendTask(PLANNER, { issueId, title: "Later", featureId: feature, state: "in_progress", repo: "tools" });
    store.backdated(ended(3), () => store.updateTask(PLANNER, later, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "bbb" }));
    review(feature, "merge", "pass", ended(4));
    store.backdated(ended(5), () => store.updateTask(PLANNER, task!, { state: "in_progress", move: { cause: "failed_check", causeRef: null } }));
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { count: 1, total: 1 }, reviewedTogether: 1, withoutReview: 1 });
  });

  test("a review of a branch reopened after its merge covers the new round's tasks, not the merged round's", () => {
    const { feature, issueId } = store.backdated(ended(1), () => branch(1, ["aaa"]));
    store.updateFeature(PLANNER, feature, { state: "open" }, { from: "aaa", to: "base2", how: "moved_to_base", reopened_from: "merged" });
    const next = store.appendTask(PLANNER, { issueId, title: "Next round", featureId: feature, state: "in_progress", repo: "tools" });
    store.backdated(ended(2), () => store.updateTask(PLANNER, next, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "bbb" }));
    review(feature, "bbb", "pass", ended(3));
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { total: 1 }, reviewedTogether: 1, withoutReview: 1 });
  });

  test("a branch review of a merge of the base made by hand covers the tasks folded before it", () => {
    const { feature, issueId } = store.backdated(ended(1), () => branch(1, ["aaa"]));
    review(feature, "hand", "pass", ended(2));
    store.backdated(ended(3), () => {
      const later = store.appendTask(PLANNER, { issueId, title: "Later", featureId: feature, state: "in_progress", repo: "tools" });
      store.updateTask(PLANNER, later, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "bbb", foldedFrom: "hand" });
    });
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { total: 1 }, reviewedTogether: 1, withoutReview: 1 });
  });

  test("a review of the tip a merged branch was reopened at still covers the merged round's tasks", () => {
    const { feature } = store.backdated(ended(1), () => branch(1, ["aaa", "bbb"]));
    review(feature, "bbb", "pass", ended(2));
    store.updateFeature(PLANNER, feature, { state: "open" }, { from: "bbb", to: "bbb", how: "moved_to_base", reopened_from: "merged" });
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { total: 2 }, reviewedTogether: 2, withoutReview: 0 });
  });

  test("a finished task that only failed reviews cover, or whose branch was reviewed at an unknown commit seen before its fold, is left out and counted once", () => {
    const { feature, tasks } = store.backdated(ended(1), () => branch(1, ["aaa", "bbb", "ccc"]));
    review(feature, "ccc", "fail", ended(2));
    review(feature, "unknown", "pass", ended(0));
    store.backdated(ended(2), () => {
      store.updateTask(PLANNER, tasks[1]!, { state: "in_progress", move: { cause: "human_feedback", causeRef: null } });
      store.updateTask(PLANNER, tasks[1]!, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "ddd" });
    });
    expect(quality(DAY, DAY).remoteFailures.tasks).toEqual({ failedAfter: { count: 0, total: 0, interval: null }, reviewedAlone: 0, reviewedTogether: 0, withoutReview: 3 });
    expect(quality("2098-01-01", "2098-12-31").remoteFailures.tasks.withoutReview).toBe(0);
  });

  test("a task sent back for a failed check, a pull request comment or the user's words counts as reopened by that cause; a new fix task does not", () => {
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
  const words: Record<FailedCheckEnding | "gone", string> = { fixed: "fixed", rerun: "passed on a rerun", merged_red: "merged while failing", closed: "closed while failing", open: "still failing", gone: "no longer runs" };
  const looks = [...Object.keys(words), null].map((ending) => STATUS[endingStatus(ending)]);
  expect(looks.map((look) => look?.word)).toEqual([...Object.values(words), "not known yet"]);
  expect(new Set(looks.map((look) => look.icon)).size).toBe(looks.length);
});

describe("a failure on a base branch or in a merge queue", () => {
  const DEV = { remote: "github.com/o/r", branch: "dev" };
  /** One of each kind, tied to a merged pull request whose head our review had passed. */
  const failures = () => {
    const made = branch(1, ["aaa"]);
    review(made.feature, "aaa", "pass", ended(0));
    // The syncer polls the remote for this repo.
    store.mirror.remoteOf(SYNCER, DEV.remote, "tools");
    store.mirror.updateMirrored(SYNCER, "pull_request", made.pullRequest, { remote_id: "R1", remote: DEV.remote, head_commit: "aaa", state: "merged" });
    const failure = (name: string, headCommit: string, hour: number) => [{ remoteId: name, name, headCommit, conclusion: "failure", endedAt: ended(hour), url: null, pullRequestIds: [made.pullRequest] }];
    store.failedChecks.recordBaseFailures(SYNCER, DEV, failure("base", "mmm", 1));
    store.failedChecks.recordQueueFailures(SYNCER, DEV, failure("queue", "qqq", 2));
    const [queue, base] = queries.failedChecks(300);
    return { ...made, queue: queue!, base: base! };
  };

  test("whose check no longer runs on the base branch is kept and counted apart from one closed unmerged", () => {
    const { pullRequest } = branch(2, ["bbb"]);
    const closed = fail(pullRequest, "lint", "bbb", ended(3));
    store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { remote_id: "R2", state: "closed" });
    store.failedChecks.recordPasses(SYNCER, closed, { nextPass: null, lastPass: null, noPass: true });
    failures();
    const base = queries.failedChecks(300).find(({ ran_on: ranOn }) => ranOn === "base_branch")!;
    store.failedChecks.endWithoutPass(SYNCER, [base.id]);
    const listed = (endedAs: string) => {
      const params = new URLSearchParams(`ended_as=${endedAs}`);
      return queries.runList({ filters: parseRunFilters(params), sort: parseRunSort(params), offset: 0 }).rows.map(({ row }) => row.id);
    };
    expect([listed("gone"), listed("closed")]).toEqual([[base.id], [closed]]);
    const params = new URLSearchParams("kind=remote_check");
    const { offered } = queries.runList({ filters: parseRunFilters(params), sort: parseRunSort(params), offset: 0 });
    expect(offered.flatMap(({ ending, status }) => (ending === "gone" || ending === "closed" ? [[ending, status]] : [])).sort()).toEqual([["closed", "check_closed"], ["gone", "check_gone"]]);
    expect(quality("2099-01-01", "2099-01-01").remoteFailures.endings).toEqual(expect.arrayContaining([{ ending: "closed", failed: 1, passedReview: 0 }, { ending: "gone", failed: 1, passedReview: 1 }]));
  });

  test("is on the lists and its tasks' pages with where it ran, its pull requests and its commit's page", () => {
    const { tasks, pullRequest, queue, base } = failures();
    const tied = { pull_request_id: null, pull_request_url: null, pull_requests: [{ id: pullRequest, url: url(1), head_commit: "aaa" }], branch: "dev", may_come_from: [{ id: tasks[0] }] };
    expect(base).toMatchObject({ ...tied, ran_on: "base_branch", ending: "open", head_commit: "mmm", commit_url: "https://github.com/o/r/commit/mmm" });
    expect(queue).toMatchObject({ ...tied, ran_on: "merge_queue", ending: null, commit_url: "https://github.com/o/r/commit/qqq" });
    expect(idsOf(queries.taskDetail(tasks[0]!)!.failed_checks)).toEqual([queue.id, base.id]);
    expect(remoteChecks()).toEqual({ [tasks[0]!]: ["may_come_from"] });
    const searched = (q: string) => {
      const params = new URLSearchParams(q);
      return queries.runList({ filters: parseRunFilters(params), sort: parseRunSort(params), offset: 0 }).rows.map(({ row }) => row.id);
    };
    expect(searched("kind=remote_check")).toEqual([queue.id, base.id]);
    expect(queries.failedChecks(300, "shop")).toEqual([]);
    expect(queries.failedChecks(300, "tools")).toHaveLength(2);
    expect([queries.runTotals(0, "shop").failedChecks, queries.runTotals(0, "tools").failedChecks]).toEqual([0, 2]);
  });

  test("the Quality section counts it, under the pull request whose review had passed", () => {
    const { pullRequest, queue, base } = failures();
    const { escapes, passedReview, pullRequestReviews } = quality("2099-01-01", "2099-01-01").remoteFailures;
    expect(passedReview).toMatchObject({ count: 2, total: 2 });
    expect(escapes).toMatchObject([{ id: pullRequest, url: url(1), checks: [{ id: queue.id }, { id: base.id }] }]);
    expect(pullRequestReviews).toMatchObject({ failed: { count: 1, total: 1 }, failedAfter: { count: 1, total: 1 } });
  });
});
