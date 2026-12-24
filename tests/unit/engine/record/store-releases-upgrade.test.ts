// Schema version 56: a record keeps a repo's releases and tags. A version-54 record opens upgraded equal to a fresh one, with none held.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeLabelsToV54, expectRebuildEqual, HUMAN, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

test("a v54 record upgraded equals a fresh one, in its rows, its events and its schema", () => {
  const current = openTestStore();
  current.createIssue(HUMAN, { title: "Held" });
  current.close();
  const schema = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name LIKE '%release%' ORDER BY name").all();
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all(), schema: schema(db) });
  const fresh = peek(read);
  expect(fresh.schema.length).toBeGreaterThan(0);
  const db = new Database(dbPath);
  try {
    downgradeLabelsToV54(db);
    expect(schema(db)).toEqual([]);
    db.run("PRAGMA user_version = 54");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  expect(fresh.rows.releases).toEqual([]);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
});
