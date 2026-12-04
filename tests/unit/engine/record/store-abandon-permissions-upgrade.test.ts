// Schema version 35: the permissions `task.drop` and `feature.drop` are `task.abandon` and `feature.abandon`.
// A version-34 record holding role changes under the old names opens upgraded with the same rows under
// the new names, keeps its events as written, and a rebuild from them gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { currentEventData } from "../../../../src/engine/record/projections.ts";
import { HUMAN, dbPath, downgradeAbandonPermissionsToV34, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

type Written = { taskGrant: string; featureGrant: string; taskRevoke: string; other: string };

/** Writes a record at the current version holding grants and a revoke of the abandon permissions, and one other grant. */
function writeRecord(s: Store): Written {
  return {
    taskGrant: s.recordRoleChange(HUMAN, { role: "worker", permission: "task.abandon", change: "grant" }),
    featureGrant: s.recordRoleChange(HUMAN, { role: "worker", permission: "feature.abandon", change: "grant" }),
    taskRevoke: s.recordRoleChange(HUMAN, { role: "planner", permission: "task.abandon", change: "revoke" }),
    other: s.recordRoleChange(HUMAN, { role: "worker", permission: "task.pr", change: "grant" }),
  };
}

/** Turns a current record back into what version 34 stored. */
function downgradeToV34(): void {
  const db = new Database(dbPath);
  try {
    downgradeAbandonPermissionsToV34(db);
    db.run("PRAGMA user_version = 34");
  } finally {
    db.close();
  }
}

describe("an upgrade from v34 to the abandon permission names", () => {
  test("a v34 record holding task.drop and feature.drop role changes opens upgraded with them task.abandon and feature.abandon and every other row the same; its events stay as written and a rebuild gives the same rows", () => {
    expect(SCHEMA_VERSION).toBe(36);
    const current = openTestStore();
    const written = writeRecord(current);
    const expected = peek(snapshot);
    current.close();
    downgradeToV34();

    const v34 = peek((db) => ({
      changes: db.query("SELECT id, permission FROM role_changes ORDER BY id").all(),
      events: db.query("SELECT * FROM events ORDER BY id").all(),
      old: db.query("SELECT COUNT(*) AS n FROM events WHERE record_kind = 'role_change' AND json_extract(data, '$.permission') IN ('task.drop', 'feature.drop')").get(),
    }));
    expect(v34.changes).toEqual([
      { id: written.taskGrant, permission: "task.drop" },
      { id: written.featureGrant, permission: "feature.drop" },
      { id: written.taskRevoke, permission: "task.drop" },
      { id: written.other, permission: "task.pr" },
    ]);
    expect(v34.old).toEqual({ n: 3 });

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 36 });
      expect(snapshot(db)).toEqual(expected);
      expect(db.query("SELECT * FROM events ORDER BY id").all()).toEqual(v34.events);
    });

    expect(s.listRoleChanges().map((change) => [change.role, change.permission, change.change])).toEqual([
      ["worker", "task.abandon", "grant"],
      ["worker", "feature.abandon", "grant"],
      ["planner", "task.abandon", "revoke"],
      ["worker", "task.pr", "grant"],
    ]);

    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(expected);
  });
});

describe("a role change event an older tmb wrote is read by the abandon permission names", () => {
  test("task.drop reads as task.abandon and feature.drop as feature.abandon, under permission or the pre-v33 action; other permissions, and other kinds' fields, stay", () => {
    expect(currentEventData("role_change", { role: "worker", permission: "task.drop", change: "grant" })).toEqual({ role: "worker", permission: "task.abandon", change: "grant" });
    expect(currentEventData("role_change", { role: "worker", permission: "feature.drop", change: "revoke" })).toEqual({ role: "worker", permission: "feature.abandon", change: "revoke" });
    expect(currentEventData("role_change", { role: "worker", action: "feature.drop", change: "grant" })).toEqual({ role: "worker", permission: "feature.abandon", change: "grant" });
    expect(currentEventData("role_change", { role: "worker", action: "task.drop", change: "grant" })).toEqual({ role: "worker", permission: "task.abandon", change: "grant" });
    expect(currentEventData("role_change", { role: "worker", action: "task.pr", change: "grant" })).toEqual({ role: "worker", permission: "task.pr", change: "grant" });
    expect(currentEventData("gate_decision", { permission: "task.drop" })).toEqual({ permission: "task.drop" });
    const data = { role: "worker", permission: "task.abandon", change: "grant" };
    expect(currentEventData("role_change", data)).toBe(data);
  });
});
