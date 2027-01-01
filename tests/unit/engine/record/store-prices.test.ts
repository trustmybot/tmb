// Schema version 44 and the record's copy of the published prices: rows only added, for the models used
// with split usage, never changed or removed, and left alone by a rebuild (trustmybot/tmb#840).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type ExchangeDay, type PublishedPrice, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { openSplitSession, PRICED_AT, splitUsage } from "../../../lib/prices.ts";
import { atV52, NO_COMMITS, NO_LABELS, BACKFILLED_EFFORT, EVENTS_SQL, HUMAN, PLANNER, WORKER, dbPath, downgradePricesToV43, openTestStore, peek, snapshot, useStoreFixture, UNREAD_ATTRIBUTION, besidesConversations, besidesUsage } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const price = (over: Partial<PublishedPrice> = {}): PublishedPrice => ({
  vendor: "anthropic", model: "a", kind: "input", cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 3, currency: "USD",
  validFrom: PRICED_AT, validFromBasis: "first_seen", fetchedAt: PRICED_AT, source: "https://example.test/prices", ...over,
});
const day = (date: string, usd = 1.07): ExchangeDay => ({ date, base: "EUR", rates: { USD: usd }, fetchedAt: PRICED_AT });
const allPrices = (db: Database) => db.query("SELECT * FROM prices ORDER BY id").all();
const allDays = (db: Database) => db.query("SELECT * FROM exchange_rates ORDER BY date").all();

function storeUsing(...models: string[]): Store {
  const opened = (store = openTestStore());
  for (const model of models) openSplitSession(opened, model);
  return opened;
}

const models = (s: Store) => s.modelRequests.modelsByProvider().flatMap((used) => used.models);

describe("the models a record used", () => {
  test("are those of runs and sessions whose usage is split, each once", () => {
    const s = storeUsing("in-session", "in-both");
    expect(models(s)).toEqual(["in-both", "in-session"]);
    const taskId = s.appendTask(PLANNER, { issueId: s.createIssue(HUMAN, { title: "Goal" }), title: "Work" });
    const run = s.appendRun(WORKER, { taskId, role: "worker" });
    const { parts: _parts, ...notSplit } = splitUsage("not-split");
    s.endRun(WORKER, run, { outcome: "finished", cost: [splitUsage("in-run"), splitUsage("in-both"), notSplit] });
    expect(models(s)).toEqual(["in-both", "in-run", "in-session"]);
  });

  test("are told apart by the provider that served them", () => {
    const s = storeUsing("a", "b", "c");
    s.setSessionProvider("claude-code", "used-c", "openrouter");
    const byProvider = s.modelRequests.modelsByProvider();
    expect(byProvider).toHaveLength(2);
    expect(byProvider).toEqual(expect.arrayContaining([{ provider: null, models: ["a", "b"] }, { provider: "openrouter", models: ["c"] }]));
  });

  test("are none in a new record", () => {
    expect(storeUsing().modelRequests.modelsByProvider()).toEqual([]);
  });
});

describe("addPrices", () => {
  test("copies OpenRouter's rows of a model used through it, each id that fits, and only the exact id's for any other use", () => {
    const s = storeUsing("a-1", "b-1");
    s.setSessionProvider("claude-code", "used-a-1", "openrouter");
    s.setSessionProvider("claude-code", "used-b-1", "bedrock");
    const routed = (model: string) => price({ vendor: "openrouter", model });
    const prices = [price({ model: "a-1" }), routed("maker/a.1"), routed("other/a-1"), routed("maker/a.1:free"), price({ model: "b-1" }), routed("maker/b.1")];
    expect(s.prices.addPrices({ prices, days: [] }, s.modelRequests.modelsByProvider()).rows).toBe(4);
    expect(peek((db) => allPrices(db).map((row) => (row as { model: string }).model))).toEqual(["a-1", "maker/a.1", "other/a-1", "b-1"]);
    expect(models(s)).toEqual(["a-1", "b-1"]);
  });

  test("adds the used models' rows in the file's order with every field, and the same file again adds nothing", () => {
    const s = storeUsing("a", "b");
    const full = price({ model: "b", kind: "cache_write", cacheTtl: "1h", tier: "fast", promptOver: 1, promptUpTo: 200_000, region: "us", amount: 0.3, validFromBasis: "published" });
    const file = { prices: [full, price({ model: "unused" }), price(), price({ model: "a-2" }), price({ kind: "output", amount: null })], days: [day("2026-12-18"), day("2026-12-17")] };
    expect(s.prices.addPrices(file, s.modelRequests.modelsByProvider())).toEqual({ rows: 3, days: 2 });
    const { validFromBasis: _basis, fetchedAt: _fetched, source: _source, ...row } = full;
    expect(s.prices.pricesOf(["a", "b"])).toEqual([
      { id: 1, ...row },
      expect.objectContaining({ id: 2, model: "a", kind: "input", amount: 3 }),
      expect.objectContaining({ id: 3, model: "a", kind: "output", amount: null }),
    ]);
    peek((db) => {
      expect(allPrices(db)[0]).toMatchObject({ cache_ttl: "1h", valid_from_basis: "published", fetched_at: PRICED_AT, source: "https://example.test/prices" });
      expect(allDays(db)).toEqual(["2026-12-17", "2026-12-18"].map((date) => ({ date, base: "EUR", rates: '{"USD":1.07}', fetched_at: PRICED_AT })));
    });
    expect(s.prices.addPrices(file, s.modelRequests.modelsByProvider())).toEqual({ rows: 0, days: 0 });
    expect(s.prices.pricesOf(["a"]).map((each) => each.id)).toEqual([2, 3]);
    expect(s.prices.pricesOf([])).toEqual([]);
  });

  test("a changed price adds one row and keeps the old one; a held day stays as it was", () => {
    const s = storeUsing("a");
    s.prices.addPrices({ prices: [price()], days: [day("2026-12-18")] }, s.modelRequests.modelsByProvider());
    const later = price({ amount: 2, validFrom: "2026-12-21T07:00:00.000Z", fetchedAt: "2026-12-21T07:00:00.000Z" });
    expect(s.prices.addPrices({ prices: [price(), later], days: [day("2026-12-18", 9), day("2026-12-21")] }, s.modelRequests.modelsByProvider())).toEqual({ rows: 1, days: 1 });
    expect(s.prices.pricesOf(["a"]).map((row) => row.amount)).toEqual([3, 2]);
    peek((db) => expect((allDays(db) as { rates: string }[]).map((row) => row.rates)).toEqual(['{"USD":1.07}', '{"USD":1.07}']));
  });

  test("a model first used later gets its whole history at the next copy", () => {
    const s = storeUsing("a");
    const file = { prices: [price({ model: "late" }), price(), price({ model: "late", amount: 1 })], days: [] };
    expect(s.prices.addPrices(file, s.modelRequests.modelsByProvider()).rows).toBe(1);
    openSplitSession(s, "late");
    expect(s.prices.addPrices(file, s.modelRequests.modelsByProvider()).rows).toBe(2);
    expect(s.prices.pricesOf(["late"]).map((row) => row.amount)).toEqual([3, 1]);
  });

  test("a row can be neither changed nor removed", () => {
    storeUsing("a").prices.addPrices({ prices: [price()], days: [day("2026-12-18")] }, [{ provider: null, models: ["a"] }]);
    const db = new Database(dbPath);
    try {
      expect(() => db.run("UPDATE prices SET amount = 1")).toThrow("prices are append-only: UPDATE is refused");
      expect(() => db.run("DELETE FROM prices")).toThrow("prices are append-only: DELETE is refused");
      expect(() => db.run("UPDATE exchange_rates SET base = 'USD'")).toThrow("exchange rates are append-only: UPDATE is refused");
      expect(() => db.run("DELETE FROM exchange_rates")).toThrow("exchange rates are append-only: DELETE is refused");
    } finally {
      db.close();
    }
  });
});

test("the copy's state is empty before the first try, then what was last noted, and is no event", () => {
  const s = storeUsing();
  expect(s.prices.copyState()).toEqual({ readAt: null, triedAt: null, failure: null, lookedFor: [], dueFor: [] });
  const noted = { readAt: null, triedAt: PRICED_AT, failure: "down", lookedFor: [{ vendor: null, models: ["a"] }], dueFor: [{ provider: "openai", models: ["b"] }] };
  s.prices.setCopyState(noted);
  expect(s.prices.copyState()).toEqual(noted);
  expect(s.newestEventId()).toBeNull();
});

test("a copy's state an earlier tmb wrote reads as having looked for no model", () => {
  const s = storeUsing();
  const earlier = { readAt: PRICED_AT, triedAt: PRICED_AT, failure: null };
  const db = new Database(dbPath);
  try {
    db.query("INSERT INTO meta (key, value) VALUES ('price_copy', ?)").run(JSON.stringify(earlier));
  } finally {
    db.close();
  }
  expect(s.prices.copyState()).toEqual({ ...earlier, lookedFor: [], dueFor: [] });
});

test("a v43 record opens at the current version with every row and event kept, and a rebuild leaves the copied prices in place", () => {
  const current = openTestStore();
  openSplitSession(current, "a");
  const taskId = current.appendTask(PLANNER, { issueId: current.createIssue(HUMAN, { title: "Goal" }), title: "Work" });
  current.endRun(WORKER, current.appendRun(WORKER, { taskId, role: "worker" }), { outcome: "finished", cost: [splitUsage("b")] });
  current.close();
  const db = new Database(dbPath);
  try {
    downgradePricesToV43(db);
    db.run("PRAGMA user_version = 43");
    db.query("UPDATE runs SET cost = ?").run(JSON.stringify([splitUsage("a"), splitUsage("b")]));
  } finally {
    db.close();
  }
  const events = (each: Database) => each.query(EVENTS_SQL).all();
  const before = peek((old) => ({ rows: besidesConversations(snapshot(old)), events: events(old) }));
  expect(before.rows.runs![0]).not.toHaveProperty("amount");

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  const s = (store = result.store);
  // The steps after the prices' one add what an item carries, unread, and empty tables of failed checks and of reviews of pull requests.
  const { conversations: _, ...added } = NO_COMMITS;
  const upgraded = {
    ...before.rows,
    failed_checks: [],
    pull_request_reviews: [], ...added, ...NO_LABELS,
    issues: atV52("issue", before.rows.issues!).map((row) => ({ ...row, fields: null, ...UNREAD_ATTRIBUTION })),
    comments: atV52("comment", before.rows.comments!).map((row) => ({ ...row, ...UNREAD_ATTRIBUTION })),
    pull_requests: atV52("pull_request", before.rows.pull_requests!).map((row) => ({ ...row, ...UNREAD_ATTRIBUTION })),
    // The step after that one fills the ended run's effort, by an event EVENTS_SQL leaves out.
    runs: before.rows.runs!.map(besidesUsage).map((row) => ({ ...row, ...BACKFILLED_EFFORT, host_report: null, missing_requests: null, billing: null, provider: null })),
    sessions: before.rows.sessions!.map(besidesUsage).map((row) => ({ ...row, launch_folder: null, billing: null, provider: null })),
  };
  peek((now) => {
    expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(besidesConversations(snapshot(now))).toEqual(upgraded);
    expect(events(now)).toEqual(before.events);
  });

  s.prices.addPrices({ prices: [price(), price({ model: "b" })], days: [day("2026-12-18")] }, s.modelRequests.modelsByProvider());
  const copied = peek((now) => [allPrices(now), allDays(now)]);
  const priced = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(priced);
  expect(peek((now) => [allPrices(now), allDays(now)])).toEqual(copied);
  expect(copied.map((rows) => rows.length)).toEqual([2, 1]);
});
