// A gate decision is written `pending` before the gate's work and committed, then answered once, so a
// hook that hangs or crashes leaves a record (trustmybot/tmb#445).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { unfinishedWork } from "../../../../src/cli/commands/doctor/state-checks.ts";
import { decide, openProjectStore, type TmbEvent } from "../../../../src/engine/index.ts";
import type { OpenRecord } from "../../../../src/engine/hooks/decide.ts";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { PLANNER, WORKER, dbPath, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;
const guardEvents = (db: Database) => db.query("SELECT type, data FROM events WHERE record_kind = 'gate_decision' ORDER BY id").all() as { type: string; data: string }[];
const columnsOf = (db: Database, table: string) => db.query(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number }[];

describe("a gate decision is pending, then answered once (trustmybot/tmb#445)", () => {
  test("ask then answer gives one row with the answer and two events", () => {
    const s = (store = openTestStore());
    const id = s.askGateDecision(WORKER, '{"type":"before-agent-start"}');
    expect(s.listGateDecisions()).toMatchObject([{ id, decision: "pending", reason: null }]);
    s.answerGateDecision(WORKER, id, "deny", "no task named");
    const rows = s.listGateDecisions();
    expect(rows).toMatchObject([{ id, event: '{"type":"before-agent-start"}', decision: "deny", reason: "no task named", createdBy: WORKER }]);
    expect(rows[0]!.updatedAt >= rows[0]!.createdAt).toBe(true);
    expect(peek(guardEvents).map((event) => [event.type, JSON.parse(event.data)])).toEqual([
      ["created", { event: '{"type":"before-agent-start"}', decision: "pending", reason: null, session_id: null, run_id: null }],
      ["updated", { decision: "deny", reason: "no task named" }],
    ]);
  });

  test("a second answer is refused and changes nothing", () => {
    const s = (store = openTestStore());
    const id = s.askGateDecision(PLANNER, "{}");
    s.answerGateDecision(PLANNER, id, "allow", "ok");
    expect(() => s.answerGateDecision(PLANNER, id, "deny", "late")).toThrow(/already answered allow/);
    expect(() => s.answerGateDecision(PLANNER, newId(), "allow", "ok")).toThrow(/no gate decision/);
    expect(() => s.answerGateDecision(PLANNER, id, "pending" as never, "r")).toThrow(ValueError);
    expect(s.listGateDecisions()).toMatchObject([{ id, decision: "allow", reason: "ok" }]);
    expect(peek(guardEvents)).toHaveLength(2);
  });

  test("a pending row is not a denial", () => {
    const s = (store = openTestStore());
    const task = newId();
    s.askGateDecision(WORKER, JSON.stringify({ type: "before-agent-start", action: `task_id=${task}` }));
    expect(s.gateDenialsNaming(task)).toEqual([]);
  });

  test("a rebuild from events gives the same rows", () => {
    const s = (store = openTestStore());
    const answered = s.askGateDecision(WORKER, "{}");
    s.answerGateDecision(WORKER, answered, "deny", "no");
    s.askGateDecision(WORKER, "{}");
    s.appendGateDecision(PLANNER, { event: "{}", decision: "allow", reason: "at once" });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("an upgrade from v21 keeps every row, with updated_at its created_at, and a rebuild gives the same rows", () => {
    const old = new Database(dbPath, { create: true });
    for (const step of SCHEMA_STEPS.slice(0, 21)) runStep(old, step);
    old.run("PRAGMA user_version = 21");
    const kept = [
      { id: newId(), event: '{"type":"before-push"}', decision: "deny", reason: "unreviewed", created_by: JSON.stringify(PLANNER), created_at: at(1) },
      { id: newId(), event: "PreToolUse", decision: "allow", reason: "no rule denies it", created_by: JSON.stringify(WORKER), created_at: at(2) },
    ];
    for (const row of kept) {
      const actor = JSON.parse(row.created_by) as { role: string; host: string };
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, 'guard_decision', ?, 'created', ?, 'agent', ?, ?, ?)")
        .run(newId(), row.id, JSON.stringify({ event: row.event, decision: row.decision, reason: row.reason }), actor.role, actor.host, row.created_at);
      old.query("INSERT INTO guard_decisions (id, event, decision, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(row.id, row.event, row.decision, row.reason, row.created_by, row.created_at);
    }
    const events = (old.query("SELECT count(*) AS n FROM events").get() as { n: number }).n;
    old.close();

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 47 });
      expect(db.query("SELECT * FROM gate_decisions ORDER BY id").all()).toEqual(kept.map((row) => ({ ...row, updated_at: row.created_at, session_id: null, run_id: null })));
      expect(columnsOf(db, "gate_decisions").find((column) => column.name === "reason")?.notnull).toBe(0);
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      expect((db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n).toBe(events);
    });
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });
});

describe("the gate asks before its rules run (trustmybot/tmb#445)", () => {
  let project: string;
  const withProject = (work: () => void) => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-guard-"));
    try {
      const opened = openProjectStore(project, { create: true });
      if (!opened.ok) throw opened.error;
      opened.store.close();
      work();
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  };
  const workerStart = (): TmbEvent => ({ type: "before-agent-start", projectDir: project, host: "host-a", role: "worker", action: `task_id=${newId()}` });
  const readGuards = () => {
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      return opened.store.listGateDecisions();
    } finally {
      opened.store.close();
    }
  };
  /** Opens the project's record with `override` in place of the store's own methods it names. */
  const openWith =
    (override: Partial<Record<keyof Store, unknown>>): OpenRecord =>
    (dir, options) => {
      const opened = openProjectStore(dir, options);
      if (!opened.ok) return opened;
      const real = opened.store;
      const wrapped = new Proxy(real, {
        get(target, name) {
          if (name in override) return override[name as keyof Store];
          const value = Reflect.get(target, name, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return { ...opened, store: wrapped };
    };

  test("the pending row is committed before the rules run, then answered once", () =>
    withProject(() => {
      let seen: unknown[] = [];
      const answer = decide(
        workerStart(),
        openWith({
          getTask: () => {
            // Read from another connection: only a committed row is seen.
            seen = readGuards().map((guard) => guard.decision);
            return null;
          },
        }),
      );
      expect(seen).toEqual(["pending"]);
      expect(answer.decision).toBe("deny");
      expect(readGuards()).toMatchObject([{ decision: "deny", reason: answer.reason }]);
    }));

  test("rules that throw leave a deny whose reason names the error", () =>
    withProject(() => {
      const answer = decide(
        workerStart(),
        openWith({
          getTask: () => {
            throw new Error("the disk is on fire");
          },
        }),
      );
      expect(answer.decision).toBe("deny");
      expect(answer.reason).toContain("the disk is on fire");
      const guards = readGuards();
      expect(guards).toHaveLength(1);
      expect(guards[0]).toMatchObject({ decision: "deny" });
      expect(guards[0]!.reason).toContain("the disk is on fire");
    }));

  test("a row whose answer never comes stays pending, and doctor names it after 10 minutes, not before", () =>
    withProject(() => {
      const answer = decide(
        workerStart(),
        openWith({
          getTask: () => {
            throw new Error("hung");
          },
          answerGateDecision: () => {
            throw new Error("the record is locked");
          },
        }),
      );
      expect(answer.decision).toBe("deny");
      const [guard] = readGuards();
      expect(guard).toMatchObject({ decision: "pending", reason: null });
      const opened = openProjectStore(project, { create: false });
      if (!opened.ok) throw opened.error;
      try {
        const asked = Date.parse(guard!.createdAt);
        const named = (minutes: number) => unfinishedWork(opened.store, { now: new Date(asked + minutes * 60_000) }).filter((line) => line.startsWith("gate decision"));
        expect(named(9)).toEqual([]);
        expect(named(10)).toEqual([]);
        expect(named(11)).toEqual([`gate decision ${guard!.id} for before-agent-start has been pending since ${guard!.createdAt} and was never answered`]);
      } finally {
        opened.store.close();
      }
    }));
});
