// A task's move cause `dropped` is now `abandoned`, like the state task_abandon moves it to. No
// column stores the cause, so there is no schema step: an event written before the rename keeps
// `dropped` and reads as `abandoned`, and a rebuild from such events succeeds.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { currentEventData } from "../../../../src/engine/record/projections.ts";
import { NOTED_MOVE_CAUSES, TASK_MOVE_CAUSES } from "../../../../src/engine/record/values.ts";
import { HUMAN, PLANNER, dbPath, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

/** Writes an abandoned task, and returns its id. */
function writeAbandonedTask(s: Store): string {
  const issueId = s.createIssue(HUMAN, { title: "rename the cause" });
  const taskId = s.appendTask(PLANNER, { issueId, title: "abandoned", state: "in_progress" });
  s.updateTask(PLANNER, taskId, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" }, abandonReason: "not needed" });
  return taskId;
}

/** Rewrites the stored task events' cause `abandoned` to `dropped`, as a tmb before the rename wrote it. */
function writeOldCause(): void {
  const db = new Database(dbPath);
  try {
    // The events table refuses an UPDATE; its triggers are lifted for this rewrite and put back after it.
    const triggers = db.query("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'").all() as { name: string; sql: string }[];
    for (const trigger of triggers) db.run(`DROP TRIGGER ${trigger.name}`);
    const events = db.query("SELECT id, data FROM events WHERE record_kind = 'task'").all() as { id: string; data: string }[];
    for (const event of events) {
      const data = JSON.parse(event.data) as Record<string, unknown>;
      if (data.cause !== "abandoned") continue;
      data.cause = "dropped";
      db.query("UPDATE events SET data = ? WHERE id = ?").run(JSON.stringify(data), event.id);
    }
    for (const trigger of triggers) db.run(trigger.sql);
  } finally {
    db.close();
  }
}

describe("a task's move cause `abandoned`", () => {
  test("is on the list in place of `dropped`, and a move with `dropped` is refused", () => {
    expect(TASK_MOVE_CAUSES).toContain("abandoned");
    expect(TASK_MOVE_CAUSES as readonly string[]).not.toContain("dropped");
    const s = (store = openTestStore());
    const issueId = s.createIssue(HUMAN, { title: "Goal" });
    const taskId = s.appendTask(PLANNER, { issueId, title: "Work", state: "in_progress" });
    expect(() => s.updateTask(PLANNER, taskId, { state: "abandoned", move: { cause: "dropped" as never, causeRef: null, note: "why" } })).toThrow(ValueError);
  });

  test("needs a note saying why", () => {
    expect(NOTED_MOVE_CAUSES).toContain("abandoned");
    const s = (store = openTestStore());
    const issueId = s.createIssue(HUMAN, { title: "Goal" });
    const taskId = s.appendTask(PLANNER, { issueId, title: "Work", state: "in_progress" });
    expect(() => s.updateTask(PLANNER, taskId, { state: "abandoned", move: { cause: "abandoned", causeRef: null } })).toThrow(/must carry a note/);
  });
});

describe("a task event an older tmb wrote with cause `dropped`", () => {
  test("reads back as `abandoned`; other causes, kinds and keys stay", () => {
    expect(currentEventData("task", { state: "abandoned", cause: "dropped", note: "why" })).toEqual({ state: "abandoned", cause: "abandoned", note: "why" });
    expect(currentEventData("task", { state: "dropped", cause: "dropped" })).toEqual({ state: "abandoned", cause: "abandoned" });
    expect(currentEventData("task", { state: "done", cause: "checks_passed" })).toEqual({ state: "done", cause: "checks_passed" });
    expect(currentEventData("run", { cause: "dropped" })).toEqual({ cause: "dropped" });
  });

  test("keeps `dropped` as written, reads as `abandoned` through the event log, and a rebuild gives the same rows", () => {
    const current = openTestStore();
    const taskId = writeAbandonedTask(current);
    const expected = peek(snapshot);
    current.close();
    writeOldCause();
    const stored = peek((db) => db.query("SELECT * FROM events ORDER BY id").all());
    expect(JSON.stringify(stored)).toContain('\\"cause\\":\\"dropped\\"');

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    const move = s.history(taskId).find((event) => event.data.state === "abandoned")!.data;
    expect(move).toMatchObject({ cause: "abandoned", cause_ref: null, note: "not needed" });

    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(expected);
    expect(peek((db) => db.query("SELECT * FROM events ORDER BY id").all())).toEqual(stored);
    expect(s.getTask(taskId)!.state).toBe("abandoned");
  });
});
