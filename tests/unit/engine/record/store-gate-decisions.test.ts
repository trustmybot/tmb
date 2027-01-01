// A call of the gate is kept as not answered before the gate's work and committed, then answered once, so a hook that hangs or crashes
// leaves a trace (trustmybot/tmb#445). Only a refusal, an allow given without judging the call, or one that
// turned down the claim of a start line, becomes a gate decision in the log.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decide, openProjectStore, type TmbEvent, UNNAMED_AGENT } from "../../../../src/engine/index.ts";
import type { OpenRecord } from "../../../../src/engine/hooks/decide.ts";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Actor, SCHEMA_VERSION, type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { HUMAN, PLANNER, WORKER, dbPath, downgradeGateCallsToV81, openTestStore, peek, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { allowedGateCallsOf, gateDecisionsOf, writeGateDecision, writeOlderGateDecision } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;
const guardEvents = (db: Database) => db.query("SELECT type, data FROM events WHERE record_kind = 'gate_decision' ORDER BY id").all() as { type: string; data: string }[];
const columnsOf = (db: Database, table: string) => db.query(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number }[];

const gateCalls = (db: Database) => ({ pending: db.query("SELECT * FROM pending_gate_calls ORDER BY id").all(), allowed: db.query("SELECT * FROM allowed_gate_calls ORDER BY rowid").all() });
const ALL_PENDING = "9999-01-01T00:00:00.000Z";

describe("a call of the gate is kept until its one answer (trustmybot/tmb#445)", () => {
  const START = '{"type":"before-agent-start"}';

  test("a refusal becomes one complete gate decision under the id it was asked with", () => {
    const s = (store = openTestStore());
    const id = s.askGateDecision(WORKER, START);
    expect(gateDecisionsOf(s)).toEqual([]);
    expect(peek(guardEvents)).toEqual([]);
    s.answerGateDecision(WORKER, id, "deny", "no task named");
    expect(gateDecisionsOf(s)).toMatchObject([{ id, event: START, decision: "deny", reason: "no task named", createdBy: WORKER }]);
    expect(peek(guardEvents).map((event) => [event.type, JSON.parse(event.data)])).toEqual([["created", { event: START, decision: "deny", reason: "no task named", session_id: null, run_id: null }]]);
    expect(peek(gateCalls)).toEqual({ pending: [], allowed: [] });
  });

  test("an allowed call writes nothing to the log and no gate decision, only the newest of its kind", () => {
    const s = (store = openTestStore());
    const session = s.openSession({ host: "host-a", hostSessionId: "s1", role: "planner" });
    const actor = { kind: "agent", role: "worker", host: "host-a", session } as const;
    const runId = s.appendRun(actor, { role: "worker" });
    const task = newId();
    const newest = s.newestEventId();
    s.backdated(at(1), () => writeGateDecision(s, actor, { event: JSON.stringify({ type: "worker-in-folder", role: "worker", task, action: "src", hostAgentId: "a1" }), decision: "allow", reason: "ok", runId }));
    expect(s.newestEventId()).toBe(newest);
    expect(gateDecisionsOf(s)).toEqual([]);
    expect(peek(gateCalls)).toEqual({ pending: [], allowed: [{ session_id: session, type: "worker-in-folder", run_id: runId, role: "worker", task_id: task, host_agent_id: "a1", last_at: at(1) }] });
  });

  test("a call allowed without judging it becomes one complete gate decision, and moves the newest of its kind", () => {
    const s = (store = openTestStore());
    const ask = (n: number) => s.backdated(at(n), () => s.askGateDecision(WORKER, START));
    const [first, second] = [ask(1), ask(2)];
    s.answerGateDecision(WORKER, first, "allow", "no policy", null, undefined, true);
    s.answerGateDecision(WORKER, second, "allow", "ok");
    expect(gateDecisionsOf(s)).toMatchObject([{ id: first, event: START, decision: "allow", reason: "no policy", createdBy: WORKER }]);
    expect(peek(guardEvents).map((event) => [event.type, JSON.parse(event.data)])).toEqual([["created", { event: START, decision: "allow", reason: "no policy", session_id: null, run_id: null }]]);
    expect(peek(gateCalls)).toMatchObject({ pending: [], allowed: [{ type: "before-agent-start", role: "worker", last_at: at(2) }] });
    expect(() => s.answerGateDecision(WORKER, first, "deny", "late")).toThrow(/already answered allow/);
    const before = peek((db) => [gateCalls(db), snapshot(db)]);
    s.rebuildProjections();
    expect(peek((db) => [gateCalls(db), snapshot(db)])).toEqual(before);
  });

  test("two allowed calls of one kind are one row, NULLs in it too, whose time never goes back; another kind has its own", () => {
    const s = (store = openTestStore());
    const allow = (event: string, n: number, actor: Actor = HUMAN) => s.backdated(at(n), () => writeGateDecision(s, actor, { event, decision: "allow", reason: "ok" }));
    const rows = () => allowedGateCallsOf(s).map(({ type, role, sessionId, lastAt }) => [type, role, sessionId, lastAt]);
    allow('{"type":"before-push"}', 2);
    allow('{"type":"before-push"}', 5);
    expect(rows()).toEqual([["before-push", null, null, at(5)]]);
    allow('{"type":"before-push"}', 3);
    expect(rows()).toEqual([["before-push", null, null, at(5)]]);
    allow('{"type":"before-push"}', 1, WORKER);
    allow("no JSON", 4);
    expect(rows()).toEqual([["before-push", null, null, at(5)], ["before-push", "worker", null, at(1)], ["unknown", null, null, at(4)]]);
  });

  test("a call never answered stays as a row that counts as unanswered, and is neither in the log nor a denial", () => {
    const s = (store = openTestStore());
    const task = newId();
    const id = s.backdated(at(1), () => s.askGateDecision(WORKER, JSON.stringify({ type: "before-agent-start", action: `task_id=${task}` })));
    expect(s.unansweredGateDecisions(at(1))).toEqual([]);
    expect(s.unansweredGateDecisions(at(2))).toMatchObject([{ id, decision: "pending", reason: null, createdBy: WORKER, createdAt: at(1) }]);
    expect(s.gateDenialsNaming(task)).toEqual([]);
    expect(peek(guardEvents)).toEqual([]);
  });

  test("a second answer is refused and changes nothing", () => {
    const s = (store = openTestStore());
    const [allowed, denied] = [s.askGateDecision(PLANNER, "{}"), s.askGateDecision(PLANNER, "{}")];
    s.answerGateDecision(PLANNER, allowed, "allow", "ok");
    s.answerGateDecision(PLANNER, denied, "deny", "no");
    const before = peek((db) => [gateCalls(db), snapshot(db)]);
    expect(() => s.answerGateDecision(PLANNER, allowed, "deny", "late")).toThrow(/already answered allow/);
    expect(() => s.answerGateDecision(PLANNER, denied, "allow", "late")).toThrow(/already answered deny/);
    expect(() => s.answerGateDecision(PLANNER, newId(), "allow", "ok")).toThrow(/no gate decision/);
    expect(() => s.answerGateDecision(PLANNER, denied, "pending" as never, "r")).toThrow(ValueError);
    expect(peek((db) => [gateCalls(db), snapshot(db)])).toEqual(before);
  });

  test("a session last wrote at its newest call of the gate, answered or not", () => {
    const s = (store = openTestStore());
    const session = s.backdated(at(1), () => s.openSession({ host: "host-a", hostSessionId: "s1", role: "planner" }));
    const actor = { ...PLANNER, session } as Actor;
    const last = () => s.sessions.lastEventsAt([session]).get(session);
    s.backdated(at(3), () => writeGateDecision(s, actor, { event: START, decision: "allow", reason: "ok" }));
    expect(last()).toBe(at(3));
    s.backdated(at(4), () => s.askGateDecision(actor, START));
    expect(last()).toBe(at(4));
  });

  test("a rebuild from events gives the same rows, and leaves the calls outside the log alone", () => {
    const s = (store = openTestStore());
    const session = s.openSession({ host: "host-a", hostSessionId: "s1", role: "planner" });
    const actor = { ...PLANNER, session } as Actor;
    const runId = s.appendRun(actor, { role: "worker" });
    writeGateDecision(s, actor, { event: START, decision: "deny", reason: "no" });
    writeGateDecision(s, actor, { event: START, decision: "allow", reason: "at once", runId });
    s.askGateDecision(actor, START);
    const before = peek((db) => [gateCalls(db), snapshot(db)]);
    s.rebuildProjections();
    expect(peek((db) => [gateCalls(db), snapshot(db)])).toEqual(before);
  });
});

describe("a record that holds the decisions of an older tmb", () => {
  test("opens from v81 with every row and event as it was and both new tables empty, and a rebuild gives the same", () => {
    const old = openTestStore();
    for (const decision of ["allow", "deny", undefined] as const) writeOlderGateDecision(old, WORKER, { event: '{"type":"before-agent-start"}', decision });
    old.close();
    const held = (db: Database) => ({ rows: snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all() });
    const before = peek(held);
    const db = new Database(dbPath);
    downgradeGateCallsToV81(db);
    db.run("PRAGMA user_version = 81");
    db.close();

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    expect(peek((each) => each.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
    expect(peek(held)).toEqual(before);
    expect(gateDecisionsOf(s).map(({ decision }) => decision)).toEqual(["allow", "deny", "pending"]);
    expect(peek(gateCalls)).toEqual({ pending: [], allowed: [] });
    s.rebuildProjections();
    expect(peek(held)).toEqual(before);
  });

  test("still names one left pending, which can be answered once", () => {
    const s = (store = openTestStore());
    const older = writeOlderGateDecision(s, WORKER, { event: "{}" });
    const asked = s.askGateDecision(WORKER, "{}");
    expect(s.unansweredGateDecisions(ALL_PENDING).map(({ id }) => id)).toEqual([older, asked]);
    s.answerGateDecision(WORKER, older, "allow", "ok");
    expect(gateDecisionsOf(s)).toMatchObject([{ id: older, decision: "allow", reason: "ok" }]);
    expect(() => s.answerGateDecision(WORKER, older, "deny", "late")).toThrow(/already answered allow/);
    expect(s.unansweredGateDecisions(ALL_PENDING).map(({ id }) => id)).toEqual([asked]);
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
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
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
      const opened = openCopiedProjectStore(project);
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
      return gateDecisionsOf(opened.store);
    } finally {
      opened.store.close();
    }
  };
  /** The ids of the calls no answer came for, `minutes` after now. */
  const unanswered = (minutes: number): string[] => {
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      return opened.store.unansweredGateDecisions(new Date(Date.now() + minutes * 60_000).toISOString()).map(({ id }) => id);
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

  test("the call is committed before the rules run, then answered once", () =>
    withProject(() => {
      let seen: string[] = [];
      const answer = decide(
        workerStart(),
        openWith({
          getTask: () => {
            // Read from another connection: only a committed row is seen.
            seen = unanswered(1);
            return null;
          },
        }),
      );
      expect(seen).toHaveLength(1);
      expect(answer.decision).toBe("deny");
      expect(readGuards()).toMatchObject([{ id: seen[0], decision: "deny", reason: answer.reason }]);
      expect(unanswered(1)).toEqual([]);
    }));

  const allowedTypes = () => {
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      return allowedGateCallsOf(opened.store).map(({ type }) => type);
    } finally {
      opened.store.close();
    }
  };

  test("the start of an agent whose role the host does not name is allowed, and a gate decision says it was not judged", () =>
    withProject(() => {
      const answer = decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: UNNAMED_AGENT, action: "go" });
      expect(answer).toMatchObject({ decision: "allow", reason: expect.stringContaining("the host did not say which agent is starting") });
      expect(readGuards()).toMatchObject([{ decision: "allow", reason: answer.reason }]);
      expect(allowedTypes()).toEqual(["before-agent-start"]);
    }));

  test("a start the rules allow, or that no rule is on, leaves no gate decision", () =>
    withProject(() => {
      for (const role of ["reviewer", "some-helper"]) expect(decide({ type: "before-agent-start", projectDir: project, host: "host-a", role, action: "go" }).decision).toBe("allow");
      expect(readGuards()).toEqual([]);
      expect(allowedTypes()).toEqual(["before-agent-start", "before-agent-start"]);
    }));

  test("a start line in a session the record could not open a row for opens no run, and a gate decision says so", () =>
    withProject(() => {
      const fails = () => {
        throw new Error("no row");
      };
      const prompt: TmbEvent = { type: "main-agent-prompt", projectDir: project, host: "host-a", hostSessionId: "s1", role: "main-agent", action: `task_id=${newId()}`, folder: project };
      const answer = decide(prompt, openWith({ openSession: fails }));
      expect(answer).toMatchObject({ decision: "allow", reason: "no run opened: tmb has no row for the session" });
      expect(readGuards()).toMatchObject([{ decision: "allow", reason: answer.reason }]);
    }));

  const firstPrompt = (action: string): TmbEvent => ({ type: "main-agent-prompt", projectDir: project, host: "host-a", hostSessionId: "s1", role: "main-agent", action, folder: project });

  test("a start line whose claim the rules turn down leaves one allowed gate decision with its reason", () =>
    withProject(() => {
      const answer = decide(firstPrompt(`task_id=${newId()}`));
      expect(answer).toMatchObject({ decision: "allow", reason: expect.stringContaining("is not the worktree of a task") });
      expect(readGuards()).toMatchObject([{ decision: "allow", reason: answer.reason }]);
      expect(allowedTypes()).toEqual(["main-agent-prompt"]);
    }));

  test("a first prompt with no start line leaves no gate decision", () =>
    withProject(() => {
      expect(decide(firstPrompt("fix the login page"))).toMatchObject({ decision: "allow", reason: expect.stringContaining("no start line") });
      expect(readGuards()).toEqual([]);
      expect(allowedTypes()).toEqual(["main-agent-prompt"]);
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

  test("a call whose answer never comes counts as unanswered from the time it was asked", () =>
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
      expect(readGuards()).toEqual([]);
      expect(unanswered(-1)).toEqual([]);
      expect(unanswered(1)).toHaveLength(1);
    }));
});
