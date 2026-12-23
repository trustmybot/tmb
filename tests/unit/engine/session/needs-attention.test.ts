// The planner's open work lists each exception once per work, cause and evidence revision, derived
// from the record on each read: routine progress adds nothing, an entry survives a restart and is
// gone once its condition stops holding, and the read writes nothing (IP-11).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { memoisedTipOf, OPEN_WORK_MAX, openWork, pendingExceptions } from "../../../../src/engine/session/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const HUMAN: Actor = { kind: "human" };
const HEADING = "Needs attention (each stays until its cause is resolved):";
const sha = (n: number) => String(n).repeat(40);

let project: string;
let store: Store;

function open(): Store {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  return opened.store;
}

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-needs-attention-"));
  store = open();
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const feature = (name: string) => store.createFeature(HUMAN, { name, baseBranch: "main", baseCommit: "0".repeat(40) });
/** Reads each branch at its newest done task's commit, as git would after that task's close. */
const branchAtNewestTask = () => memoisedTipOf(store, (each) => store.listFeatureTasks(each.id).filter((task) => task.state === "done").at(-1)?.commitSha ?? null);
const causes = () => pendingExceptions(store).map((entry) => [entry.workId, entry.cause, entry.revision]);

function mergedIssue(body: string): string {
  const issueId = store.createIssue(PLANNER, { title: "With outcomes", body });
  const taskId = store.appendTask(PLANNER, { issueId, title: "work", state: "in_progress" });
  store.updateTask(PLANNER, taskId, { state: "done", move: { cause: "merged", causeRef: null } });
  return issueId;
}

describe("no exception", () => {
  test("open work has no Needs attention section, and routine task closes add none", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const featureId = feature("feat/routine");
    const taskId = store.appendTask(PLANNER, { issueId, title: "work", state: "in_progress", featureId });
    store.updateTask(PLANNER, taskId, { state: "done", commitSha: sha(1), move: { cause: "checks_passed", causeRef: null } });
    store.appendTask(PLANNER, { issueId, title: "more", state: "in_progress", featureId });
    expect(pendingExceptions(store)).toEqual([]);
    expect(openWork(store, OPEN_WORK_MAX)).not.toContain(HEADING);
  });
});

describe("each cause", () => {
  test("a failed task is one entry at the event that failed it, resolved by reopening it", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const taskId = store.appendTask(PLANNER, { issueId, title: "broke", state: "in_progress" });
    store.updateTask(PLANNER, taskId, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
    const failedAt = store.newestEventId()!;
    expect(causes()).toEqual([[taskId, "task_failed", failedAt]]);
    const told = openWork(store, OPEN_WORK_MAX);
    expect(told).toContain(`${HEADING}\n\n- ${taskId} broke: task_failed (the task failed) at ${failedAt.slice(0, 12)}; task_start with reopen, or task_abandon`);
  });

  test("a failed review at the feature tip is one entry at the tip, resolved by feature_review", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const featureId = feature("feat/failed");
    store.appendTask(PLANNER, { issueId, title: "t", state: "done", featureId, commitSha: sha(1) });
    store.appendReview(HUMAN, { featureId, commitSha: sha(1), verdict: "fail" });
    expect(causes()).toEqual([[featureId, "review_failed", sha(1)]]);
    expect(openWork(store, OPEN_WORK_MAX)).toContain(`- ${featureId} feat/failed: review_failed (the newest review at the tip failed) at ${sha(1).slice(0, 12)}; task_start for the fix, then feature_review`);
  });

  test("a pass on an older commit is a stale review at the moved tip; a waiver at the tip clears it", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const featureId = feature("feat/moved");
    store.appendTask(PLANNER, { issueId, title: "t", state: "done", featureId, commitSha: sha(1) });
    store.appendReview(HUMAN, { featureId, commitSha: sha(1), verdict: "pass" });
    expect(causes()).toEqual([]);
    store.appendTask(PLANNER, { issueId, title: "t2", state: "done", featureId, commitSha: sha(2) });
    expect(pendingExceptions(store, branchAtNewestTask()).map((each) => [each.workId, each.cause, each.revision])).toEqual([[featureId, "review_stale", sha(2)]]);
    expect(openWork(store, OPEN_WORK_MAX, branchAtNewestTask())).toContain("feature_review at the new tip");
    store.recordWaiver(HUMAN, { featureId, commitSha: sha(2), reason: "trivial" });
    expect(causes()).toEqual([]);
  });

  test("with the tip unread, a pass on an older commit than the last recorded task commit raises no stale review", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const featureId = feature("feat/unread");
    store.appendTask(PLANNER, { issueId, title: "t", state: "done", featureId, commitSha: sha(1) });
    store.appendReview(HUMAN, { featureId, commitSha: sha(1), verdict: "pass" });
    store.appendTask(PLANNER, { issueId, title: "t2", state: "done", featureId, commitSha: sha(2) });
    expect(pendingExceptions(store, memoisedTipOf(store, () => null))).toEqual([]);
    expect(openWork(store, OPEN_WORK_MAX, memoisedTipOf(store, () => null))).not.toContain("review_stale");
  });

  test("the tip open work reads from the branch is the one judged", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const featureId = feature("feat/branch-tip");
    store.appendTask(PLANNER, { issueId, title: "t", state: "done", featureId, commitSha: sha(1) });
    store.appendReview(HUMAN, { featureId, commitSha: sha(1), verdict: "pass" });
    expect(pendingExceptions(store, memoisedTipOf(store, () => sha(3))).map((entry) => [entry.cause, entry.revision])).toEqual([["review_stale", sha(3)]]);
  });

  test("an issue with merged work and an unmet required outcome is one entry, resolved by issue_update", () => {
    const issueId = mergedIssue("## Required outcomes\n\n- [x] done\n- [ ] still owed\n");
    const revision = store.history(issueId).at(-1)!.id;
    expect(causes()).toEqual([[issueId, "outcomes_unmet", revision]]);
    expect(openWork(store, OPEN_WORK_MAX)).toContain(`- ${issueId} With outcomes: outcomes_unmet (the work is merged but required outcomes are unmet) at ${revision.slice(0, 12)}; issue_update`);
  });

  test("an issue with merged work and no required outcome listed is one outcomes_missing entry", () => {
    const none = mergedIssue("Just a body.");
    const empty = mergedIssue("## Required outcomes\n");
    expect(causes()).toEqual([none, empty].sort().map((id) => [id, "outcomes_missing", store.history(id).at(-1)!.id]));
    expect(openWork(store, OPEN_WORK_MAX)).toContain(`- ${none} With outcomes: outcomes_missing (the work is merged but no required outcomes are listed) at ${store.history(none).at(-1)!.id.slice(0, 12)}; issue_update to list the required outcomes and tick each with its evidence, or close the issue by hand`);
  });

  test("an issue whose work is not merged yet, or whose outcomes are all met, is no entry", () => {
    const pending = store.createIssue(PLANNER, { title: "Pending", body: "## Required outcomes\n\n- [ ] owed\n" });
    store.appendTask(PLANNER, { issueId: pending, title: "work", state: "in_progress" });
    mergedIssue("## Required outcomes\n\n- [x] done\n- [ ] ~~dropped~~\n");
    expect(causes()).toEqual([]);
  });
});

describe("dedup, revisions and resolution", () => {
  test("two reads, and a read from the reopened store, give the same entries", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    store.updateTask(PLANNER, store.appendTask(PLANNER, { issueId, title: "broke", state: "in_progress" }), { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
    mergedIssue("## Required outcomes\n\n- [ ] owed\n");
    const first = pendingExceptions(store);
    expect(first).toHaveLength(2);
    expect(pendingExceptions(store)).toEqual(first);
    store.close();
    store = open();
    expect(pendingExceptions(store)).toEqual(first);
  });

  test("the same cause on a new revision replaces the old entry", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const featureId = feature("feat/again");
    store.appendTask(PLANNER, { issueId, title: "t", state: "done", featureId, commitSha: sha(1) });
    store.appendReview(HUMAN, { featureId, commitSha: sha(1), verdict: "fail" });
    store.appendTask(PLANNER, { issueId, title: "fix", state: "done", featureId, commitSha: sha(2) });
    store.appendReview(HUMAN, { featureId, commitSha: sha(2), verdict: "fail" });
    expect(causes()).toEqual([[featureId, "review_failed", sha(2)]]);
  });

  test("resolving the condition removes the entry", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const taskId = store.appendTask(PLANNER, { issueId, title: "broke", state: "in_progress" });
    store.updateTask(PLANNER, taskId, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
    const featureId = feature("feat/fixed");
    store.appendTask(PLANNER, { issueId, title: "t", state: "done", featureId, commitSha: sha(1) });
    store.appendReview(HUMAN, { featureId, commitSha: sha(1), verdict: "fail" });
    const outcomes = mergedIssue("## Required outcomes\n\n- [ ] owed\n");
    expect(pendingExceptions(store)).toHaveLength(3);

    store.updateTask(PLANNER, taskId, { state: "in_progress", move: { cause: "reopened", causeRef: null, note: "fixed the worktree" } });
    store.appendReview(HUMAN, { featureId, commitSha: sha(1), verdict: "pass" });
    store.updateIssue(PLANNER, outcomes, { body: "## Required outcomes\n\n- [x] owed\n" });
    expect(pendingExceptions(store)).toEqual([]);
    expect(openWork(store, OPEN_WORK_MAX)).not.toContain(HEADING);
  });

  test("the section is capped like the other lists", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    for (const n of [1, 2, 3]) store.updateTask(PLANNER, store.appendTask(PLANNER, { issueId, title: `broke ${n}`, state: "in_progress" }), { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
    const told = openWork(store, 2);
    expect(told.split("\n").filter((line) => line.includes(": task_failed "))).toHaveLength(2);
    expect(told).toContain("- …and 1 more; each stays until its cause is resolved.");
  });

  test("the read writes nothing to the record", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    store.updateTask(PLANNER, store.appendTask(PLANNER, { issueId, title: "broke", state: "in_progress" }), { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
    const before = store.newestEventId();
    pendingExceptions(store);
    openWork(store, OPEN_WORK_MAX);
    expect(store.newestEventId()).toBe(before);
  });
});
