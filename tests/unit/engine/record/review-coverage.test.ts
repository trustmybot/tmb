// The tasks a review of a feature branch covers, at each kind of commit the branch can be reviewed at, and that a
// failed check on the same commit may come from the same ones.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Actor, pageFailedCheckWork, PANEL_REPORT, type Store, type Task, tasksOfBranchReviews } from "../../../../src/engine/record/index.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const url = (number: number) => `https://github.com/o/r/pull/${number}`;
const ended = (hour: number) => `2099-01-01T0${hour}:00:00Z`;

let record: TestRecord;
let store: Store;

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  store.registerRepo(HUMAN, "tools");
});
afterEach(() => record.close());

type Branch = { feature: string; issueId: string; pullRequest: string };

/** Folds one more task into a branch, on the tip `foldedFrom` when given. */
function fold({ feature, issueId }: Omit<Branch, "pullRequest">, commitSha: string, at: string, foldedFrom?: string): string {
  return store.backdated(at, () => {
    const task = store.appendTask(PLANNER, { issueId, title: `Task ${commitSha}`, featureId: feature, state: "in_progress", repo: "tools" });
    store.updateTask(PLANNER, task, { state: "done", move: { cause: "folded", causeRef: null }, commitSha, foldedFrom });
    return task;
  });
}
/** Opens a pull request of the feature branch and gives its id. */
function openPullRequest(feature: string, number: number): string {
  store.updateFeature(PLANNER, feature, { prUrl: url(number), state: "pr_open" });
  return store.mirror.pullRequestAt(url(number))!.id;
}
/** A feature branch with an open pull request and one task folded per commit, all in the first hour. */
function start(number: number, commits: string[]): Branch & { tasks: string[] } {
  return store.backdated(ended(1), () => {
    const feature = store.createFeature(PLANNER, { name: `feat/${number}`, baseBranch: "dev", baseCommit: "base", repo: "tools" });
    const pullRequest = openPullRequest(feature, number);
    const issueId = store.createIssue(PLANNER, { title: "Goal", repoId: store.registerRepo(HUMAN, "tools") });
    return { feature, issueId, pullRequest, tasks: commits.map((commit) => fold({ feature, issueId }, commit, ended(1))) };
  });
}
const review = (featureId: string, commitSha: string, hour: number, verdict = "pass") => store.backdated(ended(hour), () => store.appendReview(REVIEWER, { featureId, commitSha, verdict }));
const reopenMerged = (feature: string, from: string, to: string) => store.updateFeature(PLANNER, feature, { state: "open" }, { from, to, how: "moved_to_base", reopened_from: "merged" });
const showHead = ({ pullRequest }: { pullRequest: string }, commit: string, hour: number) =>
  store.backdated(ended(hour), () => store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { remote_id: pullRequest, head_commit: commit }));
const fail = (pullRequest: string, name: string, headCommit: string, endedAt: string) =>
  store.recordFailedChecks(SYNCER, pullRequest, [{ remoteId: name, name, headCommit, conclusion: "failure", endedAt, url: null }]);

const idsOf = (tasks: Task[]) => tasks.map((task) => task.id);
const covered = (reviewId: string) => idsOf(tasksOfBranchReviews(store).find(({ review }) => review.id === reviewId)!.tasks);
/** The tasks a recorded failed check may come from. */
const candidatesOf = (name: string) => pageFailedCheckWork(store, { limit: 300, offset: 0 }).checks.find(({ check }) => check.name === name)!.mayComeFrom.map(({ task }) => task.id);

describe("the tasks a branch review covers", () => {
  test("are given for each review of a feature branch, whatever its verdict, and for none that names its task", () => {
    expect(tasksOfBranchReviews(store)).toEqual([]);
    const { feature, tasks } = start(1, ["aaa", "bbb"]);
    store.appendReview(REVIEWER, { taskId: tasks[0], commitSha: "aaa", verdict: "pass" });
    const [first, second] = [review(feature, "aaa", 2, "fail"), review(feature, "bbb", 3)];
    expect(tasksOfBranchReviews(store).map(({ review, tasks }) => [review.id, idsOf(tasks)])).toEqual([[first, tasks.slice(0, 1)], [second, tasks]]);
  });

  test("at a merge of the base made by hand are those folded before it, whether or not a fold is on it yet", () => {
    const made = start(1, ["aaa"]);
    const judged = review(made.feature, "hand", 2);
    expect(covered(judged)).toEqual(made.tasks);
    fold(made, "bbb", ended(3), "hand");
    expect(covered(judged)).toEqual(made.tasks);
  });

  test("at the reviewed tip a merged branch was reopened at are still the merged round's", () => {
    const { feature, tasks } = start(1, ["aaa", "bbb"]);
    const judged = review(feature, "bbb", 2);
    reopenMerged(feature, "bbb", "bbb");
    expect(covered(judged)).toEqual(tasks);
  });

  test("are those a failed check that never passed may come from, at each kind of commit", () => {
    const cases: { name: string; pullRequest: string; commitSha: string; reviewId: string; tasks: string[] }[] = [];
    const judge = (name: string, { feature, pullRequest }: Branch, commitSha: string, hour: number, tasks: string[]) =>
      cases.push({ name, pullRequest, commitSha, reviewId: review(feature, commitSha, hour), tasks });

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
    const looseFold = fold(loose, "d2", ended(3));
    judge("a hand-made merge with no fold on it", loose, "d-hand", 4, [...loose.tasks, looseFold]);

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

    expect(cases.map(({ name, reviewId }) => [name, covered(reviewId)])).toEqual(cases.map(({ name, tasks }) => [name, tasks]));
    for (const { name, pullRequest, commitSha } of cases) fail(pullRequest, name, commitSha, "2099-12-31T00:00:00Z");
    expect(cases.map(({ name }) => [name, candidatesOf(name)])).toEqual(cases.map(({ name, tasks }) => [name, tasks]));
  });

  test("leave a panel report out, and at a hand-made merge a panel reported on are those folded before the report", () => {
    const made = start(1, ["aaa"]);
    store.backdated(ended(2), () => store.appendReview(REVIEWER, { featureId: made.feature, commitSha: "hand", verdict: PANEL_REPORT, runId: store.appendRun(REVIEWER, { role: "reviewer" }) }));
    expect(tasksOfBranchReviews(store)).toEqual([]);
    fold(made, "bbb", ended(3));
    expect(covered(review(made.feature, "hand", 4))).toEqual(made.tasks);
  });

  test("at a commit that is no known tip go by its earliest sighting on any of the branch's pull requests, as a failed check does", () => {
    const sightings: Record<string, (otherPullRequest: string) => void> = {
      head: (pullRequest) => showHead({ pullRequest }, "head-hand", 2),
      check: (pullRequest) => void fail(pullRequest, "seen first", "check-hand", ended(2)),
    };
    Object.entries(sightings).forEach(([kind, show], index) => {
      const made = start(10 * index + 1, [`${kind}-a`]);
      const other = openPullRequest(made.feature, 10 * index + 2);
      show(other);
      fold(made, `${kind}-b`, ended(3));
      // On the pull request that shows the commit only after the second fold.
      fail(made.pullRequest, `later ${kind}`, `${kind}-hand`, ended(4));
      expect(candidatesOf(`later ${kind}`)).toEqual(made.tasks);
      expect(covered(review(made.feature, `${kind}-hand`, 5))).toEqual(made.tasks);
    });
  });
});
