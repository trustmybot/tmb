// Schema version 68: a feature branch keeps the ordinary review the planner last opened on it. A version-67 record opens
// upgraded equal to a fresh one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { openStore, SCHEMA_VERSION, type Store, ValueError } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeOpenedReviewToV67, expectRebuildEqual, HUMAN, openTestStore, peek, PLANNER, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const feature = (s: Store) => s.createFeature(HUMAN, { name: "feat/goal", baseBranch: "main", baseCommit: "b".repeat(40) });

test("a v67 record upgraded equals a fresh one, in its rows, its events and its schema, with no opened review on an old feature branch", () => {
  const current = openTestStore();
  feature(current);
  current.close();
  const schema = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name = 'features' ORDER BY name").all();
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all(), schema: schema(db) });
  const fresh = peek(read);
  const db = new Database(dbPath);
  try {
    downgradeOpenedReviewToV67(db);
    expect(schema(db)).not.toEqual(fresh.schema);
    db.run("PRAGMA user_version = 67");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  expect(store.findFeature("feat/goal")!.openedReview).toBeNull();
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
});

test("the last opened review replaces the one before, is kept by a later change of the branch, and is back after a rebuild", () => {
  store = openTestStore();
  const id = feature(store);
  store.updateFeature(PLANNER, id, { openedReview: "deep" });
  store.updateFeature(PLANNER, id, { state: "pr_open" });
  expect(store.getFeature(id)!.openedReview).toBe("deep");
  store.updateFeature(PLANNER, id, { openedReview: "standard" });
  expectRebuildEqual(store);
  expect(store.getFeature(id)!.openedReview).toBe("standard");
});

test("a value that is no ordinary review is refused", () => {
  store = openTestStore();
  const s = store;
  const id = feature(s);
  expect(() => s.updateFeature(PLANNER, id, { openedReview: "panel" as "deep" })).toThrow(ValueError);
});
