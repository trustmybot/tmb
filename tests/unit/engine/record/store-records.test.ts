// The records the store writes and reads: issues, comments, tasks, runs, check runs and the rest.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { isId, newId } from "../../../../src/engine/platform/ids.ts";
import { SNIPPET_MAX, type Store } from "../../../../src/engine/record/index.ts";
import { HUMAN, PLANNER, WORKER, openTestStore, peek, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";
import { writeGateDecision } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

function open(): Store {
  store = openTestStore();
  return store;
}

describe("issues and comments", () => {
  test("updateIssue changes state, title, body and milestone; an unknown issue is refused", () => {
    const s = open();
    const id = s.createIssue(HUMAN, { title: "t", body: "b" });
    s.updateIssue(PLANNER, id, { state: "closed", title: "t2", body: "b2", milestone: "M1" });
    expect(s.getIssue(id)).toMatchObject({ state: "closed", title: "t2", body: "b2", milestone: "M1" });
    expect(s.listIssues({ state: "open" })).toEqual([]);
    expect(s.listIssues({ state: "closed" }).map((issue) => issue.id)).toEqual([id]);
    expect(() => s.updateIssue(PLANNER, newId(), { state: "closed" })).toThrow(/no issue/);
    expect(() => s.updateIssue(PLANNER, id, {})).toThrow(/must change/);
    expect(s.history(id)).toHaveLength(2);
  });

  test("newestDecision returns the latest decision, not a later note", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "decide" });
    expect(s.newestDecision(issueId)).toBeNull();
    s.appendComment(HUMAN, { issueId, kind: "decision", body: "use events" });
    const latest = s.appendComment(PLANNER, { issueId, kind: "decision", body: "use ULIDs too" });
    s.appendComment(WORKER, { issueId, kind: "note", body: "a later note" });
    expect(s.newestDecision(issueId)).toMatchObject({ id: latest, body: "use ULIDs too", createdBy: PLANNER });
    expect(s.listComments(issueId).map((d) => d.kind)).toEqual(["decision", "decision", "note"]);
  });
});

describe("small reads", () => {
  test("search finds an issue by a word in its body and returns a short snippet", () => {
    const s = open();
    const id = s.createIssue(HUMAN, { title: "Record store", body: `${"filler words here ".repeat(100)} the zeppelin lands ${"more ".repeat(100)}` });
    s.createIssue(HUMAN, { title: "Unrelated", body: "nothing to see" });
    const hits = s.search("zeppelin", 5);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: "issue", id, issueId: id, title: "Record store", state: "open" });
    expect(hits[0]!.snippet).toContain("zeppelin");
    expect(Array.from(hits[0]!.snippet).length).toBeLessThanOrEqual(SNIPPET_MAX);
    expect(Object.keys(hits[0]!)).not.toContain("body");
  });

  test("search covers comment bodies, follows issue edits and treats query syntax as words", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "Plan" });
    const noteId = s.appendComment(PLANNER, { issueId, kind: "note", body: "the gateway refuses pushes" });
    expect(s.search("gateway")).toMatchObject([{ kind: "comment", id: noteId, issueId, title: "Plan" }]);
    s.updateIssue(HUMAN, issueId, { body: "now about kumquats" });
    expect(s.search("kumquats").map((hit) => hit.id)).toEqual([issueId]);
    expect(s.search('kumquats" OR NOT (').map((hit) => hit.id)).toEqual([issueId]);
    expect(s.search("   ")).toEqual([]);
    expect(() => s.search("x", 0)).toThrow(RangeError);
  });

  test("search matches any word, and ranks more words and a title match first", () => {
    const s = open();
    const oneInBody = s.createIssue(HUMAN, { title: "Alpha", body: "the walrus sleeps" });
    const twoInBody = s.createIssue(HUMAN, { title: "Beta", body: "the walrus eats a mango" });
    const inTitle = s.createIssue(HUMAN, { title: "Walrus", body: "nothing else here" });
    for (let i = 0; i < 5; i++) s.createIssue(HUMAN, { title: `Other ${i}`, body: "unrelated text entirely" });
    expect(s.search("walrus mango zeppelin").map((hit) => hit.id)).toContain(oneInBody);
    const ranked = s.search("walrus mango").map((hit) => hit.id);
    expect(ranked.indexOf(twoInBody)).toBeLessThan(ranked.indexOf(oneInBody));
    expect(s.search("walrus").map((hit) => hit.id)[0]).toBe(inTitle);
  });

  test("search takes several phrasings as one ranked list, each entry once", () => {
    const s = open();
    const first = s.createIssue(HUMAN, { title: "Gateway refuses pushes" });
    const second = s.createIssue(HUMAN, { title: "Kumquats" });
    const both = s.search(["gateway pushes", "kumquats gateway"]).map((hit) => hit.id);
    expect(both.toSorted()).toEqual([first, second].toSorted());
    expect(s.search(["gateway", "kumquats"], 1)).toHaveLength(1);
    expect(s.search([])).toEqual([]);
    expect(s.search(["  ", "( ) * :"])).toEqual([]);
  });

  test("an issue is one hit, its best entry among its row, comments and tasks, with more counting the rest", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "Plan", body: "the walrus sleeps" });
    const noteId = s.appendComment(PLANNER, { issueId, kind: "note", body: "walrus mango" });
    const taskId = s.appendTask(PLANNER, { issueId, title: "Walrus mango kiwi", spec: "{}" });
    for (let i = 0; i < 5; i++) s.createIssue(HUMAN, { title: `Other ${i}`, body: "unrelated text" });
    expect(s.search("walrus mango kiwi")).toEqual([expect.objectContaining({ kind: "task", id: taskId, issueId, more: 2 })]);
    expect(s.search("sleeps")).toEqual([expect.objectContaining({ kind: "issue", id: issueId, more: 0 })]);
    expect(s.search("mango")).toEqual([expect.objectContaining({ id: taskId, more: 1 })]);
    expect(s.search("walrus", 1)[0]).toMatchObject({ id: taskId, more: 2 });
    expect(noteId).not.toBe(taskId);
  });

  test("the limit counts issues: it is filled with different issues, in the order of their best entries", () => {
    const s = open();
    const loud = s.createIssue(HUMAN, { title: "Walrus walrus", body: "walrus" });
    for (let i = 0; i < 12; i++) s.appendComment(PLANNER, { issueId: loud, kind: "note", body: "walrus walrus walrus" });
    const quiet = Array.from({ length: 4 }, (_, i) => s.createIssue(HUMAN, { title: `Quiet ${i}`, body: `one walrus among ${"other words ".repeat(20)}` }));
    for (let i = 0; i < 40; i++) s.createIssue(HUMAN, { title: `Other ${i}`, body: "unrelated text" });
    const hits = s.search("walrus", 3);
    expect(hits).toHaveLength(3);
    expect(new Set(hits.map((hit) => hit.issueId)).size).toBe(3);
    expect(hits[0]).toMatchObject({ issueId: loud, more: 12 });
    expect(s.search("walrus").map((hit) => hit.issueId).toSorted()).toEqual([loud, ...quiet].toSorted());
  });

  test("a word repeated across phrasings, in any case or punctuation, counts once", () => {
    const s = open();
    const rare = s.createIssue(HUMAN, { title: "A", body: "walrus mango" });
    const repeated = s.createIssue(HUMAN, { title: "B", body: "kiwi kiwi" });
    for (let i = 0; i < 5; i++) s.createIssue(HUMAN, { title: `Other ${i}`, body: "unrelated text" });
    const once = s.search(["walrus mango kiwi"]).map((hit) => hit.id);
    expect(once).toEqual([rare, repeated]);
    expect(s.search(["walrus mango kiwi", "Kiwi, KIWI. kiwi!", "(kiwi)", "kiwi?", "kiwi;", "'kiwi'"]).map((hit) => hit.id)).toEqual(once);
  });

  test("FTS5 query syntax and a very long query never raise", () => {
    const s = open();
    const id = s.createIssue(HUMAN, { title: "Plan", body: "near the title column" });
    for (const text of ['"', 'a "b', "NEAR(plan column, 2)", "title:plan", "{title body}: plan", "plan*", "^plan", "plan AND NOT (column OR", "- plan +"]) {
      expect(s.search(text).every((hit) => hit.id === id)).toBe(true);
    }
    expect(s.search("title:zebra")).toEqual([]);
    expect(s.search(`plan ${Array.from({ length: 2000 }, (_, i) => `w${i}`).join(" ")}`).map((hit) => hit.id)).toEqual([id]);
  });

  test("listIssues truncates the body to a snippet; getIssue returns it whole", () => {
    const s = open();
    const body = "word ".repeat(500).trim();
    const id = s.createIssue(HUMAN, { title: "Long", body });
    const [summary] = s.listIssues();
    expect(summary).toEqual({ id, ref: null, title: "Long", state: "open", milestone: null, snippet: expect.any(String), priority: null, type: null, status: "backlog", statusCategory: "backlog", active: false, labels: [], assignees: [], links: [], blocked: false });
    expect(Array.from(summary!.snippet).length).toBe(SNIPPET_MAX);
    expect(summary!.snippet.endsWith("…")).toBe(true);
    expect(s.getIssue(id)?.body).toBe(body);
  });
});

describe("task, run and check run updates", () => {
  test("close a task, end a run and end a check run as events, and survive a rebuild", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "parent" });
    const presetId = newId();
    const taskId = s.appendTask(PLANNER, { id: presetId, issueId, title: "a task", state: "in_progress", branch: "tmb/x", worktree: "/w", baseCommit: "b0" });
    expect(taskId).toBe(presetId);
    expect(() => s.appendTask(PLANNER, { id: "not-an-id", issueId, title: "x" })).toThrow(/record id/);
    expect(s.listTasks("in_progress").map((task) => task.id)).toEqual([taskId]);

    const first = s.appendRun(WORKER, { taskId, role: "worker" });
    const other = s.appendRun(WORKER, { role: "worker" });
    expect(s.openRuns("worker").map((run) => run.id)).toEqual([first, other]);
    expect(s.openRuns("worker", taskId).map((run) => run.id)).toEqual([first]);
    s.endRun(WORKER, first, { outcome: "stopped" });
    expect(s.openRuns("worker").map((run) => run.id)).toEqual([other]);

    const checkId = s.appendCheckRun(WORKER, { taskId, commitSha: "c1" });
    expect(s.listCheckRuns(taskId)[0]).toMatchObject({ endedAt: null, result: null, commands: [] });
    s.endCheckRun(WORKER, checkId, { result: "passed", commands: [{ command: "true", status: "passed", exitCode: 0 }] });
    s.updateTask(WORKER, taskId, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "c1" });

    expect(s.getTask(taskId)).toMatchObject({ state: "done", commitSha: "c1", worktree: "/w", baseCommit: "b0" });
    expect(s.listTasks("in_progress")).toEqual([]);
    expect(s.listCheckRuns(taskId)[0]).toMatchObject({ result: "passed", commands: [{ command: "true", status: "passed", exitCode: 0 }] });
    expect(s.history(taskId).map((event) => event.type)).toEqual(["created", "updated"]);
    expect(s.history(checkId).map((event) => event.type)).toEqual(["created", "updated"]);

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a transaction's writes stand or fall together", () => {
    const s = open();
    expect(() =>
      s.transaction(() => {
        s.createIssue(HUMAN, { title: "rolled back" });
        throw new Error("refused");
      }),
    ).toThrow("refused");
    expect(s.listIssues()).toEqual([]);
  });
});

describe("the other records", () => {
  test("tasks, runs, check runs, reviews and gate decisions each append an event and a row", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "parent" });
    const taskId = s.appendTask(PLANNER, { issueId, title: "a task" });
    const runId = s.appendRun(WORKER, { taskId, role: "worker", cost: { usd: 0.5 } });
    const plannerRun = s.appendRun(PLANNER, { role: "planner" });
    const checkId = s.appendCheckRun(WORKER, { taskId, commitSha: "deadbeef" });
    const reviewId = s.appendReview(PLANNER, { taskId, commitSha: "deadbeef", verdict: "fail", findings: [] });
    const guardId = writeGateDecision(s, PLANNER, { event: "edit", decision: "allow", reason: "in scope" });
    const waiverId = s.recordWaiver(HUMAN, { taskId, commitSha: "deadbeef", reason: "a typo" });

    for (const id of [taskId, runId, plannerRun, checkId, reviewId, waiverId]) {
      expect(isId(id)).toBe(true);
      expect(s.history(id).map((event) => event.type)).toEqual(["created"]);
    }
    expect(isId(guardId)).toBe(true);
    // A gate decision is written pending, then answered.
    expect(s.history(guardId).map((event) => event.type)).toEqual(["created", "updated"]);
    peek((db) => {
      expect(db.query("SELECT issue_id, state, created_by FROM tasks").get()).toEqual({
        issue_id: issueId,
        state: "pending",
        created_by: JSON.stringify(PLANNER),
      });
      expect(db.query("SELECT task_id, cost FROM runs WHERE id = ?").get(runId)).toEqual({ task_id: taskId, cost: '{"usd":0.5}' });
      expect(db.query("SELECT task_id FROM runs WHERE id = ?").get(plannerRun)).toEqual({ task_id: null });
      expect(db.query("SELECT commit_sha, ended_at FROM check_runs").get()).toEqual({ commit_sha: "deadbeef", ended_at: null });
      expect(db.query("SELECT task_id, feature_id, commit_sha, verdict, findings FROM reviews").get()).toEqual({
        task_id: taskId,
        feature_id: null,
        commit_sha: "deadbeef",
        verdict: "fail",
        findings: "[]",
      });
      expect(db.query("SELECT decision, reason FROM gate_decisions").get()).toEqual({ decision: "allow", reason: "in scope" });
      expect(db.query("SELECT task_id, feature_id, commit_sha, reason FROM waivers").get()).toEqual({ task_id: taskId, feature_id: null, commit_sha: "deadbeef", reason: "a typo" });
    });
  });
});
