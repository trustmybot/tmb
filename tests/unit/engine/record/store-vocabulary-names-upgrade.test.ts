// Schema version 33: a gate decision waiting for its answer is `pending`, no longer `asked`. A
// version-32 record holding an `asked` decision opens upgraded with the same rows under the new
// names, keeps its events as written, and a rebuild from them gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Store, openStore } from "../../../../src/engine/record/index.ts";
import { currentEventData } from "../../../../src/engine/record/projections.ts";
import { PLANNER, WORKER, dbPath, downgradeVocabularyToV32, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

type Written = { pending: string; denied: string; allowed: string };

/** Writes a record at the current version holding gate decisions pending, denied and allowed. */
function writeRecord(s: Store): Written {
  const pending = s.askGateDecision(WORKER, '{"type":"before-agent-start"}');
  const denied = s.askGateDecision(WORKER, '{"type":"before-tool"}');
  s.answerGateDecision(WORKER, denied, "deny", "no task named");
  const allowed = s.appendGateDecision(PLANNER, { event: "{}", decision: "allow", reason: "at once" });
  return { pending, denied, allowed };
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

describe("an upgrade from v32 to the adopted gate decision name", () => {
  test("a v32 record holding an asked gate decision opens at v33 with it pending and every other row the same; its events stay as written and a rebuild gives the same rows", () => {
    const current = openTestStore();
    const written = writeRecord(current);
    const expected = peek(snapshot);
    current.close();
    downgradeToV32();

    const v32 = peek((db) => ({
      decisions: db.query("SELECT id, decision FROM gate_decisions ORDER BY id").all(),
      events: db.query("SELECT * FROM events ORDER BY id").all(),
      asked: db.query("SELECT COUNT(*) AS n FROM events WHERE record_kind = 'gate_decision' AND json_extract(data, '$.decision') = 'asked'").get(),
    }));
    expect(v32.decisions).toEqual([
      { id: written.pending, decision: "asked" },
      { id: written.denied, decision: "deny" },
      { id: written.allowed, decision: "allow" },
    ]);
    expect(v32.asked).toEqual({ n: 2 });

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 33 });
      expect(snapshot(db)).toEqual(expected);
      expect(db.query("SELECT * FROM events ORDER BY id").all()).toEqual(v32.events);
    });

    // The readers see the waiting decision as pending, and it can still be answered once.
    expect(s.listGateDecisions().map((gate) => gate.decision)).toEqual(["pending", "deny", "allow"]);
    expect(s.unansweredGateDecisions("9999-01-01T00:00:00.000Z").map((gate) => gate.id)).toEqual([written.pending]);

    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(expected);

    s.answerGateDecision(WORKER, written.pending, "allow", "the rules allow it");
    expect(s.listGateDecisions().map((gate) => gate.decision)).toEqual(["allow", "deny", "allow"]);
  });
});

describe("an event an older tmb wrote is read by the new gate decision name", () => {
  test("a gate decision's asked reads as pending; its answers, and other kinds' values, stay", () => {
    expect(currentEventData("gate_decision", { event: "{}", decision: "asked", reason: null })).toEqual({ event: "{}", decision: "pending", reason: null });
    expect(currentEventData("gate_decision", { decision: "allow" })).toEqual({ decision: "allow" });
    expect(currentEventData("gate_decision", { decision: "deny", reason: "r" })).toEqual({ decision: "deny", reason: "r" });
    expect(currentEventData("comment", { kind: "decision", decision: "asked" })).toEqual({ kind: "decision", decision: "asked" });
    const data = { decision: "pending" };
    expect(currentEventData("gate_decision", data)).toBe(data);
  });
});
