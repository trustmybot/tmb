// The planner's open work lists each exception once per work, cause and evidence revision, derived
// from the record on each read: routine progress adds nothing, an entry survives a restart and is
// gone once its condition stops holding, and the read writes nothing (IP-11).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { memoisedTipOf, needsAttention, OPEN_WORK_MAX, openWork, pendingExceptions } from "../../../../src/engine/session/index.ts";
import { openCopiedProjectStore, openedStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HEADING = "Needs attention (each stays until its cause is resolved):";
const sha = (n: number) => String(n).repeat(40);

let project: string;
let store: Store;

function open(): Store {
  return openedStore(openCopiedProjectStore(project));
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

function mergedWork(issueId: string): void {
  const taskId = store.appendTask(PLANNER, { issueId, title: "work", state: "in_progress" });
  store.updateTask(PLANNER, taskId, { state: "done", move: { cause: "merged", causeRef: null } });
}

function mergedIssue(body: string): string {
  const issueId = store.createIssue(PLANNER, { title: "With outcomes", body });
  mergedWork(issueId);
  return issueId;
}

const named = () => causes().map(([id, cause]) => [id, cause]);
const close = (id: string) => store.updateIssue(HUMAN, id, { state: "closed" });
const reopen = (id: string) => store.updateIssue(HUMAN, id, { state: "open" });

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
    expect(openWork(store, OPEN_WORK_MAX)).toContain(`- ${issueId} With outcomes: outcomes_unmet (the work is merged but required outcomes are unmet) at ${revision.slice(0, 12)}; an edit of the issue's body that ticks each met outcome, with its evidence, once the task items that serve it are ticked, or strikes out each one the user removed, or task_start for the work left`);
  });

  test("an issue with merged work and no required outcome listed is one outcomes_missing entry", () => {
    const none = mergedIssue("Just a body.");
    const empty = mergedIssue("## Required outcomes\n");
    expect(causes()).toEqual([empty, none].map((id) => [id, "outcomes_missing", store.history(id).at(-1)!.id]));
    expect(openWork(store, OPEN_WORK_MAX)).toContain(`- 2 issues: outcomes_missing (the work is merged but no required outcomes are listed), newest first ${empty} With outcomes, ${none} With outcomes; an edit of the issue's body that lists the required outcomes and ticks each, with its evidence, once the task items that serve it are ticked, or a manual close of the issue`);
  });

  test("an issue whose work is not merged yet, or that is closed, is no entry", () => {
    const pending = store.createIssue(PLANNER, { title: "Pending", body: "## Required outcomes\n\n- [ ] owed\n" });
    store.appendTask(PLANNER, { issueId: pending, title: "work", state: "in_progress" });
    close(mergedIssue("## Required outcomes\n\n- [x] done\n- [ ] ~~dropped~~\n"));
    expect(causes()).toEqual([]);
  });
});

describe("a missed close", () => {
  const MET = "## Required outcomes\n\n- [x] done\n";

  test("an open issue with merged work and settled outcomes is one close_missed entry, its items all removed or not", () => {
    const met = mergedIssue(MET);
    const removed = mergedIssue("## Required outcomes\n\n- [ ] ~~dropped~~\n");
    expect(causes()).toEqual([removed, met].map((id) => [id, "close_missed", store.history(id).at(-1)!.id]));
    expect(openWork(store, OPEN_WORK_MAX)).toContain(`- ${met} With outcomes: close_missed (the work is merged and its outcomes are settled but the issue is still open) at ${store.history(met).at(-1)!.id.slice(0, 12)}; a manual close of the issue, on its remote when it has one`);
  });

  test("an issue reopened after its work was merged is no entry, until later work is merged", () => {
    const issueId = mergedIssue(MET);
    close(issueId);
    reopen(issueId);
    store.updateIssue(HUMAN, issueId, { title: "Still reopened" });
    expect(causes()).toEqual([]);
    mergedWork(issueId);
    expect(named()).toEqual([[issueId, "close_missed"]]);
  });

  test("a reopen before the work reached the base branch through its feature branch leaves the close missed", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal", body: MET });
    const featureId = feature("feat/late");
    store.appendTask(PLANNER, { issueId, title: "t", state: "done", featureId, commitSha: sha(1) });
    close(issueId);
    reopen(issueId);
    expect(causes()).toEqual([]);
    store.updateFeature(HUMAN, featureId, { state: "merged" });
    expect(named()).toEqual([[issueId, "close_missed"]]);
  });

  test("an issue gone from its remote is named for none of its outcomes", () => {
    const ids = [MET, "No list.", "## Required outcomes\n\n- [ ] owed\n"].map((body, n) => {
      const id = store.mirror.createMirrored(SYNCER, "issue", { title: `r${n}`, body, state: "open", repo_id: store.mirror.repoId(SYNCER, "."), remote: "github.com/o/r", remote_id: `I${n}`, remote_url: `https://github.com/o/r/issues/${n}` });
      mergedWork(id);
      return id;
    });
    expect(named().map(([, cause]) => cause).sort()).toEqual(["close_missed", "outcomes_missing", "outcomes_unmet"]);
    for (const id of ids) store.mirror.updateMirrored(SYNCER, "issue", id, { remote_gone_at: "2026-12-01T00:00:00Z" });
    expect(causes()).toEqual([]);
  });

  test("the task list is read once per call, however many issues and causes there are", () => {
    for (const body of [MET, MET, "No list.", "## Required outcomes\n\n- [ ] owed\n"]) mergedIssue(body);
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    store.updateTask(PLANNER, store.appendTask(PLANNER, { issueId, title: "broke", state: "in_progress" }), { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
    const reads = spyOn(store, "listTasks");
    try {
      expect(pendingExceptions(store)).toHaveLength(5);
      expect(reads).toHaveBeenCalledTimes(1);
    } finally {
      reads.mockRestore();
    }
  });
});

describe("newest first is by when the work was opened", () => {
  const BODIES = { close_missed: "## Required outcomes\n\n- [x] done\n", outcomes_unmet: "## Required outcomes\n\n- [ ] owed\n", outcomes_missing: "No list." };

  /** A mirrored issue with merged work, opened on the remote on day `day`, so the order they are made here is the order the syncer took them in. */
  function mirrored(cause: keyof typeof BODIES, day: number): string {
    const id = store.mirror.createMirrored(SYNCER, "issue", { title: `${cause} ${day}`, body: BODIES[cause], state: "open", repo_id: store.mirror.repoId(SYNCER, "."), remote: "github.com/o/r", remote_id: `${cause}${day}`, remote_url: `https://github.com/o/r/issues/${Object.keys(BODIES).indexOf(cause)}${day}`, remote_created_at: `2025-01-0${day}T00:00:00Z` });
    mergedWork(id);
    return id;
  }

  const taken = [
    ["newest to oldest", [5, 4, 3, 2, 1]],
    ["in a mixed order", [3, 5, 1, 4, 2]],
  ] as const;

  for (const [label, days] of taken) {
    test(`mirrored issues taken ${label} are listed newest opened first, for every cause`, () => {
      for (const cause of ["outcomes_missing", "outcomes_unmet", "close_missed"] as const) for (const day of days) mirrored(cause, day);
      expect(pendingExceptions(store).map((each) => each.workName)).toEqual(["close_missed", "outcomes_unmet", "outcomes_missing"].flatMap((cause) => [5, 4, 3, 2, 1].map((day) => `${cause} ${day}`)));
      expect(needsAttention(store, OPEN_WORK_MAX)).toMatch(/newest first \S+ outcomes_missing 5, \S+ outcomes_missing 4, \S+ outcomes_missing 3 and 2 more; /);
    });
  }

  test("a local issue, opened when it was recorded, comes before mirrored issues opened earlier", () => {
    const local = mergedIssue("No list.");
    const older = mirrored("outcomes_missing", 1);
    expect(named().map(([id]) => id)).toEqual([local, older]);
  });

  test("feature branches in different states are listed newest made first", () => {
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const rejected = (name: string, n: number): string => {
      const featureId = feature(name);
      store.appendTask(PLANNER, { issueId, title: "t", state: "done", featureId, commitSha: sha(n) });
      store.appendReview(HUMAN, { featureId, commitSha: sha(n), verdict: "fail" });
      return featureId;
    };
    const first = rejected("feat/first", 1);
    const second = rejected("feat/second", 2);
    const third = rejected("feat/third", 3);
    store.updateFeature(HUMAN, second, { state: "approved" });
    expect(named().map(([id]) => id)).toEqual([third, second, first]);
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
    expect(named()).toEqual([[outcomes, "close_missed"]]);
    close(outcomes);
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

  test("entries are ordered by cause, most urgent first, then newest work first", () => {
    const missing = mergedIssue("No list.");
    const unmet = mergedIssue("## Required outcomes\n\n- [ ] owed\n");
    const missed = mergedIssue("## Required outcomes\n\n- [x] done\n");
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const stale = feature("feat/stale");
    store.appendTask(PLANNER, { issueId, title: "t", state: "done", featureId: stale, commitSha: sha(1) });
    store.appendReview(HUMAN, { featureId: stale, commitSha: sha(1), verdict: "pass" });
    store.appendTask(PLANNER, { issueId, title: "t2", state: "done", featureId: stale, commitSha: sha(2) });
    const rejected = feature("feat/rejected");
    store.appendTask(PLANNER, { issueId, title: "t", state: "done", featureId: rejected, commitSha: sha(3) });
    store.appendReview(HUMAN, { featureId: rejected, commitSha: sha(3), verdict: "fail" });
    const failed = (title: string): string => {
      const id = store.appendTask(PLANNER, { issueId, title, state: "in_progress" });
      store.updateTask(PLANNER, id, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
      return id;
    };
    const older = failed("older");
    const newer = failed("newer");
    expect(pendingExceptions(store, branchAtNewestTask()).map((each) => [each.workId, each.cause])).toEqual([
      [newer, "task_failed"],
      [older, "task_failed"],
      [rejected, "review_failed"],
      [stale, "review_stale"],
      [missed, "close_missed"],
      [unmet, "outcomes_unmet"],
      [missing, "outcomes_missing"],
    ]);
  });

  test("25 old issues with no outcomes take one line, and a newer failed task comes first", () => {
    const old = Array.from({ length: 25 }, () => mergedIssue("No list."));
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    const taskId = store.appendTask(PLANNER, { issueId, title: "broke", state: "in_progress" });
    store.updateTask(PLANNER, taskId, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
    const lines = needsAttention(store, OPEN_WORK_MAX).trim().split("\n").filter((line) => line.startsWith("- "));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toStartWith(`- ${taskId} broke: task_failed `);
    const newest = old.slice(-3).reverse().map((id) => `${id} With outcomes`).join(", ");
    expect(lines[1]).toStartWith("- 25 issues: outcomes_missing ");
    expect(lines[1]).toContain(`newest first ${newest} and 22 more; `);
    expect(lines[1]).not.toContain(old[0]!);
    expect(pendingExceptions(store).filter((each) => each.cause === "outcomes_missing")).toHaveLength(25);
  });

  test("a cut list counts every issue of the shared line it leaves out", () => {
    for (let n = 0; n < 4; n++) mergedIssue("No list.");
    const issueId = store.createIssue(PLANNER, { title: "Goal" });
    store.updateTask(PLANNER, store.appendTask(PLANNER, { issueId, title: "broke", state: "in_progress" }), { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
    expect(needsAttention(store, 1)).toContain("- …and 4 more; each stays until its cause is resolved.");
    expect(needsAttention(store, 0)).toContain("- …and 5 more; each stays until its cause is resolved.");
    expect(needsAttention(store, 2)).not.toContain("…and");
  });

  test("one issue with no outcomes is named on the shared line, with no count of others", () => {
    const id = mergedIssue("No list.");
    expect(needsAttention(store, OPEN_WORK_MAX)).toContain(`- 1 issue: outcomes_missing (the work is merged but no required outcomes are listed), newest first ${id} With outcomes; `);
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

describe("somebody else's edits on the remote", () => {
  const issue = (body = "Mine"): string => store.mirror.createMirrored(SYNCER, "issue", { title: "Export", body, state: "open", remote: "github.com/o/r", remote_id: `I${store.listIssues({}).length}`, remote_url: `https://github.com/o/r/issues/${store.listIssues({}).length}` });
  const edit = (owner: { issueId: string } | { commentId: string }, field: "title" | "body", state: "open" | "ticked", theirs = "Theirs"): string => {
    store.remoteEdits.arrive(SYNCER, owner, { field, inForce: "Mine", theirs, attribution: { decided_by: null, agent_family: null }, address: "a", remoteUpdatedAt: null });
    const { id, token } = store.remoteEdits.liveOf(owner, field)!;
    const ann = { login: "ann", at: "2026-12-01T00:00:00Z", yours: false };
    store.remoteEdits.judge(SYNCER, { id, token }, { state, editors: [ann], sure: true, tickers: new Map([["done", ann]]) });
    return id;
  };

  test("open ones are one entry an issue that names how many texts, gone with the last answer; one in a change's conflict is not counted", () => {
    const issueId = issue();
    const commentId = store.appendComment(HUMAN, { issueId, kind: "note", body: "Mine" });
    const ids = [edit({ issueId }, "title", "open"), edit({ commentId }, "body", "open")];
    const entries = () => pendingExceptions(store).map(({ workId, cause, resolvedBy }) => [workId, cause, resolvedBy]);
    expect(entries()).toEqual([[issueId, "text_edited", expect.stringContaining("2 edited texts")]]);
    expect(openWork(store, OPEN_WORK_MAX)).toContain("text_edited (somebody else edited the user's text on GitHub, and it waits for their answer)");
    store.remoteEdits.answer(HUMAN, ids[0]!, "mine");
    expect(entries()).toEqual([[issueId, "text_edited", expect.stringContaining("1 edited text:")]]);
    store.remoteEdits.answer(HUMAN, ids[1]!, "remote");
    expect(entries()).toEqual([]);

    const met = issue();
    store.pendingChanges.keep(HUMAN, { issueId: met, field: "title", value: "Newer", base: "Mine", baseUpdatedAt: null, askedAt: new Date().toISOString(), state: "conflict", why: null, theirs: null });
    edit({ issueId: met }, "title", "open");
    expect(entries()).toEqual([]);
  });

  test("a tick is one entry in place of the missed close once the work is merged, and none after its confirmation closed the issue", () => {
    const body = "## Required outcomes\n\n- [ ] done";
    const ticked = body.replace("[ ]", "[x]");
    const issueId = issue(body);
    const id = edit({ issueId }, "body", "ticked", ticked);
    store.mirror.updateMirrored(SYNCER, "issue", issueId, { body: ticked });
    expect(named()).toEqual([]);
    mergedWork(issueId);
    expect(pendingExceptions(store)).toMatchObject([{ workId: issueId, cause: "ticks_unconfirmed", resolvedBy: "a check of the outcome ann ticked, then issue_confirm_ticks, or an untick on GitHub of what is not met" }]);
    const title = edit({ issueId }, "title", "open");
    expect(named()).toEqual([[issueId, "text_edited"]]);
    store.remoteEdits.answer(HUMAN, title, "mine");
    store.remoteEdits.confirm(HUMAN, id);
    expect(named()).toEqual([[issueId, "close_missed"]]);
    close(issueId);
    expect(named()).toEqual([]);
  });
});
