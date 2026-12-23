// The failed remote checks the dashboard reads: the engine's own links shaped for the pages, narrowed by
// repo, on the Tasks list and a task's page, and each ending's one wording and icon.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { type InsightScope, NO_FILTERS } from "../../../src/dashboard/record/insights.ts";
import { TASK_COVERAGE } from "../../../src/dashboard/record/queries.ts";
import type { Actor, FailedCheckEnding, Store } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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

/** Folds one more task into a branch, on the tip `foldedFrom` when given. */
function fold({ feature, issueId }: { feature: string; issueId: string }, commitSha: string, at: string, foldedFrom?: string): string {
  return store.backdated(at, () => {
    const task = store.appendTask(PLANNER, { issueId, title: `Task ${commitSha}`, featureId: feature, state: "in_progress", repo: "tools" });
    store.updateTask(PLANNER, task, { state: "done", move: { cause: "folded", causeRef: null }, commitSha, foldedFrom });
    return task;
  });
}
const reopenMerged = (feature: string, from: string, to: string) => store.updateFeature(PLANNER, feature, { state: "open" }, { from, to, how: "moved_to_base", reopened_from: "merged" });
const covered = (reviewId: string) => (db.query(`SELECT task_id FROM ${TASK_COVERAGE} WHERE review_id = ? ORDER BY task_id`).all(reviewId) as { task_id: string }[]).map((row) => row.task_id);
/** The tasks the engine counts on the branch at a commit: the candidates it names for a check that failed there and never passed. */
function engineTasksAt(pullRequest: string, commitSha: string, name: string): string[] {
  const id = fail(pullRequest, name, commitSha, "2099-12-31T00:00:00Z");
  return idsOf(queries.failedChecks(300).find((check) => check.id === id)!.may_come_from).sort();
}

describe("the tasks a branch review covers", () => {
  const DAY = "2099-01-01";

  test("at a merge of the base made by hand are those folded before it, whether or not a fold is on it yet", () => {
    const made = store.backdated(ended(1), () => branch(1, ["aaa"]));
    const judged = review(made.feature, "hand", "pass", ended(2));
    expect(covered(judged)).toEqual(made.tasks);
    const later = fold(made, "bbb", ended(3), "hand");
    expect(covered(judged)).toEqual(made.tasks);
    expect(covered(judged)).not.toContain(later);
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { total: 1 }, reviewedWithBranch: 1, withoutReview: 1 });
  });

  test("at the reviewed tip a merged branch was reopened at are still the merged round's", () => {
    const { feature, tasks } = store.backdated(ended(1), () => branch(1, ["aaa", "bbb"]));
    const judged = review(feature, "bbb", "pass", ended(2));
    reopenMerged(feature, "bbb", "bbb");
    expect(covered(judged)).toEqual(tasks);
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { total: 2 }, reviewedWithBranch: 2, withoutReview: 0 });
  });

  test("are the engine's own at each kind of commit", () => {
    const cases: { name: string; pullRequest: string; commitSha: string; reviewId: string; tasks: string[] }[] = [];
    const judge = (name: string, { feature, pullRequest }: { feature: string; pullRequest: string }, commitSha: string, hour: number, tasks: (string | undefined)[]) =>
      cases.push({ name, pullRequest, commitSha, reviewId: review(feature, commitSha, "pass", ended(hour)), tasks: tasks as string[] });
    const start = (number: number, commits: string[]) => store.backdated(ended(1), () => branch(number, commits));
    const showHead = ({ pullRequest }: { pullRequest: string }, commit: string, hour: number) =>
      store.backdated(ended(hour), () => store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { remote_id: pullRequest, head_commit: commit }));

    const folds = start(1, ["a1", "a2", "a3"]);
    judge("a fold", folds, "a2", 2, folds.tasks.slice(0, 2));

    const recordedMerge = start(2, ["b1"]);
    store.updateFeature(PLANNER, recordedMerge.feature, { baseMergedCommit: "base2" }, { from: "b1", to: "b-merge", how: "merge" });
    fold(recordedMerge, "b2", ended(2), "b-merge");
    judge("a recorded merge of the base", recordedMerge, "b-merge", 3, recordedMerge.tasks);

    const foldedOn = start(3, ["c1"]);
    fold(foldedOn, "c2", ended(3), "c-hand");
    judge("a hand-made merge first seen after the fold put on it", foldedOn, "c-hand", 4, foldedOn.tasks);

    const loose = start(4, ["d1"]);
    fold(loose, "d2", ended(3));
    judge("a hand-made merge with no fold on it", loose, "d-hand", 4, [...loose.tasks, store.listFeatureTasks(loose.feature)[1]!.id]);

    const shown = start(5, ["e1"]);
    showHead(shown, "e-hand", 2);
    fold(shown, "e2", ended(3));
    judge("a hand-made merge the pull request showed before the review", shown, "e-hand", 4, shown.tasks);

    const early = start(6, ["f1"]);
    judge("a commit seen before any fold", early, "f-hand", 0, []);

    const reopened = start(7, ["g1"]);
    reopenMerged(reopened.feature, "g1", "g1");
    judge("the tip a merged branch was reopened at", reopened, "g1", 2, reopened.tasks);
    const next = fold(reopened, "g2", ended(3), "g1");
    judge("a fold of the round after a merge", reopened, "g2", 4, [next]);
    judge("a hand-made merge of the round after a merge", reopened, "g-hand", 4, [next]);

    const refolded = start(8, ["h1", "h2"]);
    store.backdated(ended(3), () => {
      store.updateTask(PLANNER, refolded.tasks[0]!, { state: "in_progress", move: { cause: "human_feedback", causeRef: null } });
      store.updateTask(PLANNER, refolded.tasks[0]!, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "h3", foldedFrom: "h2" });
    });
    judge("a task folded twice", refolded, "h3", 4, refolded.tasks);

    const byDashboard = cases.map(({ name, reviewId }) => [name, covered(reviewId)]);
    expect(byDashboard).toEqual(cases.map(({ name, tasks }) => [name, [...tasks].sort()]));
    expect(byDashboard).toEqual(cases.map(({ name, pullRequest, commitSha }) => [name, engineTasksAt(pullRequest, commitSha, name)]));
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
      tasks: { failedAfter: { count: 0, total: 3, interval: { low: 0, high: expect.any(Number) } }, reviewedAlone: 0, reviewedWithBranch: 3, withoutReview: 0 },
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

  test("a task reviewed alone, two reviewed with their branch and one no review covers each land in their figure", () => {
    const { feature, tasks: [alone, , , uncovered], pullRequest } = store.backdated(ended(1), () => branch(1, ["aaa", "bbb", "ccc", "ddd"]));
    store.backdated(ended(2), () => store.appendReview(REVIEWER, { taskId: alone, commitSha: "own", verdict: "pass" }));
    review(feature, "ccc", "pass", ended(2));
    fail(pullRequest, "lint", "bbb", ended(3));
    expect(quality(DAY, DAY).remoteFailures.tasks).toEqual({ failedAfter: { count: 2, total: 3, interval: { low: expect.any(Number), high: expect.any(Number) } }, reviewedAlone: 1, reviewedWithBranch: 2, withoutReview: 1 });
    expect(quality(DAY, DAY, "shop").remoteFailures.tasks).toMatchObject({ failedAfter: { total: 0 }, withoutReview: 0 });
    store.backdated(ended(4), () => store.appendReview(REVIEWER, { taskId: uncovered, commitSha: "own", verdict: "pass" }));
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { count: 2, total: 4 }, reviewedAlone: 2, reviewedWithBranch: 2, withoutReview: 0 });
  });

  test("a branch review counts in the period it passed in, and a later failed one before the failure takes its tasks out", () => {
    const { feature, tasks, pullRequest } = store.backdated(ended(1), () => branch(1, ["aaa", "bbb"]));
    review(feature, "bbb", "pass", ended(2));
    review(feature, "aaa", "fail", ended(3));
    const check = fail(pullRequest, "lint", "bbb", ended(4));
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { count: 1, total: 2 }, reviewedAlone: 0, reviewedWithBranch: 2 });
    store.backdated("2099-01-05T00:00:00Z", () => store.updateTask(PLANNER, tasks[1]!, { state: "in_progress", move: { cause: "failed_check", causeRef: check } }));
    expect(quality(DAY, DAY).remoteFailures.tasks.failedAfter).toMatchObject({ count: 1, total: 2 });
    expect(quality("2099-01-02", "2099-01-05").remoteFailures.tasks).toMatchObject({ failedAfter: { total: 0 }, reviewedWithBranch: 0, withoutReview: 0 });
  });

  test("a branch review of a merge of the base branch covers the tasks folded before it, and keeps covering one that went back to work", () => {
    const { feature, issueId, tasks: [task] } = store.backdated(ended(1), () => branch(1, ["aaa"]));
    store.updateFeature(PLANNER, feature, { baseMergedCommit: "base2" }, { from: "aaa", to: "merge", how: "merge" });
    const later = store.appendTask(PLANNER, { issueId, title: "Later", featureId: feature, state: "in_progress", repo: "tools" });
    store.backdated(ended(3), () => store.updateTask(PLANNER, later, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "bbb" }));
    review(feature, "merge", "pass", ended(4));
    store.backdated(ended(5), () => store.updateTask(PLANNER, task!, { state: "in_progress", move: { cause: "failed_check", causeRef: null } }));
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { count: 1, total: 1 }, reviewedWithBranch: 1, withoutReview: 1 });
  });

  test("a review of a branch reopened after its merge covers the new round's tasks, not the merged round's", () => {
    const { feature, issueId } = store.backdated(ended(1), () => branch(1, ["aaa"]));
    store.updateFeature(PLANNER, feature, { state: "open" }, { from: "aaa", to: "base2", how: "moved_to_base", reopened_from: "merged" });
    const next = store.appendTask(PLANNER, { issueId, title: "Next round", featureId: feature, state: "in_progress", repo: "tools" });
    store.backdated(ended(2), () => store.updateTask(PLANNER, next, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "bbb" }));
    review(feature, "bbb", "pass", ended(3));
    expect(quality(DAY, DAY).remoteFailures.tasks).toMatchObject({ failedAfter: { total: 1 }, reviewedWithBranch: 1, withoutReview: 1 });
  });

  test("a finished task that only failed reviews cover, or whose branch was reviewed at an unknown commit seen before its fold, is left out and counted once", () => {
    const { feature, tasks } = store.backdated(ended(1), () => branch(1, ["aaa", "bbb", "ccc"]));
    review(feature, "ccc", "fail", ended(2));
    review(feature, "unknown", "pass", ended(0));
    store.backdated(ended(2), () => {
      store.updateTask(PLANNER, tasks[1]!, { state: "in_progress", move: { cause: "human_feedback", causeRef: null } });
      store.updateTask(PLANNER, tasks[1]!, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "ddd" });
    });
    expect(quality(DAY, DAY).remoteFailures.tasks).toEqual({ failedAfter: { count: 0, total: 0, interval: null }, reviewedAlone: 0, reviewedWithBranch: 0, withoutReview: 3 });
    expect(quality("2098-01-01", "2098-12-31").remoteFailures.tasks.withoutReview).toBe(0);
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
  const words: Record<FailedCheckEnding, string> = { fixed: "fixed", rerun: "passed on a rerun", merged_red: "merged while failing", closed: "closed while failing", open: "still failing" };
  const looks = [...Object.keys(words), null].map((ending) => STATUS[endingStatus(ending)]);
  expect(looks.map((look) => look?.word)).toEqual([...Object.values(words), "not known yet"]);
  expect(new Set(looks.map((look) => look.icon)).size).toBe(looks.length);
});
