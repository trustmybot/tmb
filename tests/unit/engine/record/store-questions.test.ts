// Schema version 71: the questions roles ask the planner in the middle of a run (trustmybot/tmb#1167): the table's step, what a
// question holds, and when it waits for nothing any more.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { openStore, SCHEMA_VERSION, type Store, ValueError } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeQuestionsToV70, expectRebuildEqual, HUMAN, openTestStore, peek, PLANNER, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store;
let opened = false;
const open = () => {
  store = openTestStore();
  opened = true;
  return store;
};
useStoreFixture(() => {
  if (opened) store.close();
  opened = false;
});

const WORKER = { kind: "agent", role: "worker", host: "host-b" } as const;
const REVIEWER = { kind: "agent", role: "reviewer", host: "host-b" } as const;
const HOST_SESSION = { host: "claude-code", hostSessionId: "s", role: "worker" } as const;
const aTask = () => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "Goal" }), title: "Work", state: "in_progress" });
const aFeature = () => store.createFeature(HUMAN, { name: "feat/goal", baseBranch: "main", baseCommit: "b".repeat(40) });
/** A run on `target` in a session of its own, with one question. */
function asked(target: { taskId?: string; featureId?: string }, role: "worker" | "reviewer" = "worker") {
  const session = store.openSession({ ...HOST_SESSION, role });
  const run = store.appendRun({ ...WORKER, role, session }, { ...target, role });
  return { session, run, question: store.questions.ask({ ...WORKER, role, session }, { runId: run, question: "A or B?" }) };
}

test("a v70 record upgraded equals a fresh one, in its rows, its events and its schema", () => {
  open();
  store.appendRun(WORKER, { taskId: aTask(), role: "worker" });
  store.close();
  opened = false;
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all(), schema: db.query("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'questions' ORDER BY name").all() });
  const fresh = peek(read);
  const db = new Database(dbPath);
  downgradeQuestionsToV70(db);
  db.run("PRAGMA user_version = 70");
  db.close();
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  opened = true;
  expect(peek(read)).toEqual(fresh);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
});

describe("a run's question", () => {
  test("is kept as given with its options, takes its answer once given, and is back after a rebuild", () => {
    open();
    const run = store.appendRun(WORKER, { taskId: aTask(), role: "worker" });
    const { id } = store.questions.ask(WORKER, { runId: run, question: "Which name?\nTell me.", options: ["one", "two"], recommended: "two" });
    expect(store.questions.get(id)).toMatchObject({ runId: run, question: "Which name?\nTell me.", options: ["one", "two"], recommended: "two", askedAt: expect.any(String), answer: null, answeredBy: null, answeredAt: null });
    expect(store.questions.answer(PLANNER, id, "two", "user")).toMatchObject({ answer: "two", answeredBy: "user", answeredAt: expect.any(String) });
    expect(store.questions.ofRun(run)?.id).toBe(id);
    expectRebuildEqual(store);
    expect(store.questions.get(id)).toMatchObject({ options: ["one", "two"], answer: "two" });
  });

  test("is refused while another of the run is open, and an answer from no one on the list is refused", () => {
    open();
    const run = store.appendRun(WORKER, { taskId: aTask(), role: "worker" });
    const { id } = store.questions.ask(WORKER, { runId: run, question: "First?" });
    expect(() => store.questions.ask(WORKER, { runId: run, question: "Second?" })).toThrow();
    expect(() => store.questions.answer(PLANNER, id, "yes", "worker" as "user")).toThrow(ValueError);
    expect(store.questions.waiting().map((each) => each.id)).toEqual([id]);
  });
});

describe("a question waits for nothing any more", () => {
  test("once a run of the same session continues its run, but not while only answered", () => {
    open();
    const taskId = aTask();
    const { session, run, question } = asked({ taskId });
    store.endRun(WORKER, run, { outcome: "stopped", stopCause: "input_required" });
    store.questions.answer(PLANNER, question.id, "A", "planner");
    expect(store.questions.shownOn({ taskId })?.id).toBe(question.id);
    const next = store.appendRun({ ...WORKER, session }, { taskId, role: "worker", resumedFrom: run });
    expect(store.questions.over(question)).toEqual({ reason: "continued", runId: next });
    expect(store.questions.waiting()).toEqual([]);
  });

  test("once a newer run of the role took the task over, or the task left in_progress", () => {
    open();
    const first = asked({ taskId: aTask() });
    const newer = store.appendRun(WORKER, { taskId: store.getRun(first.run)!.taskId!, role: "worker" });
    expect(store.questions.over(first.question)).toEqual({ reason: "replaced", runId: newer });
    const taskId = aTask();
    const second = asked({ taskId });
    store.updateTask(PLANNER, taskId, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } });
    expect(store.questions.over(second.question)).toEqual({ reason: "task_closed", taskId, state: "abandoned" });
  });

  test("once the feature branch it is on was judged or closed, but not by another host's panel report", async () => {
    open();
    const featureId = aFeature();
    const { run, question } = asked({ featureId }, "reviewer");
    await Bun.sleep(5);
    const other = store.appendRun(REVIEWER, { role: "reviewer" });
    store.appendReview(REVIEWER, { verdict: "panel", findings: [], featureId, commitSha: "c".repeat(40), runId: other });
    expect(store.questions.over(question)).toBeNull();
    store.appendReview(REVIEWER, { verdict: "pass", findings: [], featureId, commitSha: "c".repeat(40), runId: run });
    expect(store.questions.over(question)).toEqual({ reason: "reviewed", feature: "feat/goal" });
    store.updateFeature(PLANNER, featureId, { state: "merged" });
    expect(store.questions.over(question)).toEqual({ reason: "feature_closed", feature: "feat/goal", state: "merged" });
  });

  test("never by a later run of its role, when its run is on no task and no feature branch", () => {
    open();
    const { question } = asked({});
    store.appendRun(WORKER, { role: "worker" });
    expect(store.questions.over(question)).toBeNull();
  });
});
