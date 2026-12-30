// The passed checks of pull requests linked to local work: which are kept, and each once.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { NewPassedCheck, Store } from "../../../../src/engine/record/index.ts";
import { expectRebuildEqual, HUMAN, openTestStore, PLANNER, useStoreFixture } from "../../../lib/store-fixtures.ts";
import { passedChecksOf } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

let store: Store;
useStoreFixture(() => store.close());

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REPO = "github.com/o/r";
const at = (time: string) => `2026-12-21T${time}:00Z`;
const jobUrl = (run: number, job: number): string => `https://${REPO}/actions/runs/${run}/job/${job}`;
const pass = (remoteId: string, ended: string, fields: Partial<NewPassedCheck> = {}): NewPassedCheck => ({ remoteId, name: "test", workflow: "CI", headCommit: "aaa1111", conclusion: "success", suiteAttempt: 1, startedAt: null, endedAt: at(ended), url: null, ...fields });
const pullRequest = (number: number, repo = "."): string =>
  store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REPO}/pull/${number}`, repo_id: store.mirror.repoId(SYNCER, repo), state: "open", remote: REPO, remote_id: `P${number}` });
/** A pull request that holds a commit of a task. */
function linked(number: number, repo = "."): string {
  const task = store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "i" }), title: "t" });
  const id = pullRequest(number, repo);
  store.pullRequestTasks.recordTasks(SYNCER, id, [{ task, linkSource: "commit" }]);
  return id;
}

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

test("a passed job copied into a later attempt of its run adds no row; one that ran again does", () => {
  store = openTestStore();
  const id = linked(1);
  expect(store.passedChecks.recordPassedChecks(SYNCER, id, [pass("CR1", "10:00", { url: jobUrl(7, 1) }), pass("CR2", "10:00", { url: jobUrl(7, 2) }), pass("CR3", "11:00", { url: jobUrl(7, 3) })])).toBe(2);
  expect(passedChecksOf(store, "aaa1111").map((check) => check.remoteId)).toEqual(["CR1", "CR3"]);
});
