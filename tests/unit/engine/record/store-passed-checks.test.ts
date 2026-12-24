// The passed checks of pull requests linked to local work, and the checks of a commit in order, each pass
// marked when it is a rerun of a failure.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { NewFailedCheck, NewPassedCheck, Store } from "../../../../src/engine/record/index.ts";
import { expectRebuildEqual, HUMAN, openTestStore, PLANNER, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store;
useStoreFixture(() => store.close());

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REPO = "github.com/o/r";
const at = (time: string) => `2026-12-21T${time}:00Z`;
const jobUrl = (run: number, job: number): string => `https://${REPO}/actions/runs/${run}/job/${job}`;
const pass = (remoteId: string, ended: string, fields: Partial<NewPassedCheck> = {}): NewPassedCheck => ({ remoteId, name: "test", workflow: "CI", headCommit: "aaa1111", conclusion: "success", suiteAttempt: 1, startedAt: null, endedAt: at(ended), url: null, ...fields });
const fail = (remoteId: string, ended: string, fields: Partial<NewFailedCheck> = {}): NewFailedCheck => ({ remoteId, name: "test", workflow: "CI", headCommit: "aaa1111", conclusion: "failure", endedAt: at(ended), url: null, ...fields });
const pullRequest = (number: number, repo = "."): string =>
  store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REPO}/pull/${number}`, repo_id: store.mirror.repoId(SYNCER, repo), state: "open", remote: REPO, remote_id: `P${number}` });
/** A pull request that holds a commit of a task. */
function linked(number: number, repo = "."): string {
  const task = store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "i" }), title: "t" });
  const id = pullRequest(number, repo);
  store.pullRequestTasks.recordTasks(SYNCER, id, [{ task, linkSource: "commit" }]);
  return id;
}
const checks = (repo = ".") => store.passedChecks.checksOfCommit(store.mirror.repoId(SYNCER, repo), "aaa1111");
const marks = () => checks().map((check) => [check.remoteId, check.passed, check.rerunOfFailure]);

test("a pass is kept for a pull request linked to a task or a feature branch's own, once, and for no other", () => {
  store = openTestStore();
  const feature = store.createFeature(PLANNER, { name: "feat/a", baseBranch: "dev", baseCommit: "abc1234" });
  store.updateFeature(PLANNER, feature, { prUrl: `https://${REPO}/pull/9`, state: "pr_open" });
  const own = store.mirror.pullRequestAt(`https://${REPO}/pull/9`)!.id;
  const [task, none] = [linked(1), pullRequest(2)];
  expect([own, task, none].map((id, index) => store.passedChecks.recordPassedChecks(SYNCER, id, [pass(`CR${index}`, "10:00")]))).toEqual([1, 1, 0]);
  const newest = store.newestEventId();
  for (const id of [own, task]) expect(store.passedChecks.recordPassedChecks(SYNCER, id, [pass("CR0", "10:00"), pass("CR1", "10:00", { suiteAttempt: 2 })])).toBe(0);
  expect(store.newestEventId()).toBe(newest);
  expectRebuildEqual(store);
});

test("a commit's checks come in the order they ended, and a pass after a failure of the same workflow and name is a rerun of it", () => {
  store = openTestStore();
  const id = linked(1);
  store.passedChecks.recordPassedChecks(SYNCER, id, [pass("late", "12:00"), pass("early", "09:00"), pass("same", "10:00"), pass("other-name", "12:01", { name: "lint" }), pass("other-workflow", "12:02", { workflow: "Nightly" }), pass("other-commit", "12:03", { headCommit: "bbb2222" })]);
  store.recordFailedChecks(SYNCER, id, [fail("red", "10:00"), fail("red-again", "11:00")]);
  expect(marks()).toEqual([["early", true, false], ["red", false, false], ["same", true, false], ["red-again", false, false], ["late", true, true], ["other-name", true, false], ["other-workflow", true, false]]);
});

test("a held failure with no workflow is matched by name alone", () => {
  store = openTestStore();
  const id = linked(1);
  store.recordFailedChecks(SYNCER, id, [fail("red", "10:00", { workflow: undefined })]);
  store.passedChecks.recordPassedChecks(SYNCER, id, [pass("green", "11:00"), pass("lint", "11:01", { name: "lint" })]);
  expect(marks()).toEqual([["red", false, false], ["green", true, true], ["lint", true, false]]);
});

test("a passed job copied into a later attempt of its run adds no row; one that ran again does", () => {
  store = openTestStore();
  const id = linked(1);
  expect(store.passedChecks.recordPassedChecks(SYNCER, id, [pass("CR1", "10:00", { url: jobUrl(7, 1) }), pass("CR2", "10:00", { url: jobUrl(7, 2) }), pass("CR3", "11:00", { url: jobUrl(7, 3) })])).toBe(2);
  expect(checks().map((check) => check.remoteId)).toEqual(["CR1", "CR3"]);
});

test("a commit is read in one repo, and one with no check has none", () => {
  store = openTestStore();
  expect(checks()).toEqual([]);
  store.passedChecks.recordPassedChecks(SYNCER, linked(1), [pass("here", "10:00")]);
  store.passedChecks.recordPassedChecks(SYNCER, linked(2, "web"), [pass("there", "10:00")]);
  expect([checks(), checks("web")].map((list) => list.map((check) => check.remoteId))).toEqual([["here"], ["there"]]);
});
