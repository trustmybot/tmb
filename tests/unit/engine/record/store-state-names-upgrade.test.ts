// Schema version 31: tasks and feature branches take the adopted state names (in_progress, done,
// approved, abandoned), and `drop_reason` becomes `abandon_reason`. A version-30 record holding every
// old value opens upgraded, keeps its events as written, and a rebuild from them gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Store, openStore } from "../../../../src/engine/record/index.ts";
import { currentEventData } from "../../../../src/engine/record/projections.ts";
import { HUMAN, PLANNER, WORKER, dbPath, downgradeTableNamesToV31, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const OLD_TASK: Record<string, string> = { in_progress: "open", done: "closed", approved: "ready", abandoned: "dropped" };
const OLD_FEATURE: Record<string, string> = { approved: "ready", abandoned: "dropped" };

/** Writes a record at the current version holding every renamed task and feature state, and abandon reasons. */
function writeRecord(s: Store): void {
  const issueId = s.createIssue(HUMAN, { title: "rename the states" });
  const open = s.createFeature(PLANNER, { name: "feat/open", baseBranch: "main", baseCommit: "b0" });
  const approved = s.createFeature(PLANNER, { name: "feat/approved", baseBranch: "main", baseCommit: "b0" });
  const abandoned = s.createFeature(PLANNER, { name: "feat/abandoned", baseBranch: "main", baseCommit: "b0" });
  const closed = s.createFeature(PLANNER, { name: "feat/closed", baseBranch: "main", baseCommit: "b0" });
  s.updateFeature(PLANNER, approved, { state: "approved" });
  s.updateFeature(PLANNER, abandoned, { state: "abandoned", abandonReason: "superseded" });
  s.updateFeature(PLANNER, closed, { state: "closed" });
  const task = (title: string) => s.appendTask(PLANNER, { issueId, title, state: "in_progress", featureId: open, branch: `tmb/${title}`, baseCommit: "b0" });
  task("stays-in-progress");
  const done = task("done");
  s.updateTask(WORKER, done, { state: "done", move: { cause: "checks_passed", causeRef: null }, commitSha: "c1" });
  const approvedTask = task("approved");
  s.updateTask(PLANNER, approvedTask, { state: "in_review", move: { cause: "checks_passed", causeRef: null } });
  s.updateTask(PLANNER, approvedTask, { state: "approved", move: { cause: "passed_no_remote", causeRef: null } });
  const abandonedTask = task("abandoned");
  s.updateTask(PLANNER, abandonedTask, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" }, abandonReason: "not needed" });
  const failed = task("failed");
  s.updateTask(PLANNER, failed, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "no network" } });
}

/** Turns a current record back into what version 30 stored: the old state names, `drop_reason`, and events naming both. */
function downgradeToV30(): void {
  const db = new Database(dbPath);
  try {
    downgradeTableNamesToV31(db);
    db.run("ALTER TABLE tasks RENAME COLUMN abandon_reason TO drop_reason");
    db.run("ALTER TABLE features RENAME COLUMN abandon_reason TO drop_reason");
    for (const [table, names] of [["tasks", OLD_TASK], ["features", OLD_FEATURE]] as const) {
      for (const [now, old] of Object.entries(names)) db.query(`UPDATE ${table} SET state = ? WHERE state = ?`).run(old, now);
    }
    // The events table refuses an UPDATE; its triggers are lifted for this rewrite and put back after it.
    const triggers = db.query("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'").all() as { name: string; sql: string }[];
    for (const trigger of triggers) db.run(`DROP TRIGGER ${trigger.name}`);
    const events = db.query("SELECT id, record_kind, data FROM events WHERE record_kind IN ('task', 'feature')").all() as { id: string; record_kind: string; data: string }[];
    for (const event of events) {
      const data = JSON.parse(event.data) as Record<string, unknown>;
      const names = event.record_kind === "task" ? OLD_TASK : OLD_FEATURE;
      if (typeof data.state === "string" && names[data.state] !== undefined) data.state = names[data.state];
      if ("abandon_reason" in data) {
        data.drop_reason = data.abandon_reason;
        delete data.abandon_reason;
      }
      db.query("UPDATE events SET data = ? WHERE id = ?").run(JSON.stringify(data), event.id);
    }
    for (const trigger of triggers) db.run(trigger.sql);
    db.run("PRAGMA user_version = 30");
  } finally {
    db.close();
  }
}

describe("an upgrade from v30 to the adopted state names", () => {
  test("a v30 record holding every old task and feature state, and drop_reason, opens with the new names; its events stay as written and a rebuild gives the same rows", () => {
    const current = openTestStore();
    writeRecord(current);
    const expected = peek(snapshot);
    current.close();
    downgradeToV30();

    const v30 = peek((db) => ({
      taskStates: (db.query("SELECT DISTINCT state FROM tasks ORDER BY state").all() as { state: string }[]).map((row) => row.state),
      featureStates: (db.query("SELECT DISTINCT state FROM features ORDER BY state").all() as { state: string }[]).map((row) => row.state),
      events: db.query("SELECT * FROM events ORDER BY id").all(),
    }));
    expect(v30.taskStates).toEqual(["closed", "dropped", "failed", "open", "ready"]);
    expect(v30.featureStates).toEqual(["closed", "dropped", "open", "ready"]);
    expect(JSON.stringify(v30.events)).toContain("drop_reason");
    expect(JSON.stringify(v30.events)).not.toContain("abandon_reason");

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 37 });
      expect(snapshot(db)).toEqual(expected);
      expect(db.query("SELECT * FROM events ORDER BY id").all()).toEqual(v30.events);
    });
    expect(s.listTasks("abandoned").map((task) => [task.title, task.abandonReason])).toEqual([["abandoned", "not needed"]]);
    expect(s.listTasks("done").map((task) => task.title)).toEqual(["done"]);
    expect(s.listTasks("approved").map((task) => task.title)).toEqual(["approved"]);
    expect(s.listTasks("in_progress").map((task) => task.title)).toEqual(["stays-in-progress"]);
    expect(s.listTasks("open")).toEqual([]);

    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(expected);
  });
});

describe("an event an older tmb wrote is read by the new names", () => {
  test("a task's and a feature's old state and drop_reason come back renamed; other states, kinds and keys stay", () => {
    expect(currentEventData("task", { state: "open" })).toEqual({ state: "in_progress" });
    expect(currentEventData("task", { state: "closed", commit_sha: "c1" })).toEqual({ state: "done", commit_sha: "c1" });
    expect(currentEventData("task", { state: "ready" })).toEqual({ state: "approved" });
    expect(currentEventData("task", { state: "dropped", drop_reason: "why" })).toEqual({ state: "abandoned", abandon_reason: "why" });
    expect(currentEventData("task", { state: "in_review" })).toEqual({ state: "in_review" });
    expect(currentEventData("task", { state: "failed" })).toEqual({ state: "failed" });
    expect(currentEventData("feature", { state: "ready" })).toEqual({ state: "approved" });
    expect(currentEventData("feature", { state: "dropped", drop_reason: "why" })).toEqual({ state: "abandoned", abandon_reason: "why" });
    expect(currentEventData("feature", { state: "open" })).toEqual({ state: "open" });
    expect(currentEventData("feature", { state: "closed" })).toEqual({ state: "closed" });
    expect(currentEventData("issue", { state: "closed" })).toEqual({ state: "closed" });
    const data = { state: "in_progress" };
    expect(currentEventData("task", data)).toBe(data);
  });
});
