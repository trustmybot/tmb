// Schema version 51: a session's role may change to the one it claimed. A version-50 record opens upgraded with
// its sessions and events unchanged, and a rebuild folds the role the claim set.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { PLANNER, dbPath, downgradeRunHostReportToV51, openTestStore, peek, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const sessions = (db: Database) => db.query("SELECT * FROM sessions ORDER BY id").all();
const events = (db: Database) => db.query("SELECT * FROM events ORDER BY id").all();

test("a v50 record keeps its sessions and events, and a role set after the upgrade survives a rebuild", () => {
  const current = openTestStore();
  const id = current.openSession({ host: "host-a", hostSessionId: "s-1", role: "planner" });
  current.close();
  const db = new Database(dbPath);
  try {
    downgradeRunHostReportToV51(db);
    db.run("PRAGMA user_version = 50");
  } finally {
    db.close();
  }
  const old = peek((v50) => ({ sessions: sessions(v50), events: events(v50) }));

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  peek((now) => {
    expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect({ sessions: sessions(now), events: events(now) }).toEqual(old);
  });
  store.setSessionRole(PLANNER, id, "worker");
  store.setSessionRole(PLANNER, id, "worker");
  store.rebuildProjections();
  expect(store.getSession(id)!.role).toBe("worker");
  expect(store.history(id)).toHaveLength(2);
});
