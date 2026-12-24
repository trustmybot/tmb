// Schema version 34: a run that hit its turn limit is `max_turns`, no longer `out_of_turns`, and a run
// stopped from outside is `canceled`, no longer `killed`. A version-33 record holding both opens
// upgraded with the same rows under the new names, keeps its events as written, and a rebuild from
// them gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { currentEventData } from "../../../../src/engine/record/projections.ts";
import { BACKFILLED_EFFORT, PLANNER, WORKER, dbPath, downgradeStopCausesToV33, openTestStore, peek, snapshot, useStoreFixture, EVENTS_SQL } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

type Written = { maxTurns: string; canceled: string; stuck: string; finished: string };

/** Writes a record at the current version holding runs stopped at their turn limit, canceled and stuck, and one finished. */
function writeRecord(s: Store): Written {
  const issueId = s.createIssue(PLANNER, { title: "Goal" });
  const taskId = s.appendTask(PLANNER, { issueId, title: "Work" });
  const run = (end: Parameters<Store["endRun"]>[2]): string => {
    const id = s.appendRun(WORKER, { taskId, role: "worker" });
    s.endRun(WORKER, id, end);
    return id;
  };
  return {
    maxTurns: run({ outcome: "stopped", stopCause: "max_turns", stopDetail: "hit 200 turns" }),
    canceled: run({ outcome: "stopped", stopCause: "canceled", stopDetail: "the approach is wrong" }),
    stuck: run({ outcome: "stopped", stopCause: "stuck" }),
    finished: run({ outcome: "finished" }),
  };
}

/** Turns a current record back into what version 33 stored. */
function downgradeToV33(): void {
  const db = new Database(dbPath);
  try {
    downgradeStopCausesToV33(db);
    db.run("PRAGMA user_version = 33");
  } finally {
    db.close();
  }
}

describe("an upgrade from v33 to the adopted stop cause names", () => {
  test("a v33 record holding runs stopped out_of_turns and killed opens at v34 with them max_turns and canceled and every other row the same; its events stay as written and a rebuild gives the same rows", () => {
    const current = openTestStore();
    const written = writeRecord(current);
    const rows = peek(snapshot);
    // Every run has ended with no effort, so version 46 fills it.
    const expected = { ...rows, runs: rows.runs!.map((row) => ({ ...(row as object), ...BACKFILLED_EFFORT })) };
    current.close();
    downgradeToV33();

    const v33 = peek((db) => ({
      runs: db.query("SELECT id, stop_cause FROM runs ORDER BY id").all(),
      events: db.query(EVENTS_SQL).all(),
      old: db.query("SELECT COUNT(*) AS n FROM events WHERE record_kind = 'run' AND json_extract(data, '$.stop_cause') IN ('out_of_turns', 'killed')").get(),
    }));
    expect(v33.runs).toEqual([
      { id: written.maxTurns, stop_cause: "out_of_turns" },
      { id: written.canceled, stop_cause: "killed" },
      { id: written.stuck, stop_cause: "stuck" },
      { id: written.finished, stop_cause: null },
    ]);
    expect(v33.old).toEqual({ n: 2 });

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(snapshot(db)).toEqual(expected);
      expect(db.query(EVENTS_SQL).all()).toEqual(v33.events);
    });

    expect(s.getRun(written.maxTurns)).toMatchObject({ outcome: "stopped", stopCause: "max_turns", stopDetail: "hit 200 turns" });
    expect(s.getRun(written.canceled)).toMatchObject({ outcome: "stopped", stopCause: "canceled", stopDetail: "the approach is wrong" });

    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(expected);
  });

  test("a new run end refuses the old stop causes", () => {
    const s = (store = openTestStore());
    const issueId = s.createIssue(PLANNER, { title: "Goal" });
    const run = s.appendRun(WORKER, { taskId: s.appendTask(PLANNER, { issueId, title: "Work" }), role: "worker" });
    expect(() => s.endRun(WORKER, run, { outcome: "stopped", stopCause: "out_of_turns" as never })).toThrow(ValueError);
    expect(() => s.endRun(WORKER, run, { outcome: "stopped", stopCause: "killed" as never })).toThrow(ValueError);
  });
});

describe("a run event an older tmb wrote is read by the new stop cause names", () => {
  test("out_of_turns reads as max_turns and killed as canceled; other causes, and other kinds' fields, stay", () => {
    expect(currentEventData("run", { outcome: "stopped", stop_cause: "out_of_turns", stop_detail: "d" })).toEqual({ outcome: "stopped", stop_cause: "max_turns", stop_detail: "d" });
    expect(currentEventData("run", { outcome: "stopped", stop_cause: "killed" })).toEqual({ outcome: "stopped", stop_cause: "canceled" });
    expect(currentEventData("run", { stop_cause: "stuck" })).toEqual({ stop_cause: "stuck" });
    expect(currentEventData("task", { stop_cause: "killed" })).toEqual({ stop_cause: "killed" });
    const data = { stop_cause: "max_turns" };
    expect(currentEventData("run", data)).toBe(data);
  });
});
