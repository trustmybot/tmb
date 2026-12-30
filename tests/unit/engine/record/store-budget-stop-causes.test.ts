// Schema version 70: a run's stop cause may be `max_budget` or `input_required`. The step changes no row, so a
// version-69 record opens with its rows and its events as they were, and then takes both causes.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { openStore, SCHEMA_VERSION, type Store, STOP_CAUSES } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeQuestionsToV70, expectRebuildEqual, EVENTS_SQL, openTestStore, peek, PLANNER, snapshot, useStoreFixture, WORKER } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

test("a v69 record keeps its rows and events, and takes the two new stop causes, which a rebuild gives back", () => {
  const old = openTestStore();
  const taskId = old.appendTask(PLANNER, { issueId: old.createIssue(PLANNER, { title: "Goal" }), title: "Work" });
  old.endRun(WORKER, old.appendRun(WORKER, { taskId, role: "worker" }), { outcome: "stopped", stopCause: "max_turns", stopDetail: "hit 200 turns" });
  old.close();
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query(EVENTS_SQL).all() });
  const before = peek(read);
  const db = new Database(dbPath);
  downgradeQuestionsToV70(db);
  db.run("PRAGMA user_version = 69");
  db.close();

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(before);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  for (const stopCause of ["max_budget", "input_required"] as const) {
    expect(STOP_CAUSES).toContain(stopCause);
    const id = store.appendRun(WORKER, { taskId, role: "worker" });
    store.endRun(WORKER, id, { outcome: "stopped", stopCause, stopDetail: "why" });
    expect(store.getRun(id)).toMatchObject({ stopCause, stopDetail: "why" });
  }
  expectRebuildEqual(store);
});
