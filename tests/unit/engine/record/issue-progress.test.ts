// An issue's progress keeps delivery (task counts, merged) apart from its required outcomes (met,
// unmet, removed, blocked) with their evidence and one next action (IP-4, IP-14); a finished task
// count is never acceptance.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, issueProgress, NO_EVIDENCE, NO_OUTCOMES, OUTCOMES_RECORDED, type Store, type TaskMoveCause } from "../../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-progress-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const issue = (body = ""): string => store.createIssue(PLANNER, { title: "t", body });
const task = (issueId: string, state: string): string => store.appendTask(PLANNER, { issueId, title: "t", state, featureId: null });
const merged = (issueId: string): void => {
  const id = task(issueId, "in_progress");
  store.updateTask(PLANNER, id, { state: "done", move: { cause: "merged", causeRef: null } });
};
const section = (...items: string[]): string => ["## Required outcomes", ...items].join("\n");

describe("issueProgress", () => {
  test("an issue with no task and no section: no counts, outcomes null, acceptance the Human's", () => {
    const progress = issueProgress(store, issue("Just a body."))!;
    expect(progress.delivery).toEqual({ tasks: { done: 0, inProgress: 0, inReview: 0, approved: 0, failed: 0, abandoned: 0 }, merged: false });
    expect(progress.outcomes).toBeNull();
    expect(progress.acceptance).toBe(NO_OUTCOMES);
    expect(progress.nextAction).toBe("plan and start a task for it");
  });

  test("an issue the record does not hold has no progress", () => {
    expect(issueProgress(store, "01KA0000000000000000000000")).toBeNull();
  });

  test("counts each task state apart", () => {
    const id = issue();
    for (const state of ["in_progress", "in_progress", "in_review", "approved", "failed", "abandoned", "done"]) task(id, state);
    expect(issueProgress(store, id)!.delivery.tasks).toEqual({ done: 1, inProgress: 2, inReview: 1, approved: 1, failed: 1, abandoned: 1 });
  });

  test("merged work with no section still leaves acceptance to the Human", () => {
    const id = issue();
    merged(id);
    const progress = issueProgress(store, id)!;
    expect(progress.delivery.merged).toBe(true);
    expect(progress.acceptance).toBe(NO_OUTCOMES);
    expect(progress.nextAction).toBe("list its required outcomes and tick each, with its evidence, once the task items that serve it are ticked, or close the issue by hand");
  });

  test("tasks done and merged but outcomes unmet: not accepted, stated plainly", () => {
    const id = issue(section("- [x] login works: tests/login.test.ts passes", "- [ ] logout works", "- [ ] audit logged"));
    merged(id);
    const progress = issueProgress(store, id)!;
    expect(progress.delivery).toMatchObject({ tasks: { done: 1 }, merged: true });
    expect(progress.outcomes).toEqual([
      { status: "met", evidence: "login works: tests/login.test.ts passes" },
      { status: "unmet", evidence: "logout works" },
      { status: "unmet", evidence: "audit logged" },
    ]);
    expect(progress.acceptance).toBe("the work is merged, but 2 required outcomes are unmet, so the issue is not accepted");
    expect(progress.nextAction).toBe("check the evidence for each of the 2 unmet outcomes, then tick it with that evidence once the task items that serve it are ticked, or get the Human's recorded removal; tmb closes the issue once every outcome is ticked or struck out");
  });

  test("all outcomes met and work merged: ready to close", () => {
    const id = issue(section("- [x] one", "- [X] two"));
    merged(id);
    const progress = issueProgress(store, id)!;
    expect(progress.outcomes!.map((each) => each.status)).toEqual(["met", "met"]);
    expect(progress.acceptance).toBe("every required outcome is marked met in the issue body");
    expect(progress.nextAction).toBe("nothing: ready to close");
  });

  test("a struck-out item is removed, its markers dropped from the evidence, and never holds the issue", () => {
    const id = issue(section("- [x] kept", "- [ ] ~~dropped by the Human~~"));
    merged(id);
    const progress = issueProgress(store, id)!;
    expect(progress.outcomes).toEqual([
      { status: "met", evidence: "kept" },
      { status: "removed", evidence: "dropped by the Human" },
    ]);
    expect(progress.nextAction).toBe("nothing: ready to close");
  });

  test("an unmet outcome of an issue blocked by an open issue is blocked", () => {
    const id = issue(section("- [ ] waits on the other", "- [x] done here"));
    const blocker = issue();
    store.linkIssues(id, "blocked_by", blocker, PLANNER);
    merged(id);
    const progress = issueProgress(store, id)!;
    expect(progress.outcomes).toEqual([
      { status: "met", evidence: "done here" },
      { status: "blocked", evidence: "waits on the other" },
    ]);
    expect(progress.acceptance).toBe("the work is merged, but 1 required outcome is unmet (1 blocked), so the issue is not accepted");
    expect(progress.nextAction).toBe("wait for the blocking issues to close, then check the evidence for the 1 blocked outcome, and tick it with that evidence once the task items that serve it are ticked, or get the Human's recorded removal");
  });

  test("once the blocking issue closes, the outcome is unmet again", () => {
    const id = issue(section("- [ ] waits on the other"));
    const blocker = issue();
    store.linkIssues(id, "blocked_by", blocker, PLANNER);
    store.updateIssue(PLANNER, blocker, { state: "closed" });
    expect(issueProgress(store, id)!.outcomes).toEqual([{ status: "unmet", evidence: "waits on the other" }]);
  });

  test("an item with no text after its checkbox has no evidence given", () => {
    const id = issue(section("- [x] "));
    expect(issueProgress(store, id)!.outcomes).toEqual([{ status: "met", evidence: NO_EVIDENCE }]);
  });

  test("the next action follows delivery first", () => {
    const id = issue(section("- [ ] x"));
    const inProgress = task(id, "in_progress");
    expect(issueProgress(store, id)!.nextAction).toBe("finish 1 task in progress");
    const move = (state: string, cause: TaskMoveCause) => store.updateTask(PLANNER, inProgress, { state, move: { cause, causeRef: null, note: "why" } });
    move("failed", "environment_broken");
    expect(issueProgress(store, id)!.nextAction).toBe("rework or abandon 1 failed task");
    move("in_review", "checks_passed");
    expect(issueProgress(store, id)!.nextAction).toBe("review 1 task in review");
    move("approved", "passed_no_remote");
    expect(issueProgress(store, id)!.nextAction).toBe("merge 1 approved task");
    move("done", "folded");
    const progress = issueProgress(store, id)!;
    expect(progress.delivery.merged).toBe(false);
    expect(progress.acceptance).toBe("1 required outcome is unmet, so the issue is not accepted");
    expect(progress.nextAction).toBe("merge the finished work into the base branch");
  });

  test("labels outcome states as recorded in the body, and an issue with no section carries no label", () => {
    expect(OUTCOMES_RECORDED).toBe("outcome states are the checkboxes recorded in the issue body, not verified product acceptance");
    expect(issueProgress(store, issue(section("- [x] one")))!.outcomesRecorded).toBe(OUTCOMES_RECORDED);
    expect(issueProgress(store, issue("no section"))!.outcomesRecorded).toBeNull();
  });

  test("no next action for an unmet outcome suggests ticking or striking alone", () => {
    const id = issue(section("- [ ] one"));
    merged(id);
    const { nextAction } = issueProgress(store, id)!;
    expect(nextAction).toContain("check the evidence");
    expect(nextAction).toContain("the Human's recorded removal");
    expect(nextAction).not.toMatch(/^tick|tick or remove|strike/);
  });

  test("two sections are flagged as an ambiguity, and the unticked item of the second is unmet", () => {
    const id = issue([section("- [x] first"), "", "## Notes", "", section("- [ ] second")].join("\n"));
    merged(id);
    const progress = issueProgress(store, id)!;
    expect(progress.ambiguity).toBe('the body has 2 "## Required outcomes" sections; merge them into one canonical section');
    expect(progress.outcomes).toEqual([
      { status: "met", evidence: "first" },
      { status: "unmet", evidence: "second" },
    ]);
    expect(progress.acceptance).toBe("the work is merged, but 1 required outcome is unmet, so the issue is not accepted");
  });

  test("one section, or none, is no ambiguity", () => {
    expect(issueProgress(store, issue(section("- [ ] one")))!.ambiguity).toBeNull();
    expect(issueProgress(store, issue("no section"))!.ambiguity).toBeNull();
  });

  test("a closed issue needs nothing", () => {
    const id = issue(section("- [ ] x"));
    store.updateIssue(PLANNER, id, { state: "closed" });
    expect(issueProgress(store, id)!.nextAction).toBe("nothing: the issue is closed");
  });
});
