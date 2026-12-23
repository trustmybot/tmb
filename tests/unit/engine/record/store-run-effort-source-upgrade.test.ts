// Schema version 46: a run says where its effort came from in the nullable `runs.effort_source`. A version-45
// record opens upgraded: a known effort reads `transcript`, an ended run with none gets its role's at its start,
// else medium, marked `backfilled`, an open one stays empty, and a rebuild from the events gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Actor, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { HUMAN, dbPath, downgradeRunEffortSourceToV45, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const PLANNER = (host: string): Actor => ({ kind: "agent", role: "planner", host });
const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}T00:00:00.000Z`;
const pair = (effort?: string) => ({ model: "m", ...(effort === undefined ? {} : { effort }) });

type OldRun = { host: string; role?: "worker" | "reviewer"; started: number; open?: true; effort?: string };

/** Opens at the current version a v45 record holding the role_models changes, by the day each was made, and one run for each of `runs`; returns the runs' ids. */
function upgraded(changes: [number, unknown][], runs: OldRun[]): string[] {
  const current = openTestStore();
  for (const [, value] of changes) current.recordSettingChange(HUMAN, { key: "role_models", oldValue: null, newValue: value === null ? null : JSON.stringify(value), how: null });
  const ids = runs.map((run) =>
    current.appendRun(PLANNER(run.host), { role: run.role ?? "worker", startedAt: day(run.started), ...(run.effort === undefined ? {} : { effort: run.effort }) }),
  );
  runs.forEach((run, index) => {
    if (run.open !== true) current.endRun(PLANNER(run.host), ids[index]!, { outcome: "stopped", endedAt: day(run.started + 1) });
  });
  current.close();
  const db = new Database(dbPath);
  try {
    downgradeRunEffortSourceToV45(db);
    // A change's time is when it was written, so each is moved to its day.
    const rows = db.query("SELECT id FROM setting_changes ORDER BY id").all() as { id: string }[];
    rows.forEach((row, index) => db.query("UPDATE setting_changes SET created_at = ? WHERE id = ?").run(day(changes[index]![0]), row.id));
    db.run("PRAGMA user_version = 45");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  return ids;
}

const efforts = (ids: string[]) => ids.map((id) => store!.getRun(id)!).map((run) => [run.effort, run.effortSource]);

describe("an upgrade from v45 to runs.effort_source", () => {
  test("marks a known effort transcript, fills an ended run's as backfilled, leaves an open run empty, and a rebuild gives the same rows", () => {
    expect(SCHEMA_VERSION).toBe(46);
    const ids = upgraded([], [{ host: "codex", started: 5, effort: "high" }, { host: "codex", started: 5, effort: "low", open: true }, { host: "codex", started: 5 }, { host: "codex", started: 5, open: true }]);
    expect(efforts(ids)).toEqual([["high", "transcript"], ["low", "transcript"], ["medium", "backfilled"], [null, null]]);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 46 });
      const written = db.query("SELECT record_id, type, data, actor_kind, at FROM events WHERE actor_source = 'upgrade' ORDER BY id").all() as { record_id: string; type: string; data: string; actor_kind: string; at: string }[];
      expect(written.map((event) => ({ ...event, data: JSON.parse(event.data) }))).toEqual([
        { record_id: ids[0]!, type: "updated", data: { effort_source: "transcript" }, actor_kind: "tmb", at: day(6) },
        { record_id: ids[1]!, type: "updated", data: { effort_source: "transcript" }, actor_kind: "tmb", at: day(5) },
        { record_id: ids[2]!, type: "updated", data: { effort: "medium", effort_source: "backfilled" }, actor_kind: "tmb", at: day(6) },
      ]);
    });
    const runs = peek((db) => db.query("SELECT * FROM runs ORDER BY id").all());
    store!.rebuildProjections();
    expect(peek((db) => db.query("SELECT * FROM runs ORDER BY id").all())).toEqual(runs);
  });

  test("takes the effort from the newest role_models made at or before the run's start, in the old shape and the new", () => {
    const ids = upgraded(
      [
        [2, { worker: pair("low"), reviewer: pair() }],
        [4, { "claude-code": { worker: pair("high") }, codex: { worker: pair("xhigh"), reviewer: pair() } }],
        [6, null],
      ],
      [
        { host: "claude-code", started: 1 },
        { host: "claude-code", started: 2 },
        { host: "claude-code", role: "reviewer", started: 3 },
        { host: "codex", started: 3 },
        { host: "claude-code", started: 4 },
        { host: "codex", started: 5 },
        { host: "codex", role: "reviewer", started: 5 },
        { host: "claude-code", role: "reviewer", started: 5 },
        { host: "antigravity", started: 5 },
        { host: "codex", started: 7 },
      ],
    );
    expect(efforts(ids).map(([effort]) => effort)).toEqual(["medium", "low", "medium", "medium", "high", "xhigh", "medium", "medium", "medium", "medium"]);
    expect(efforts(ids).every(([, source]) => source === "backfilled")).toBe(true);
  });

  test("reads a value holding both shapes by the host's own table first, then, for Claude Code alone, the role's own pair", () => {
    const ids = upgraded(
      [[1, { worker: pair("low"), reviewer: pair("max"), "claude-code": { worker: pair("high") }, codex: { worker: pair("xhigh") } }]],
      [{ host: "claude-code", started: 2 }, { host: "claude-code", role: "reviewer", started: 2 }, { host: "codex", started: 2 }, { host: "codex", role: "reviewer", started: 2 }],
    );
    expect(efforts(ids).map(([effort]) => effort)).toEqual(["high", "max", "xhigh", "medium"]);
  });

  test("a run from before version 25 takes its host from who made it", () => {
    const [id] = upgraded([], [{ host: "codex", started: 5 }]) as [string];
    store!.close();
    const db = new Database(dbPath);
    try {
      db.run("UPDATE runs SET host = NULL, effort = NULL");
      db.query("INSERT INTO setting_changes (id, key, new_value, created_by, created_at) VALUES ('0', 'role_models', ?, '{}', ?)").run(JSON.stringify({ codex: { worker: pair("high") } }), day(1));
      db.run("ALTER TABLE runs DROP COLUMN effort_source");
      db.run("PRAGMA user_version = 45");
    } finally {
      db.close();
    }
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;
    expect(efforts([id])).toEqual([["high", "backfilled"]]);
  });
});

describe("a run's effort and its source", () => {
  test("are set together: asked at the start, transcript at the end or by a late cost, and neither when none is given", () => {
    const s = (store = openTestStore());
    const actor = PLANNER("host-a");
    const none = s.appendRun(actor, { role: "worker" });
    s.endRun(actor, none, { outcome: "finished" });
    const ended = s.appendRun(actor, { role: "worker", effort: "low" });
    const late = s.appendRun(actor, { role: "worker", effort: "low" });
    expect(efforts([none, ended, late])).toEqual([[null, null], ["low", "asked"], ["low", "asked"]]);
    s.endRun(actor, ended, { outcome: "finished", effort: "high" });
    s.endRun(actor, late, { outcome: "finished" });
    expect(efforts([late])).toEqual([["low", "asked"]]);
    s.setRunCost(actor, late, [], undefined, null, undefined, "max");
    expect(efforts([none, ended, late])).toEqual([[null, null], ["high", "transcript"], ["max", "transcript"]]);
    const rows = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(rows);
  });
});
