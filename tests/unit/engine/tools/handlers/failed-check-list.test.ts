// failed_check_list and the read behind it (trustmybot/tmb#886): each failed check leads to the tasks it may
// come from, their worker runs and the review that had passed its commit. Built on a record alone, no git.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import { type Actor, pageFailedCheckWork, type Store } from "../../../../../src/engine/record/index.ts";
import { type FailedCheckList, HandlerError, OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "h" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const LATER = "2099-01-01T00:00:00Z";
const url = (number: number) => `https://github.com/o/r/pull/${number}`;

let dir: string;
let store: Store;
let issueId: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-failed-check-list-"));
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  issueId = store.createIssue(PLANNER, { title: "The goal" });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const list = (input: Record<string, unknown> = {}) => OPERATIONS.failed_check_list.run(store, PLANNER, input) as FailedCheckList;
/** The failure with this remote id, as the tool lists it alone. */
const only = (remoteId: string) => list({ id: pageFailedCheckWork(store, { limit: 100, offset: 0 }).checks.find((each) => each.check.remoteId === remoteId)!.check.id }).failedChecks[0]!;
const candidates = (remoteId: string) => only(remoteId).mayComeFrom.map((each) => each.task);

function branch(number = 1): { feature: string; pullRequest: string } {
  const feature = store.createFeature(PLANNER, { name: `feat/${number}`, baseBranch: "dev", baseCommit: "base000" });
  store.updateFeature(PLANNER, feature, { prUrl: url(number), state: "pr_open" });
  return { feature, pullRequest: store.mirror.pullRequestAt(url(number))!.id };
}
/** A pull request tmb did not open. */
const foreign = (number: number, author: string | null) =>
  store.mirror.createMirrored(SYNCER, "pull_request", { url: url(number), repo_id: store.mirror.repoId(SYNCER, "."), state: "open", author, remote: "github.com/o/r", remote_id: `P${number}` });
/** A task folded into the branch at `commit`, with one worker run. */
function fold(featureId: string, commit: string): { task: string; run: string } {
  const task = store.appendTask(PLANNER, { issueId, title: commit, featureId, state: "in_progress" });
  const run = store.appendRun(WORKER, { taskId: task, role: "worker" });
  store.updateTask(WORKER, task, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: commit });
  return { task, run };
}
/** The syncer reads a head commit and its checks; the row has its remote id, as after a first poll. */
const checksAt = (pullRequest: string, head_commit: string, checks: string) => store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { remote_id: `R${pullRequest}`, head_commit, checks });
const fail = (pullRequest: string, remoteId: string, headCommit: string, endedAt: string | null = LATER, name = "test") =>
  store.recordFailedChecks(SYNCER, pullRequest, [{ remoteId, name, headCommit, conclusion: "failure", endedAt, url: `https://ci.example/${remoteId}` }]);

describe("the tasks a failed check may come from", () => {
  test("with nothing known to have passed, every task folded by the failing commit; a later fold is left out", () => {
    const { feature, pullRequest } = branch();
    const [a, b] = [fold(feature, "aaa"), fold(feature, "bbb")];
    fold(feature, "ccc");
    fail(pullRequest, "CR1", "bbb");
    expect(only("CR1")).toMatchObject({ linked: true, passedAt: null, mayComeFrom: [{ task: a.task, workerRuns: [{ id: a.run }] }, { task: b.task, workerRuns: [{ id: b.run }] }] });
    expect(only("CR1").mayComeFrom).toHaveLength(2);
  });

  test("only those folded since the checks last passed; a pass on the failing commit itself, or a later one, narrows nothing", () => {
    const { feature, pullRequest } = branch();
    fold(feature, "aaa");
    checksAt(pullRequest, "aaa", "success");
    const [b, c] = [fold(feature, "bbb"), fold(feature, "ccc")];
    fail(pullRequest, "CR1", "bbb");
    fail(pullRequest, "CR2", "ccc");
    checksAt(pullRequest, "ccc", "success");
    fold(feature, "ddd");
    checksAt(pullRequest, "ddd", "success");
    expect(candidates("CR1")).toEqual([b.task]);
    expect(candidates("CR2")).toEqual([b.task, c.task]);
    expect(only("CR2").passedAt).toBe("aaa");
  });

  test("a merge of the base branch is its own tip: a failure on it after a pass has no candidate, and says what passed", () => {
    const { feature, pullRequest } = branch();
    const a = fold(feature, "aaa");
    store.updateFeature(PLANNER, feature, { baseMergedCommit: "base111" }, { from: "aaa", to: "mmm", how: "merge" });
    fail(pullRequest, "CR1", "mmm");
    expect(candidates("CR1")).toEqual([a.task]);
    checksAt(pullRequest, "aaa", "success");
    expect(only("CR1")).toMatchObject({ linked: true, mayComeFrom: [], passedAt: "aaa" });
  });

  test("a commit tmb did not make is placed by when the record first shows it", () => {
    const { feature, pullRequest } = branch();
    const a = fold(feature, "aaa");
    fail(pullRequest, "CR1", "xxx");
    fail(pullRequest, "CR0", "yyy", "2020-01-01T00:00:00Z");
    expect(candidates("CR1")).toEqual([a.task]);
    expect(candidates("CR0")).toEqual([]);
  });

  test("a task reopened and folded again is a candidate at each of its folds", () => {
    const { feature, pullRequest } = branch();
    const a = fold(feature, "aaa");
    checksAt(pullRequest, "aaa", "success");
    store.updateTask(PLANNER, a.task, { state: "in_progress", move: { cause: "reopened", causeRef: a.task, note: "again" } });
    store.updateTask(WORKER, a.task, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "aa2" });
    fail(pullRequest, "CR0", "aaa");
    fail(pullRequest, "CR1", "aa2");
    expect([candidates("CR0"), candidates("CR1")]).toEqual([[a.task], [a.task]]);
  });

  test("a merged round's tasks are no candidates once the branch is started again", () => {
    const { feature, pullRequest } = branch();
    fold(feature, "aaa");
    store.updateFeature(PLANNER, feature, { state: "open", baseCommit: "base111" }, { reopened: true, reopened_from: "merged", from: "aaa", to: "base111", how: "moved_to_base" });
    const b = fold(feature, "bbb");
    fail(pullRequest, "CR1", "bbb");
    expect(candidates("CR1")).toEqual([b.task]);
  });

  test("a task's own pull request gives that task; one with neither is not tied to local work", () => {
    const task = store.appendTask(PLANNER, { issueId, title: "alone", kind: "docs", state: "in_review", commitSha: "aaa" });
    store.updateTask(PLANNER, task, { prUrl: url(2) });
    fail(store.mirror.pullRequestAt(url(2))!.id, "CR1", "aaa");
    expect(only("CR1")).toMatchObject({ linked: true, mayComeFrom: [{ task, kind: "docs", title: "alone", workerRuns: [] }] });

    fail(foreign(3, "octocat"), "CR2", "zzz");
    expect(only("CR2")).toMatchObject({ pullRequest: url(3), linked: false, mayComeFrom: [], passedReviews: [], passedAt: null });
  });
});

test("the review that had passed the failing commit gives its reviewer run, a carried one through the review it came from; a fail, another commit and a later pass do not", () => {
  const { feature, pullRequest } = branch();
  fold(feature, "aaa");
  const run = store.appendRun(REVIEWER, { featureId: feature, role: "reviewer" });
  const judged = store.appendReview(REVIEWER, { featureId: feature, commitSha: "old", verdict: "pass", runId: run });
  store.appendReview(REVIEWER, { featureId: feature, commitSha: "aaa", verdict: "fail" });
  const carried = store.appendReview(REVIEWER, { featureId: feature, commitSha: "aaa", verdict: "pass", carriedFrom: judged });
  fail(pullRequest, "CR1", "aaa");
  fail(pullRequest, "CR0", "aaa", "2020-01-01T00:00:00Z");
  expect(only("CR1").passedReviews).toEqual([{ id: carried, at: expect.any(String), reviewerRun: { id: run, outcome: null } }]);
  expect(only("CR0").passedReviews).toEqual([]);
});

describe("whose a failed check is, apart from whether it is linked", () => {
  /** One failure on a pull request tmb opened, and on one each by the account, by another author and by one the record does not name. */
  const ours = () => {
    fail(branch(1).pullRequest, "tmb", "aaa");
    fail(foreign(2, "Some-Account"), "account", "bbb");
    fail(foreign(3, "octocat"), "other", "ccc");
    fail(foreign(4, null), "unnamed", "ddd");
    return () => Object.fromEntries(["tmb", "account", "other", "unnamed"].map((id) => [id, only(id).ours]));
  };

  test("true for what tmb opened and for the account's, whatever the case of its login; false for another author's; null with no author on the row", () => {
    const read = ours();
    writeSetting(store, { kind: "human" }, "account", "some-account");
    expect(read()).toEqual({ tmb: true, account: true, other: false, unnamed: null });
    expect(only("account").linked).toBe(false);
  });

  test("null with no account set, but for what tmb opened", () => {
    expect(ours()()).toEqual({ tmb: true, account: null, other: null, unnamed: null });
  });
});

describe("the list", () => {
  test("is newest failure first, by pull request number or address, in pages, and writes nothing", () => {
    const [first, second] = [branch(1).pullRequest, branch(2).pullRequest];
    fail(first, "CR1", "aaa", "2026-12-20T00:00:00Z", "newer");
    fail(second, "CR2", "bbb", "2026-12-01T00:00:00Z", "older");
    fail(first, "CR3", "aaa", "2026-12-10T00:00:00Z", "middle");
    const newest = store.newestEventId();
    const names = (input?: Record<string, unknown>) => list(input).failedChecks.map((each) => each.name);
    expect(names()).toEqual(["newer", "middle", "older"]);
    for (const pull_request of ["1", "#1", url(1)]) expect(names({ pull_request })).toEqual(["newer", "middle"]);
    expect(list({ limit: 2 })).toMatchObject({ total: 3, nextOffset: 2, more: "1 more failed checks are not shown; list again with offset 2 for the next ones." });
    expect(names({ offset: 2 })).toEqual(["older"]);
    expect(store.newestEventId()).toBe(newest);
  });

  test("is empty for a pull request with no failure, and refuses one, or a failed check, the record does not hold", () => {
    branch(1);
    expect(list({ pull_request: "1" })).toEqual({ failedChecks: [], total: 0 });
    for (const input of [{ pull_request: "9" }, { pull_request: url(9) }, { id: "01KA0000000000000000000000" }, { pull_request: "one" }]) expect(() => list(input)).toThrow(HandlerError);
  });
});
