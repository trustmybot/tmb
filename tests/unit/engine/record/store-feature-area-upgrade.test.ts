// Schema version 36: a feature branch names its code graph area in the nullable `features.area`. A
// version-35 record opens upgraded with every row kept and each feature's area NULL, keeps its events as
// written, and a rebuild from them gives the same rows. A current record takes the area from the created
// event and from a reopen's updated event, and a rebuild gives the same.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { HUMAN, dbPath, downgradeFeatureAreaToV35, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

/** Turns a current record back into what version 35 stored. */
function downgradeToV35(): void {
  const db = new Database(dbPath);
  try {
    downgradeFeatureAreaToV35(db);
    db.run("PRAGMA user_version = 35");
  } finally {
    db.close();
  }
}

describe("an upgrade from v35 to features.area", () => {
  test("a v35 record opens at v36 with every row kept and each feature's area NULL; its events stay as written and a rebuild gives the same rows", () => {
    expect(SCHEMA_VERSION).toBe(36);
    const current = openTestStore();
    const open = current.createFeature(HUMAN, { name: "feat/open", baseBranch: "main", baseCommit: "c1" });
    const merged = current.createFeature(HUMAN, { name: "feat/merged", baseBranch: "main", baseCommit: "c2" });
    current.updateFeature(HUMAN, merged, { state: "merged" });
    current.appendTask(HUMAN, { issueId: current.createIssue(HUMAN, { title: "t" }), title: "a task", featureId: open });
    const expected = peek(snapshot);
    current.close();
    downgradeToV35();

    const v35 = peek((db) => ({
      columns: (db.query("PRAGMA table_info(features)").all() as { name: string }[]).map((column) => column.name),
      events: db.query("SELECT * FROM events ORDER BY id").all(),
    }));
    expect(v35.columns).not.toContain("area");

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 36 });
      expect(snapshot(db)).toEqual(expected);
      expect(db.query("SELECT name, area FROM features ORDER BY id").all()).toEqual([
        { name: "feat/open", area: null },
        { name: "feat/merged", area: null },
      ]);
      expect(db.query("SELECT * FROM events ORDER BY id").all()).toEqual(v35.events);
    });

    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(expected);
  });
});

describe("features.area", () => {
  test("is set from the created event and from a reopen's updated event, and a rebuild from events gives the same table", () => {
    const s = (store = openTestStore());
    const withArea = s.createFeature(HUMAN, { name: "feat/login", baseBranch: "main", baseCommit: "c1", area: "login" });
    const without = s.createFeature(HUMAN, { name: "feat/old", baseBranch: "main", baseCommit: "c2" });
    expect(s.getFeature(withArea)!.area).toBe("login");
    expect(s.getFeature(without)!.area).toBeNull();

    s.updateFeature(HUMAN, without, { state: "merged" });
    s.updateFeature(HUMAN, without, { state: "open", area: "billing" }, { reopened: true, reopened_from: "merged" });
    expect(s.getFeature(without)!.area).toBe("billing");

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
    expect(s.listFeatures().map((feature) => [feature.name, feature.area])).toEqual([
      ["feat/login", "login"],
      ["feat/old", "billing"],
    ]);
  });
});
