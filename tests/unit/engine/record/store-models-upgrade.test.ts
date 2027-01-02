// Schema version 76: a version 75 record gets a row for each model ID its runs and sessions name, with the names this tmb can tell, and no build and no local run.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { EventLog } from "../../../../src/engine/record/event-log.ts";
import { type Store, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, SCHEMA_VERSION, runStep } from "../../../../src/engine/record/schema.ts";
import { openedStore } from "../../../lib/record.ts";
import { besidesConversations, besidesUsage, dbPath, peek, PLANNER, snapshot, takeTodaysSessions, useStoreFixture, WORKER, storeUsageOfEvents, storedEvents, writeOlderEvents } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const AT = "2026-12-01T00:00:00.000Z";
const usage = (model: string) => ({ model, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 });

/** Makes a version 75 record as its own steps do, filled by `write`. */
function recordAtV75(write: (log: EventLog) => void): void {
  const db = new Database(dbPath, { create: true });
  try {
    for (const step of SCHEMA_STEPS.slice(0, 75)) runStep(db, step);
    takeTodaysSessions(db);
    db.run("PRAGMA user_version = 75");
    writeOlderEvents(db, write);
    storeUsageOfEvents(db);
  } finally {
    db.close();
  }
}

const events = () => peek((db) => storedEvents(db));
const rowsOf = (db: Database) => besidesConversations(snapshot(db));
const open = (): Store => (store = openedStore(openStore(dbPath, { create: false })));

test("each ID the runs and sessions hold gets one row, filled by the open, with every row and event as it was and a rebuild equal", () => {
  recordAtV75((log) => {
    const run = (data: Record<string, unknown>) => log.create(PLANNER, "run", { role: "worker", started_at: AT, ...data });
    run({ model: "claude-opus-5-6", cost: [usage("claude-opus-5-6"), usage("claude-haiku-4-5-20251001"), usage("<synthetic>")] });
    run({ model: null, cost: { tokens_in: 1, tokens_out: 1, model: "claude-fable-5" } });
    run({ cost: { tokens_in: 1, tokens_out: 1 } });
    run({ model: "<synthetic>", cost: [] });
    run({});
    const renamed = run({ model: "opus" });
    log.update(WORKER, "run", renamed, { model: "mystery-1" });
    log.create(PLANNER, "session", { host: "host-a", host_session_id: "S1", role: "planner", started_at: AT, tmb_version: "2.0.0", cost: [usage("gpt-6-luna"), usage("claude-opus-5-6")] });
  });
  const { local_runs: absent, ...old } = peek(rowsOf);
  const rows = { ...old, runs: old.runs!.map((row) => ({ ...besidesUsage(row), missing_requests: null })), sessions: old.sessions!.map(besidesUsage) };
  expect(absent).toBeUndefined();
  const before = events();

  const s = open();
  const models = [
    { id: "claude-fable-5", family: "Claude", model: "Fable", version: "5" },
    { id: "claude-haiku-4-5-20251001", family: "Claude", model: "Haiku", version: "4.5" },
    { id: "claude-opus-5-6", family: "Claude", model: "Opus", version: "5.6" },
    { id: "gpt-6-luna", family: "GPT", model: "Luna", version: "6" },
    { id: "mystery-1", family: null, model: null, version: null },
  ];
  expect(s.models.list()).toEqual(models);
  expect(peek(rowsOf)).toEqual({ ...rows, local_runs: [], decision_links: [] });
  expect(events()).toEqual(before);
  expect(peek((db) => db.query("SELECT (SELECT count(*) FROM model_builds) AS builds, (SELECT user_version FROM pragma_user_version) AS version").get())).toEqual({ builds: 0, version: SCHEMA_VERSION });

  s.rebuildProjections();
  expect(peek(rowsOf)).toEqual({ ...rows, local_runs: [], decision_links: [] });
  expect(s.models.list()).toEqual(models);
});

test("the step itself writes no names, so it never depends on the names a later tmb knows", () => {
  recordAtV75((log) => log.create(PLANNER, "run", { role: "worker", started_at: AT, model: "claude-opus-5-6" }));
  const db = new Database(dbPath);
  try {
    runStep(db, SCHEMA_STEPS[75]!);
    expect(db.query("SELECT * FROM models").all()).toEqual([{ id: "claude-opus-5-6", family: null, model: null, version: null }]);
  } finally {
    db.close();
  }
});

test("a record with no run and no session gets no model", () => {
  recordAtV75(() => {});
  expect(open().models.list()).toEqual([]);
});
