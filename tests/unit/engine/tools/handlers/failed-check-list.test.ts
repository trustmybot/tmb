// failed_check_list and the read behind it (trustmybot/tmb#886): each failed check leads to the tasks it may
// come from, their worker runs and the review that had passed its commit. Built on a record alone, no git.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { keepOutcomes, type TestOutcomes } from "../../../../../src/engine/gates/pr-tests.ts";
import { type Actor, FAILURE_NAME_CHARS_MAX, pageFailedCheckWork, type PassesAround, type Store } from "../../../../../src/engine/record/index.ts";
import { type FailedCheckList, HandlerError, OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import type { TaskHistory } from "../../../../../src/engine/tools/handlers/trail.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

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
  const opened = openCopiedProjectStore(dir);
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
function fold(featureId: string, commit: string, from?: string): { task: string; run: string } {
  const task = store.appendTask(PLANNER, { issueId, title: commit, featureId, state: "in_progress" });
  const run = store.appendRun(WORKER, { taskId: task, role: "worker" });
  store.updateTask(WORKER, task, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: commit, foldedFrom: from });
  return { task, run };
}
/** The syncer reads a head commit and its checks; the row has its remote id, as after a first poll. */
const checksAt = (pullRequest: string, head_commit: string, checks: string) => store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { remote_id: `R${pullRequest}`, head_commit, checks });
const fail = (pullRequest: string, remoteId: string, headCommit: string, endedAt: string | null = LATER, name = "test") =>
  store.recordFailedChecks(SYNCER, pullRequest, [{ remoteId, name, headCommit, conclusion: "failure", endedAt, url: `https://ci.example/${remoteId}` }]);

const idOf = (remoteId: string) => pageFailedCheckWork(store, { limit: 100, offset: 0 }).checks.find((each) => each.check.remoteId === remoteId)!.check.id;
const passes = (remoteId: string, found: Partial<PassesAround>) => store.failedChecks.recordPasses(SYNCER, idOf(remoteId), { nextPass: null, lastPass: null, noPass: false, ...found });
const move = (pullRequest: string, state: "merged" | "closed") => store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { remote_id: `R${pullRequest}`, state });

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

  test("this check's own last pass narrows them, though the pull request's result as a whole never passed; one on a commit tmb did not make leaves them to that result", () => {
    const { feature, pullRequest } = branch();
    const a = fold(feature, "aaa");
    checksAt(pullRequest, "aaa", "failure");
    const b = fold(feature, "bbb");
    fail(pullRequest, "CR1", "bbb");
    expect(candidates("CR1")).toEqual([a.task, b.task]);
    passes("CR1", { lastPass: { commit: "zzz", at: LATER } });
    expect(candidates("CR1")).toEqual([a.task, b.task]);
    passes("CR1", { lastPass: { commit: "aaa", at: LATER } });
    expect(only("CR1")).toMatchObject({ passedAt: "aaa", lastPass: { commit: "aaa", at: LATER }, mayComeFrom: [{ task: b.task }] });
    expect(only("CR1").mayComeFrom).toHaveLength(1);
    // Passed and then failed on one commit: no task came between.
    passes("CR1", { lastPass: { commit: "bbb", at: LATER } });
    expect(only("CR1")).toMatchObject({ passedAt: "bbb", mayComeFrom: [] });
  });

  test("a commit a fold was put on that tmb did not make comes right before that fold, so a pass on it counts", () => {
    const { feature, pullRequest } = branch();
    fold(feature, "aaa", "base000");
    checksAt(pullRequest, "mmm", "success");
    const c = fold(feature, "ccc", "mmm");
    fail(pullRequest, "CR1", "ccc");
    expect(only("CR1")).toMatchObject({ passedAt: "mmm", mayComeFrom: [{ task: c.task }] });
    expect(only("CR1").mayComeFrom).toHaveLength(1);
  });

  test("a base merge the former feature_update recorded is its own tip: a failure on it after a pass has no candidate", () => {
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

  test("an abandoned branch's failure still names the tasks it may come from", () => {
    const { feature, pullRequest } = branch();
    const a = fold(feature, "aaa");
    fail(pullRequest, "CR1", "aaa");
    store.updateFeature(PLANNER, feature, { state: "abandoned" });
    expect(only("CR1")).toMatchObject({ linked: true, mayComeFrom: [{ task: a.task, workerRuns: [{ id: a.run }] }], fixedBy: [] });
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

describe("the review that had passed the failing commit", () => {
  const review = (featureId: string, commitSha: string, verdict: string, at: string, more: { runId?: string; carriedFrom?: string } = {}) =>
    store.backdated(at, () => store.appendReview(REVIEWER, { featureId, commitSha, verdict, ...more }));
  const day = (number: number) => `2026-01-0${number}T00:00:00Z`;

  test("gives its reviewer run, a carried one through the review it came from", () => {
    const { feature, pullRequest } = branch();
    const run = store.appendRun(REVIEWER, { featureId: feature, role: "reviewer" });
    const judged = review(feature, "old", "pass", day(1), { runId: run });
    const carried = review(feature, "aaa", "pass", day(2), { carriedFrom: judged });
    fail(pullRequest, "CR1", "aaa", day(3));
    expect(only("CR1").passedReviews).toEqual([{ id: carried, at: expect.any(String), reviewerRun: { id: run, outcome: null } }]);
  });

  test("is the branch's latest verdict before the check ended: a fail after a pass takes it back, a pass after a fail stands, and a later one counts for nothing", () => {
    const { feature, pullRequest } = branch();
    fail(pullRequest, "CR0", "aaa", day(1));
    fail(pullRequest, "CR1", "aaa", day(3));
    fail(pullRequest, "CR2", "aaa", day(5));
    fail(pullRequest, "CR3", "aaa", day(7));
    const first = review(feature, "aaa", "pass", day(2));
    review(feature, "aaa", "fail", day(4));
    const again = review(feature, "aaa", "pass", day(6));
    review(feature, "bbb", "fail", day(6));
    expect(["CR0", "CR1", "CR2", "CR3"].map((id) => only(id).passedReviews.map((each) => each.id))).toEqual([[], [first], [], [again]]);
  });

  test("is of the same branch: another branch's verdict on the commit counts for nothing", () => {
    const { pullRequest } = branch(1);
    review(branch(2).feature, "aaa", "pass", day(1));
    fail(pullRequest, "CR1", "aaa", day(3));
    expect(only("CR1").passedReviews).toEqual([]);
  });

  test("with no end time from the remote, counts the verdicts given before the record took the failure in", () => {
    const { feature, pullRequest } = branch();
    const passed = review(feature, "aaa", "pass", day(1));
    fail(pullRequest, "CR1", "aaa", null);
    review(feature, "aaa", "fail", LATER);
    expect(only("CR1").passedReviews.map((each) => each.id)).toEqual([passed]);
  });
});

describe("the tasks started to fix a failed check", () => {
  const idOf = (remoteId: string) => only(remoteId).id;
  const fix = (featureId: string, remoteId: string, kind = "code") =>
    store.appendTask(PLANNER, { issueId, title: `fix ${remoteId}`, featureId, kind, state: "in_progress", move: { cause: "failed_check", causeRef: idOf(remoteId) } });

  test("are those whose cause names it, each once with its kind and worker runs, apart from the ones it may come from", () => {
    const { feature, pullRequest } = branch();
    const broke = fold(feature, "aaa");
    fail(pullRequest, "CR1", "aaa");
    fail(pullRequest, "CR2", "aaa");
    const task = fix(feature, "CR1");
    const run = store.appendRun(WORKER, { taskId: task, role: "worker" });
    store.updateTask(PLANNER, task, { state: "in_progress", move: { cause: "failed_check", causeRef: idOf("CR1"), note: "again" } });
    const docs = fix(feature, "CR1", "docs");
    expect(only("CR1").fixedBy).toEqual([
      { task, kind: "code", title: "fix CR1", workerRuns: [{ id: run, outcome: null }] },
      { task: docs, kind: "docs", title: "fix CR1", workerRuns: [] },
    ]);
    expect(candidates("CR1")).toEqual([broke.task]);
    expect(only("CR2").fixedBy).toEqual([]);
  });

  test("escaped_review lists each failure whose commit the review had passed, with the tasks that fix it or none, and counts them", () => {
    const { feature, pullRequest } = branch();
    store.appendReview(REVIEWER, { featureId: feature, commitSha: "aaa", verdict: "pass" });
    store.appendReview(REVIEWER, { featureId: feature, commitSha: "ccc", verdict: "pass" });
    store.appendReview(REVIEWER, { featureId: feature, commitSha: "ccc", verdict: "fail" });
    for (const [remoteId, commit] of [["fixed", "aaa"], ["not reviewed", "bbb"], ["review failed", "ccc"], ["not fixed", "aaa"]] as const) fail(pullRequest, remoteId, commit, LATER, remoteId);
    const task = fix(feature, "fixed");
    fix(feature, "not reviewed");
    fix(feature, "review failed");
    const escaped = list({ escaped_review: true });
    expect(escaped.failedChecks.map((each) => [each.name, each.fixedBy.map((by) => by.task)])).toEqual([["not fixed", []], ["fixed", [task]]]);
    expect(escaped.total).toBe(2);
    expect(list({ escaped_review: true, pull_request: "1" }).total).toBe(2);
    branch(2);
    expect(list({ escaped_review: true, pull_request: "2" }).total).toBe(0);
    expect(list({ escaped_review: false }).total).toBe(4);
  });

  test("escaped_review filters the whole set before it cuts a page", () => {
    const { feature, pullRequest } = branch();
    store.appendReview(REVIEWER, { featureId: feature, commitSha: "aaa", verdict: "pass" });
    // Newest first: each escaped failure is behind one that is not.
    for (const [index, name] of ["e1", "n1", "e2", "n2", "e3", "n3"].entries()) fail(pullRequest, name, name.startsWith("e") ? "aaa" : "bbb", `2099-01-0${index + 1}T00:00:00Z`, name);
    const names = (offset: number) => list({ escaped_review: true, limit: 2, offset }).failedChecks.map((each) => each.name);
    expect([names(0), names(2), names(3)]).toEqual([["e3", "e2"], ["e1"], []]);
    expect(list({ escaped_review: true, limit: 2 })).toMatchObject({ total: 3, nextOffset: 2 });
    expect(list({ escaped_review: true, limit: 2, offset: 2 })).not.toHaveProperty("nextOffset");
  });

  test("a failure of a pull request with no local work has none, no review and no escape", () => {
    fail(foreign(3, "octocat"), "CR1", "zzz");
    expect(only("CR1")).toMatchObject({ linked: false, fixedBy: [], passedReviews: [], mayComeFrom: [] });
    expect(list({ escaped_review: true }).total).toBe(0);
  });
});

describe("task_history", () => {
  const failedOf = (id: string) => (OPERATIONS.task_history.run(store, PLANNER, { id }) as TaskHistory).failedChecks;

  test("names the failures a task was started to fix and those it may have caused, not the branch's others, and none when it has none", () => {
    const { feature, pullRequest } = branch();
    const a = fold(feature, "aaa");
    checksAt(pullRequest, "aaa", "success");
    const b = fold(feature, "bbb");
    fail(pullRequest, "CR1", "bbb");
    const id = only("CR1").id;
    store.failedChecks.recordFailures(SYNCER, id, ["a > b"]);
    const fix = store.appendTask(PLANNER, { issueId, title: "fix", featureId: feature, state: "in_progress", move: { cause: "failed_check", causeRef: id } });
    const ref = { id, pullRequest: url(1), ranOn: "pull_request" as const, name: "test", conclusion: "failure", commit: "bbb", failures: ["a > b"] };
    expect(failedOf(b.task)).toEqual({ startedToFix: [], mayHaveCaused: [ref], more: expect.stringContaining("failed_check_list with id") });
    expect(failedOf(fix)).toMatchObject({ startedToFix: [ref], mayHaveCaused: [] });
    expect(failedOf(a.task)).toBeUndefined();
  });

  test("names a task's failures on its own pull request, the newest ten, and counts the rest", () => {
    const task = store.appendTask(PLANNER, { issueId, title: "alone", state: "in_review", commitSha: "aaa" });
    store.updateTask(PLANNER, task, { prUrl: url(2) });
    for (let day = 1; day <= 12; day++) fail(store.mirror.pullRequestAt(url(2))!.id, `CR${day}`, "aaa", `2026-12-${String(day).padStart(2, "0")}T00:00:00Z`, `check ${day}`);
    const failed = failedOf(task)!;
    expect(failed.mayHaveCaused.map((each) => each.name)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map((day) => `check ${day}`));
    expect(failed.more).toStartWith("2 older ones are not shown.");
  });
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

  test("true for each login of an account that names several", () => {
    const read = ours();
    writeSetting(store, { kind: "human" }, "account", ["some-account", "OctoCat"]);
    expect(read()).toEqual({ tmb: true, account: true, other: true, unnamed: null });
  });

  test("true for another author's that is linked by evidence", () => {
    writeSetting(store, { kind: "human" }, "account", "some-account");
    const pull = foreign(5, "octocat");
    store.mirror.updateMirrored(SYNCER, "pull_request", pull, { feature_id: branch(1).feature, link_source: "commit" });
    fail(pull, "evidence", "aaa");
    expect(only("evidence")).toMatchObject({ ours: true, linked: true });
  });

  test("null with no account set, but for what tmb opened", () => {
    expect(ours()()).toEqual({ tmb: true, account: null, other: null, unnamed: null });
  });
});

describe("how it ended, and where else the same check is red", () => {
  test("fixed, rerun, open, merged red and closed, and null while the last read of an ended pull request is still to come", () => {
    const { pullRequest } = branch();
    for (const id of ["later", "same", "none"]) fail(pullRequest, id, "aaa");
    passes("later", { nextPass: { commit: "bbb", at: LATER } });
    passes("same", { nextPass: { commit: "aaa", at: LATER } });
    expect(["later", "same", "none"].map((id) => only(id).ending)).toEqual(["fixed", "rerun", "open"]);
    expect(only("later").nextPass).toEqual({ commit: "bbb", at: LATER });
    move(pullRequest, "merged");
    expect(["later", "none"].map((id) => only(id).ending)).toEqual(["fixed", null]);
    passes("none", { noPass: true });
    expect(only("none").ending).toBe("merged_red");
    move(pullRequest, "closed");
    expect(only("none").ending).toBe("closed");
  });

  test("the other pull requests on which it was merged red or is still red, newest first, each once, with how many there are", () => {
    const day = (number: number) => `2026-12-${String(number).padStart(2, "0")}T00:00:00Z`;
    const red = (number: number, remoteId: string, name = "native") => {
      const { pullRequest } = branch(number);
      fail(pullRequest, remoteId, `c${number}`, day(number), name);
      return pullRequest;
    };
    for (const number of [1, 2, 3, 4, 5, 6]) {
      move(red(number, `R${number}`), "merged");
      passes(`R${number}`, { noPass: true });
    }
    const open = red(7, "R7");
    fail(open, "R7b", "c7b", day(8), "native");
    red(9, "R9");
    // None of these repeats it: another check, one fixed, one closed unmerged, and one open with no work of tmb's.
    red(10, "R10", "lint");
    red(11, "R11");
    passes("R11", { nextPass: { commit: "ok", at: LATER } });
    move(red(12, "R12"), "closed");
    passes("R12", { noPass: true });
    fail(foreign(13, "octocat"), "R13", "c13", day(13), "native");

    const { repeats } = only("R9");
    expect(repeats.total).toBe(7);
    expect(repeats.pullRequests.map((each) => [each.pullRequest, each.ending])).toEqual([[url(7), "open"], ...[6, 5, 4, 3].map((number) => [url(number), "merged_red"])]);
    expect(repeats.pullRequests[0]).toMatchObject({ failedCheck: idOf("R7b"), endedAt: day(8) });
    expect(only("R10").repeats).toEqual({ total: 0, pullRequests: [] });
  });

  test("once both name what failed inside them, a repeat is one that shares a name, however it ended, and says which; where either names none the check alone decides", () => {
    const named = (number: number, names: string[] | null, more: { name?: string; state?: "merged" | "closed"; ended?: Partial<PassesAround> } = {}) => {
      const { pullRequest } = branch(number);
      fail(pullRequest, `R${number}`, `c${number}`, `2026-12-${String(number).padStart(2, "0")}T00:00:00Z`, more.name);
      if (names !== null) store.failedChecks.recordFailures(SYNCER, idOf(`R${number}`), names);
      if (more.ended !== undefined) passes(`R${number}`, more.ended);
      if (more.state !== undefined) move(pullRequest, more.state);
    };
    const fixed = { nextPass: { commit: "ok", at: LATER } };
    named(1, ["a", "b", "c"]);
    named(2, ["c", "x", "a"], { ended: fixed });
    named(3, ["b"], { state: "merged", ended: { nextPass: { commit: "c3", at: LATER } } });
    named(4, ["b"], { state: "merged" });
    named(5, ["x"]); // Still red, on another test.
    named(6, ["a"], { name: "lint" });
    named(7, ["a"], { state: "closed", ended: fixed });
    named(8, null);
    named(9, []);
    named(10, [], { ended: fixed });
    fail(foreign(11, "octocat"), "R11", "c11");
    store.failedChecks.recordFailures(SYNCER, idOf("R11"), ["a"]);

    const repeats = (id: string) => only(id).repeats.pullRequests.map((each) => [each.pullRequest, each.ending, each.sharedFailures]);
    expect(repeats("R1")).toEqual([
      [url(9), "open", []],
      [url(8), "open", []],
      [url(4), null, ["b"]],
      [url(3), "rerun", ["b"]],
      [url(2), "fixed", ["c", "a"]],
    ]);
    // It names none itself: today's rule for every other, the fixed ones left out.
    expect(repeats("R8").map(([address]) => address)).toEqual([url(9), url(5), url(1)]);
    expect([only("R1").failures, only("R8").failures, only("R9").failures]).toEqual([["a", "b", "c"], null, []]);
  });

  test("a pull request of another repo is no repeat", () => {
    fail(branch(1).pullRequest, "R1", "aaa");
    const repo_id = store.mirror.repoId(SYNCER, "other");
    const elsewhere = store.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/o/other/pull/1", repo_id, state: "merged", remote: "github.com/o/other", remote_id: "PX" });
    fail(elsewhere, "R2", "bbb");
    passes("R2", { noPass: true });
    expect(only("R1").repeats.total).toBe(0);
  });
});

describe("how the review's tests ended for what failed", () => {
  const failing = (names: string[] | null, commit = "aaa") => {
    fail(branch().pullRequest, "CR1", commit);
    if (names !== null) store.failedChecks.recordFailures(SYNCER, idOf("CR1"), names);
  };
  const kept = (outcomes: TestOutcomes, command = "make test", commit = "aaa") => keepOutcomes(store.folder, commit, { command, report: "r.xml" }, { outcomes });
  const ended = () => only("CR1").reviewTests;

  test("finds a test whose kept name has its file in front, or is the same, and groups the names under their ending, the most common one as rest", () => {
    failing(["cart > adds", "cart > drops", "top", "cart > pays", "cart > ships"]);
    kept({ "a.test > cart > adds": "passed", "cart > drops": "passed", "a.test > top": "failed", "a.test > cart > pays": "skipped", "a.test > mycart > ships": "passed" });
    expect(ended()).toEqual({ rest: "passed", failed: ["top"], skipped: ["cart > pays"], not_in_run: ["cart > ships"] });
  });

  test("one ending for all is one word, with no list of names", () => {
    failing(["a", "b"]);
    kept({ "x.test > a": "passed", "x.test > b": "passed" });
    expect(ended()).toEqual({ rest: "passed" });
  });

  test("two tests of one name that ended differently are not known, in one result or in two of the commit; alike they are", () => {
    failing(["a", "b", "c", "d"]);
    kept({ "x.test > a": "passed", "y.test > a": "failed", "x.test > b": "passed", "y.test > b": "passed", "x.test > c": "passed", "x.test > d": "passed" });
    kept({ "x.test > c": "skipped" }, "a command the project no longer sets");
    expect(ended()).toEqual({ rest: "not_known", passed: ["b", "d"] });
  });

  test("white space a log puts on one line does not hide a test", () => {
    failing(["cart > adds two"]);
    kept({ "x.test > cart > adds\n  two": "passed" });
    expect(ended()).toEqual({ rest: "passed" });
  });

  test("a name the syncer cut shows the ending of the test that starts with it, one exactly at the cut too; two tests of one start that ended differently are not known", () => {
    const long = (start: string, length: number) => `cart > ${start} `.padEnd(length, "é");
    const cut = (name: string) => Array.from(name).slice(0, FAILURE_NAME_CHARS_MAX).join("");
    const over = long("over", FAILURE_NAME_CHARS_MAX + 50);
    const exact = long("exact", FAILURE_NAME_CHARS_MAX);
    const twins = long("twins", FAILURE_NAME_CHARS_MAX);
    const inside = long("inside", FAILURE_NAME_CHARS_MAX + 1);
    const short = long("short", FAILURE_NAME_CHARS_MAX - 1);
    failing([cut(over), exact, cut(twins), cut(inside), short]);
    kept({
      [`a.test > ${over}`]: "passed",
      [`a.test > ${exact}`]: "failed",
      [`a.test > ${twins} one`]: "passed",
      [`a.test > ${twins} two`]: "failed",
      [`a.test > my${inside}`]: "passed", // Its start is inside a longer name, at no " > ".
      [`${short}é`]: "passed", // A name under the cut is whole.
    });
    expect(ended()).toEqual({ rest: "not_in_run", passed: [cut(over)], failed: [exact], not_known: [twins] });
  });

  test("says when no result of that commit is kept, another's counting for nothing, and when no names were read or there are none", () => {
    failing(null);
    expect(ended()).toBe("no_names");
    kept({ a: "passed" }, "make test", "bbb");
    store.failedChecks.recordFailures(SYNCER, idOf("CR1"), ["a"]);
    expect(ended()).toBe("no_result");
    kept({ a: "passed" });
    expect(ended()).toEqual({ rest: "passed" });
    fail(branch(2).pullRequest, "CR2", "aaa");
    store.failedChecks.recordFailures(SYNCER, idOf("CR2"), []);
    expect(only("CR2").reviewTests).toBe("no_names");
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

describe("the period a check ended in", () => {
  test("holds its start and not its end, in any offset, and leaves out a check that never ended; it narrows escaped_review and the total too", () => {
    const { feature, pullRequest } = branch();
    store.appendReview(REVIEWER, { featureId: feature, commitSha: "aaa", verdict: "pass" });
    for (const [name, at] of [["before", "2098-12-31T23:59:59Z"], ["start", "2099-01-01T00:00:00Z"], ["last", "2099-01-01T23:59:59.999Z"], ["end", "2099-01-02T00:00:00Z"], ["never", null]] as const) fail(pullRequest, name, name === "start" ? "bbb" : "aaa", at, name);
    const names = (input: Record<string, unknown>) => list(input).failedChecks.map((each) => each.name);
    const day = { since: "2099-01-01", until: "2099-01-02" };
    expect(names(day)).toEqual(["last", "start"]);
    expect(names({ since: "2099-01-01T02:00:00+02:00", until: "2099-01-01T23:59:59.999" })).toEqual(["start"]);
    expect(names({ since: "2099-01-02" })).toEqual(["end"]);
    expect(names({ until: "2099-01-01" })).toEqual(["before"]);
    expect(names({})).toContain("never");
    expect(list({ ...day, limit: 1 })).toMatchObject({ total: 2, nextOffset: 1 });
    expect(names({ ...day, escaped_review: true })).toEqual(["last"]);
  });
});

describe("a failure on a base branch or in a merge queue", () => {
  const DEV = { remote: "github.com/o/r", branch: "dev" };
  const EARLIER = "2000-01-01T00:00:00Z";
  /** What it may name besides its commit and pull requests. */
  type More = { name?: string; endedAt?: string; failures?: string[] };
  const failure = (remoteId: string, headCommit: string, pullRequestIds: string[], { name = "test", endedAt = LATER, failures }: More) => ({ remoteId, name, headCommit, conclusion: "failure", endedAt, url: `https://ci.example/${remoteId}`, failures, pullRequestIds });
  const onBase = (remoteId: string, headCommit: string, pulls: string[], more: More = {}) => store.failedChecks.recordBaseFailures(SYNCER, DEV, [failure(remoteId, headCommit, pulls, more)]);
  const inQueue = (remoteId: string, headCommit: string, pulls: string[], more: More = {}) => store.failedChecks.recordQueueFailures(SYNCER, DEV, [failure(remoteId, headCommit, pulls, more)]);
  /** A feature branch with one task, reviewed with this verdict at its head commit, and its pull request merged on the remote the failures name. */
  const merged = (number: number, commit: string, verdict?: string) => {
    const { feature, pullRequest } = branch(number);
    const { task } = fold(feature, commit);
    store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { remote_id: `R${pullRequest}`, remote: DEV.remote, head_commit: commit, state: "merged", remote_merged_at: `2026-12-0${number}T00:00:00Z` });
    if (verdict !== undefined) store.appendReview(REVIEWER, { featureId: feature, commitSha: commit, verdict });
    return { feature, pullRequest, task };
  };

  test("shows where it ran, its pull requests, their tasks up to their head commits, and the reviews that had passed those", () => {
    const [first, second] = [merged(1, "aaa", "pass"), merged(2, "bbb", "fail")];
    const other = foreign(3, "octocat");
    onBase("B1", "mmm", [first.pullRequest, second.pullRequest]);
    inQueue("Q1", "qqq", [first.pullRequest, other]);
    // The fix's own push and review come after the failure, and say nothing of it.
    const later = fold(second.feature, "ccc");
    expect(only("B1")).toMatchObject({ ranOn: "base_branch", branch: "dev", pullRequest: null, pullRequests: { total: 2, addresses: [url(2), url(1)] }, commit: "mmm", linked: true, ours: true, passedAt: null, ending: "open" });
    expect(candidates("B1")).toEqual([first.task, second.task]);
    expect(candidates("B1")).not.toContain(later.task);
    expect(only("B1").passedReviews).toHaveLength(1);
    expect(only("Q1")).toMatchObject({ ranOn: "merge_queue", branch: "dev", pullRequest: null, pullRequests: { total: 2 }, linked: true, ending: "open" });
    expect(candidates("Q1")).toEqual([first.task]);

    fail(foreign(4, null), "P1", "ppp");
    expect(only("P1")).toMatchObject({ ranOn: "pull_request", pullRequest: url(4) });
    expect(only("P1")).not.toHaveProperty("branch");
    expect(list({ escaped_review: true }).failedChecks.map(({ id }) => id).sort()).toEqual([idOf("B1"), idOf("Q1")].sort());
    expect(list({ pull_request: url(2) }).failedChecks.map(({ id }) => id)).toEqual([idOf("B1")]);
    expect(list({ pull_request: url(3) }).failedChecks.map(({ id }) => id)).toEqual([idOf("Q1")]);
  });

  test("the period one ended in narrows it like a pull request's, alone and with a pull request it is tied to", () => {
    const [one, two] = [merged(1, "aaa").pullRequest, merged(2, "bbb").pullRequest];
    onBase("B1", "m1", [one], { endedAt: "2099-01-01T00:00:00Z" });
    inQueue("Q1", "q1", [one, two], { endedAt: "2099-01-01T12:00:00Z" });
    onBase("B2", "m2", [one], { endedAt: "2099-01-02T00:00:00Z" });
    const ids = (input: Record<string, unknown>) => list({ since: "2099-01-01", until: "2099-01-02", ...input }).failedChecks.map(({ id }) => id);
    expect(ids({})).toEqual([idOf("Q1"), idOf("B1")]);
    expect(ids({ pull_request: url(2) })).toEqual([idOf("Q1")]);
    expect(ids({ pull_request: url(1), until: "2099-01-03" })).toEqual([idOf("B2"), idOf("Q1"), idOf("B1")]);
  });

  test("one with no pull request, or with many, is listed, the addresses cut with their count", () => {
    store.mirror.remoteOf(SYNCER, DEV.remote);
    onBase("B1", "mmm", []);
    expect(only("B1")).toMatchObject({ pullRequests: { total: 0, addresses: [] }, linked: false, ours: null, mayComeFrom: [], passedReviews: [], reviewTests: "no_names" });
    onBase("B2", "nnn", Array.from({ length: 7 }, (_, index) => foreign(index + 1, "octocat")));
    expect(only("B2").pullRequests).toMatchObject({ total: 7, addresses: expect.any(Array) });
    expect(only("B2").pullRequests!.addresses).toHaveLength(5);
  });

  test("the review's tests are those kept at its pull requests' head commits", () => {
    const { pullRequest } = merged(1, "aaa");
    onBase("B1", "mmm", [pullRequest], { failures: ["a", "b"] });
    expect(only("B1").reviewTests).toBe("no_result");
    keepOutcomes(store.folder, "aaa", { command: "make test", report: "r.xml" }, { outcomes: { "x.test > a": "passed", "x.test > b": "failed" } });
    expect(only("B1").reviewTests).toEqual({ rest: "passed", failed: ["b"] });
  });

  test("repeats count across the kinds: once for each pull request and each red stretch, never its own", () => {
    const [one, two] = [branch(1).pullRequest, branch(2).pullRequest];
    const repeats = (remoteId: string) => only(remoteId).repeats.pullRequests.map((each) => [each.failedCheck, each.pullRequest, each.branch]);
    const day = (n: number) => `2026-12-0${n}T00:00:00Z`;
    foreign(9, null);
    onBase("B1", "m1", [one], { endedAt: day(1), failures: ["a"] });
    onBase("B2", "m2", [one], { endedAt: day(2), failures: ["a"] });
    passes("B2", { nextPass: { commit: "m3", at: day(3) } });
    passes("B1", { nextPass: { commit: "m3", at: day(3) } });
    onBase("B4", "m4", [one], { endedAt: day(4), failures: ["a"] });
    inQueue("Q5", "q5", [one, two], { endedAt: day(5), failures: ["a"] });
    fail(two, "P6", "c6", day(6));
    store.failedChecks.recordFailures(SYNCER, idOf("P6"), ["a"]);
    expect(repeats("P6")).toEqual([[idOf("Q5"), url(1), undefined], [idOf("B4"), null, "dev"], [idOf("B2"), null, "dev"]]);
    expect(repeats("B1")).toEqual([[idOf("P6"), url(2), undefined], [idOf("Q5"), url(1), undefined], [idOf("B4"), null, "dev"]]);
    expect(repeats("Q5")).toEqual([[idOf("B4"), null, "dev"], [idOf("B2"), null, "dev"]]);
  });

  test("task_history lists it under each task it may come from, and under the task started to fix it", () => {
    const { feature, pullRequest, task } = merged(1, "aaa");
    onBase("B1", "mmm", [pullRequest], { failures: ["a"] });
    const id = idOf("B1");
    const fix = store.appendTask(PLANNER, { issueId, title: "fix", featureId: feature, state: "in_progress", move: { cause: "failed_check", causeRef: id } });
    const history = (of: string) => (OPERATIONS.task_history.run(store, PLANNER, { id: of }) as TaskHistory).failedChecks;
    const ref = { id, pullRequest: null, ranOn: "base_branch", branch: "dev", pullRequests: { total: 1, addresses: [url(1)] }, name: "test", commit: "mmm", failures: ["a"] };
    expect(history(task)).toMatchObject({ startedToFix: [], mayHaveCaused: [ref] });
    expect(history(fix)).toMatchObject({ startedToFix: [ref], mayHaveCaused: [] });
    expect(only("B1").fixedBy).toMatchObject([{ task: fix }]);
  });

  test("a base branch's names are the project's own; a queue's are left out when any of its pull requests is a stranger's", () => {
    const stranger = foreign(1, "sam");
    store.mirror.updateMirrored(SYNCER, "pull_request", stranger, { author_association: "NONE" });
    const { pullRequest: ours } = branch(2);
    onBase("B1", "mmm", [stranger], { name: "words", endedAt: EARLIER });
    inQueue("Q1", "q1", [ours], { name: "words" });
    inQueue("Q2", "q2", [ours, stranger], { name: "words" });
    expect(["B1", "Q1", "Q2"].map((id) => only(id).name)).toEqual(["words", "words", ""]);
    expect(only("Q2")).toMatchObject({ failures: null, remoteAuthor: "sam", textWithheld: expect.any(String) });
  });
});
