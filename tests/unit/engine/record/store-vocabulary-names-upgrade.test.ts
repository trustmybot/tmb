// Schema version 33: a gate decision waiting for its answer is `pending`, no longer `asked`, and a
// role change names its `permission`, no longer its `action`. A version-32 record holding both opens
// upgraded with the same rows under the new names, keeps its events as written, and a rebuild from
// them gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { currentEventData } from "../../../../src/engine/record/projections.ts";
import { PLANNER, WORKER, dbPath, downgradeVocabularyToV32, openTestStore, peek, snapshot, useStoreFixture, EVENTS_SQL } from "../../../lib/store-fixtures.ts";
import { gateDecisionsOf, writeOlderGateDecision } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

type Written = { pending: string; denied: string; allowed: string; granted: string; revoked: string };

/** Writes a record at the current version holding gate decisions pending, denied and allowed, and a grant and a revoke. */
function writeRecord(s: Store): Written {
  const pending = writeOlderGateDecision(s, WORKER, { event: '{"type":"before-agent-start"}' });
  const denied = writeOlderGateDecision(s, WORKER, { event: '{"type":"before-tool"}', decision: "deny", reason: "no task named" });
  // An older tmb wrote a decision it made at once as one event, never asked.
  const allowed = s["log"].create(PLANNER, "gate_decision", { event: "{}", decision: "allow", reason: "at once", session_id: null, run_id: null });
  const granted = s.recordRoleChange(PLANNER, { role: "worker", permission: "task.abandon", change: "grant" });
  const revoked = s.recordRoleChange(PLANNER, { role: "worker", permission: "task.abandon", change: "revoke" });
  return { pending, denied, allowed, granted, revoked };
}

/** Turns a current record back into what version 32 stored. */
function downgradeToV32(): void {
  const db = new Database(dbPath);
  try {
    downgradeVocabularyToV32(db);
    db.run("PRAGMA user_version = 32");
  } finally {
    db.close();
  }
}

describe("an upgrade from v32 to the adopted gate decision and permission names", () => {
  test("a v32 record holding an asked gate decision and role changes in action opens at v33 with it pending, the changes in permission and every other row the same; its events stay as written and a rebuild gives the same rows", () => {
    const current = openTestStore();
    const written = writeRecord(current);
    const expected = peek(snapshot);
    current.close();
    downgradeToV32();

    const v32 = peek((db) => ({
      decisions: db.query("SELECT id, decision FROM gate_decisions ORDER BY id").all(),
      events: db.query(EVENTS_SQL).all(),
      asked: db.query("SELECT COUNT(*) AS n FROM events WHERE record_kind = 'gate_decision' AND json_extract(data, '$.decision') = 'asked'").get(),
      roleChanges: db.query("SELECT id, role, action, change FROM role_changes ORDER BY id").all(),
      actionEvents: db.query("SELECT COUNT(*) AS n FROM events WHERE record_kind = 'role_change' AND json_extract(data, '$.action') = 'task.drop'").get(),
    }));
    expect(v32.decisions).toEqual([
      { id: written.pending, decision: "asked" },
      { id: written.denied, decision: "deny" },
      { id: written.allowed, decision: "allow" },
    ]);
    expect(v32.asked).toEqual({ n: 2 });
    expect(v32.roleChanges).toEqual([
      { id: written.granted, role: "worker", action: "task.drop", change: "grant" },
      { id: written.revoked, role: "worker", action: "task.drop", change: "revoke" },
    ]);
    expect(v32.actionEvents).toEqual({ n: 2 });

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(snapshot(db)).toEqual(expected);
      expect(db.query(EVENTS_SQL).all()).toEqual(v32.events);
    });

    // The readers see the waiting decision as pending, and it can still be answered once.
    expect(gateDecisionsOf(s).map((gate) => gate.decision)).toEqual(["pending", "deny", "allow"]);
    expect(s.unansweredGateDecisions("9999-01-01T00:00:00.000Z").map((gate) => gate.id)).toEqual([written.pending]);

    expect(s.listRoleChanges().map((change) => [change.permission, change.change])).toEqual([["task.abandon", "grant"], ["task.abandon", "revoke"]]);

    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(expected);

    s.answerGateDecision(WORKER, written.pending, "allow", "the rules allow it");
    expect(gateDecisionsOf(s).map((gate) => gate.decision)).toEqual(["allow", "deny", "allow"]);
  });
});

describe("an event an older tmb wrote is read by the new names", () => {
  test("a gate decision's asked reads as pending and a role change's action as permission; answers, and other kinds' fields, stay", () => {
    expect(currentEventData("gate_decision", { event: "{}", decision: "asked", reason: null })).toEqual({ event: "{}", decision: "pending", reason: null });
    expect(currentEventData("gate_decision", { decision: "allow" })).toEqual({ decision: "allow" });
    expect(currentEventData("gate_decision", { decision: "deny", reason: "r" })).toEqual({ decision: "deny", reason: "r" });
    expect(currentEventData("comment", { kind: "decision", decision: "asked" })).toEqual({ kind: "decision", decision: "asked" });
    expect(currentEventData("role_change", { role: "worker", action: "task.start", change: "grant" })).toEqual({ role: "worker", permission: "task.start", change: "grant" });
    expect(currentEventData("gate_decision", { action: "x" })).toEqual({ action: "x" });
    const data = { decision: "pending" };
    expect(currentEventData("gate_decision", data)).toBe(data);
  });
});
