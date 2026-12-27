// Schema version 65: a run and a session keep how they were billed and which provider served their model. A version-64 record opens upgraded equal to a fresh one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeBillingToV64, expectRebuildEqual, openTestStore, peek, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const HOST = "codex";
const actorIn = (session: string) => ({ kind: "agent", role: "reviewer", host: HOST, session }) as const;
const COST = [{ model: "m", inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }];

/** A record with an ended run and session, with usage, and an open one of each, as version 64 holds them. */
function seed(current: Store): void {
  for (const id of ["ended", "open"]) {
    const session = current.openSession({ host: HOST, hostSessionId: id, role: "reviewer" });
    const run = current.appendRun(actorIn(session), { role: "reviewer" });
    if (id === "open") continue;
    current.endRun(actorIn(session), run, { outcome: "finished", cost: COST, model: "m" });
    current.endSession(HOST, id, COST);
  }
}

test("a v64 record upgraded equals a fresh one, in its rows, its events and its schema, with billing and provider NULL on every old run and session", () => {
  const current = openTestStore();
  seed(current);
  current.close();
  const schema = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name IN ('runs', 'sessions') ORDER BY name").all();
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all(), schema: schema(db) });
  const fresh = peek(read);
  const db = new Database(dbPath);
  try {
    downgradeBillingToV64(db);
    expect(schema(db)).not.toEqual(fresh.schema);
    db.run("PRAGMA user_version = 64");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  for (const table of ["runs", "sessions"]) {
    const rows = fresh.rows[table] as { billing: unknown; provider: unknown }[];
    expect(rows.map(({ billing, provider }) => ({ billing, provider }))).toEqual([{ billing: null, provider: null }, { billing: null, provider: null }]);
  }
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
});

test("a run's and a session's billing and provider are back after a rebuild from the events", () => {
  store = openTestStore();
  const session = store.openSession({ host: HOST, hostSessionId: "s", role: "reviewer", billing: "api" });
  const run = store.appendRun(actorIn(session), { role: "reviewer", billing: "subscription" });
  expect(store.getRun(run)).toMatchObject({ billing: "subscription", provider: null });
  store.setSessionProvider(HOST, "s", "my-gateway");
  store.setRunProvider(actorIn(session), run, "openai");
  expect(store.getSession(session)).toMatchObject({ billing: "api", provider: "my-gateway" });
  expect(store.getRun(run)).toMatchObject({ billing: "subscription", provider: "openai" });
  expectRebuildEqual(store);
});

test("a provider is written once for one word, and none given keeps the one held", () => {
  store = openTestStore();
  const session = store.openSession({ host: HOST, hostSessionId: "s", role: "reviewer" });
  const run = store.appendRun(actorIn(session), { role: "reviewer" });
  for (const provider of ["openai", "openai", null, undefined]) {
    store.setSessionProvider(HOST, "s", provider);
    store.setRunProvider(actorIn(session), run, provider);
  }
  store.setSessionProvider(HOST, "no such session", "openai");
  expect([store.getSession(session)!.provider, store.getRun(run)!.provider]).toEqual(["openai", "openai"]);
  expect([session, run].map((id) => store!.history(id).filter((event) => event.type === "updated").length)).toEqual([1, 1]);
});

test("a billing that is on no list is refused, unknown included: a row with no billing is the unknown one", () => {
  store = openTestStore();
  for (const billing of ["unknown", "free"]) {
    expect(() => store!.openSession({ host: HOST, hostSessionId: billing, role: "reviewer", billing: billing as "api" })).toThrow("billing");
    expect(() => store!.appendRun({ kind: "agent", role: "reviewer", host: HOST }, { role: "reviewer", billing: billing as "api" })).toThrow("billing");
  }
});
