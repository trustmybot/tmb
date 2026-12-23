// The amounts of runs and sessions in the record: written with each cost, computed again when a price
// arrives, and read back per period with every gap named.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Amount, type CostGap, type CostLine, type ModelUsage, type PublishedPrice, type Store, type UsagePart } from "../../../../src/engine/record/index.ts";
import { WORKER, dbPath, openTestStore, peek, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const M = 1_000_000;
const DAY_1 = "2026-12-21T10:00:00.000Z";
const DAY_2 = "2026-12-22T10:00:00.000Z";
const TMB = { kind: "tmb", source: "lifecycle" };

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});
const open = (): Store => (store = openTestStore());

const price = (over: Partial<PublishedPrice> = {}): PublishedPrice => ({
  vendor: "vendor-a", model: "a", kind: "input", cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 3, currency: "USD",
  validFrom: "2026-12-01T00:00:00Z", validFromBasis: "published", fetchedAt: DAY_1, source: "https://example.test/prices", ...over,
});
const part = (firstUsedAt: string, over: Partial<UsagePart> = {}): UsagePart => ({
  firstUsedAt, tier: "standard", region: null, promptOver: null, promptUpTo: null, inputTokens: M, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...over,
});
function used(model: string, ...parts: UsagePart[]): ModelUsage {
  const sum = (key: "inputTokens" | "cacheWriteTokens") => parts.reduce((total, each) => total + each[key], 0);
  return { model, inputTokens: sum("inputTokens"), outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: sum("cacheWriteTokens"), parts };
}
const unsplit = (model: string, inputTokens = 5): ModelUsage => ({ model, inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
const line = (low: number, prices: number[], day = "2026-12-21") => ({ model: "a", day, currency: "USD", low, high: low, prices });
const whole = (...lines: Amount["lines"]): Amount => ({ lines, missing: [] });

/** An ended run with this cost. */
function endedRun(s: Store, cost: ModelUsage[] | null, startedAt = DAY_1): string {
  const id = s.appendRun(WORKER, { role: "worker", startedAt });
  s.endRun(WORKER, id, { outcome: "finished", cost });
  return id;
}
function openSession(s: Store, name = "s"): string {
  return s.openSession({ host: "host-a", hostSessionId: name, role: "planner" });
}
/** Gives the record these prices, first using their models so that the copy takes them. */
function withPrices(s: Store, ...prices: PublishedPrice[]): void {
  openSession(s, "seed");
  s.endSession("host-a", "seed", [...new Set(prices.map((each) => each.model))].map((model) => used(model, part("2026-11-01T00:00:00Z"))));
  s.prices.addPrices({ prices, days: [] });
}
const lastEvent = (s: Store, id: string) => s.history(id).at(-1)!;
function raw(sql: string): void {
  const db = new Database(dbPath);
  try {
    db.run(sql);
  } finally {
    db.close();
  }
}

describe("a cost is written with its amount", () => {
  test("in the one event of a run's end, of a later reading, and of a run made with its cost", () => {
    const s = open();
    withPrices(s, price());
    const run = endedRun(s, [used("a", part(DAY_1))]);
    expect(s.getRun(run)!.amount).toEqual(whole(line(3, [1])));
    expect(s.history(run)).toHaveLength(2);
    expect(lastEvent(s, run).data).toMatchObject({ cost: [{ model: "a" }], amount: whole(line(3, [1])) });

    s.setRunCost(WORKER, run, [used("a", part(DAY_1), part(DAY_2))]);
    expect(s.getRun(run)!.amount).toEqual(whole(line(3, [1]), line(3, [1], "2026-12-22")));
    expect(s.history(run)).toHaveLength(3);

    const made = s.appendRun(WORKER, { role: "worker", cost: [used("a", part(DAY_1))] });
    expect(s.getRun(made)!.amount).toEqual(whole(line(3, [1])));
    expect(s.history(made)).toHaveLength(1);
  });

  test("at each reading of a session's tokens and at its end", () => {
    const s = open();
    withPrices(s, price());
    const id = openSession(s);
    s.sessions.recordUsage("host-a", "s", [used("a", part(DAY_1))]);
    expect(s.getSession(id)!.amount).toEqual(whole(line(3, [1])));
    s.endSession("host-a", "s", [used("a", part(DAY_1), part(DAY_2))]);
    expect(s.getSession(id)!.amount).toEqual(whole(line(3, [1]), line(3, [1], "2026-12-22")));
    expect(s.history(id)).toHaveLength(3);
    expect(lastEvent(s, id).data).toMatchObject({ usage_delta: [unsplit("a", M)], amount: s.getSession(id)!.amount });
  });

  test("a run asked for a model has none until its stop, whose one event writes the reported model, the cost and the amount", () => {
    const s = open();
    withPrices(s, price());
    const run = s.appendRun(WORKER, { role: "worker", startedAt: DAY_1, requestedModel: "alias" });
    expect(s.getRun(run)).toMatchObject({ model: null, requestedModel: "alias", cost: null, amount: null });
    s.endRun(WORKER, run, { outcome: "finished", cost: [used("a", part(DAY_1))], model: "a" });
    expect(s.history(run)).toHaveLength(2);
    expect(lastEvent(s, run).data).toMatchObject({ model: "a", cost: [{ model: "a" }], amount: whole(line(3, [1])) });
    expect(s.getRun(run)).toMatchObject({ model: "a", requestedModel: "alias", amount: whole(line(3, [1])) });
  });

  test("an event that writes no cost writes no amount, and a cost with no model clears the amount", () => {
    const s = open();
    withPrices(s, price());
    const run = endedRun(s, null);
    expect(s.getRun(run)!.amount).toBeNull();
    s.setRunCost(WORKER, run, [used("a", part(DAY_1))]);
    s.reopenRun(WORKER, run, "agent-1");
    s.endRun(WORKER, run, { outcome: "finished" });
    for (const event of s.history(run).filter((each) => !Array.isArray(each.data.cost))) expect(event.data).not.toHaveProperty("amount");
    expect(s.getRun(run)!.amount).toEqual(whole(line(3, [1])));
    s.setRunCost(WORKER, run, []);
    expect(s.getRun(run)!.amount).toBeNull();
  });

  test("cache writes of an unknown lifetime store a low and a high amount", () => {
    const s = open();
    withPrices(s, price({ kind: "cache_write", cacheTtl: "5m", amount: 3.75 }), price({ kind: "cache_write", cacheTtl: "1h", amount: 6 }));
    const run = endedRun(s, [used("a", part(DAY_1, { inputTokens: 0, cacheWriteTokens: M }))]);
    expect(s.getRun(run)!.amount).toEqual(whole({ ...line(3.75, [1, 2]), high: 6 }));
  });

  test("prices that cannot be read never fail a stop or a prompt: the cost stands without an amount", () => {
    const s = open();
    const run = s.appendRun(WORKER, { role: "worker" });
    const session = openSession(s);
    raw("DROP TABLE prices");
    s.endRun(WORKER, run, { outcome: "finished", cost: [used("a", part(DAY_1))] });
    s.sessions.recordUsage("host-a", "s", [used("a", part(DAY_1))]);
    for (const held of [s.getRun(run)!, s.getSession(session)!]) expect(held).toMatchObject({ cost: [used("a", part(DAY_1))], amount: null });
  });

  test("a malformed amount reads as null", () => {
    const s = open();
    const run = endedRun(s, [used("a", part(DAY_1))]);
    const session = openSession(s);
    const good = { model: "a", day: "2026-12-21", currency: "USD", low: 1, high: 1, prices: [1] };
    const bad: unknown[] = [7, null, [], {}, { lines: [] }, { lines: [null], missing: [] }, { lines: [{ ...good, low: "1" }], missing: [] }, { lines: [good], missing: [{ model: "a", why: "other" }] }];
    for (const amount of bad) {
      for (const table of ["runs", "sessions"]) raw(`UPDATE ${table} SET amount = '${JSON.stringify(amount)}'`);
      expect(s.getRun(run)!.amount).toBeNull();
      expect(s.getSession(session)!.amount).toBeNull();
    }
  });
});

describe("a price that arrives", () => {
  test("late gives the amount at the price in force at the use; a correction changes it; the same copy again writes nothing", () => {
    const s = open();
    const early = endedRun(s, [used("a", part("2026-11-30T10:00:00.000Z"))]);
    const run = endedRun(s, [used("a", part(DAY_1))]);
    const other = endedRun(s, [used("b", part(DAY_1))]);
    const session = openSession(s);
    s.sessions.recordUsage("host-a", "s", [used("a", part(DAY_1))]);
    expect(s.getRun(run)!.amount).toEqual({ lines: [], missing: [{ model: "a", day: "2026-12-21", why: "no_price" }] });

    const file = { prices: [price(), price({ amount: 9, validFrom: "2026-12-22T00:00:00Z" })], days: [] };
    s.prices.addPrices(file);
    expect(s.getRun(run)!.amount).toEqual(whole(line(3, [1])));
    expect(s.getSession(session)).toMatchObject({ endedAt: null, amount: whole(line(3, [1])) });
    expect(s.getRun(early)!.amount).toEqual({ lines: [], missing: [{ model: "a", day: "2026-11-30", why: "before_first_price" }] });
    for (const id of [run, session]) expect(lastEvent(s, id)).toMatchObject({ type: "updated", actor: TMB, data: { amount: whole(line(3, [1])) } });
    expect(Object.keys(lastEvent(s, run).data)).toEqual(["amount"]);
    expect(s.history(other)).toHaveLength(2);

    const newest = s.newestEventId();
    s.prices.addPrices(file);
    expect(s.newestEventId()).toBe(newest);

    s.prices.addPrices({ prices: [...file.prices, price({ amount: 2 })], days: [] });
    expect(s.getRun(run)!.amount).toEqual(whole(line(2, [3])));

    // A row that changes no amount writes no event, though it is added.
    const corrected = s.newestEventId();
    expect(s.prices.addPrices({ prices: [price({ kind: "output" })], days: [] }).rows).toBe(1);
    expect(s.newestEventId()).toBe(corrected);

    const rows = () => peek((db) => [db.query("SELECT * FROM runs ORDER BY id").all(), db.query("SELECT * FROM sessions ORDER BY id").all()]);
    const before = rows();
    s.rebuildProjections();
    expect(rows()).toEqual(before);
  });
});

describe("costAmounts", () => {
  const source = (s: Store, id: string) => {
    const run = s.getRun(id);
    return run === null
      ? { of: "session" as const, id, role: "planner", host: "host-a", taskId: null, sessionId: id }
      : { of: "run" as const, id, role: "worker", host: "host-b", taskId: null, sessionId: null };
  };
  const costLine = (s: Store, id: string, low: number, day: string, model = "a"): CostLine => ({ ...source(s, id), model, day, currency: "USD", low, high: low });
  const gap = (s: Store, id: string, why: CostGap["why"], model: string | null, day: string | null = null): CostGap => ({ ...source(s, id), model, day, why });

  test("gives each line of the days asked for, both included, by day, kind, id and model", () => {
    const s = open();
    const session = openSession(s);
    s.sessions.recordUsage("host-a", "s", [used("a", part(DAY_1))]);
    const first = endedRun(s, [used("b", part(DAY_1)), used("a", part(DAY_2), part(DAY_1))]);
    const second = endedRun(s, [used("a", part(DAY_1))]);
    s.prices.addPrices({ prices: [price(), price({ model: "b", amount: 1 })], days: [] });

    const dayOne = [costLine(s, first, 3, "2026-12-21"), costLine(s, first, 1, "2026-12-21", "b"), costLine(s, second, 3, "2026-12-21"), costLine(s, session, 3, "2026-12-21")];
    const dayTwo = [costLine(s, first, 3, "2026-12-22")];
    expect(s.costAmounts()).toEqual({ lines: [...dayOne, ...dayTwo], missing: [] });
    expect(s.costAmounts({ to: "2026-12-21" }).lines).toEqual(dayOne);
    expect(s.costAmounts({ from: "2026-12-22" }).lines).toEqual(dayTwo);
    expect(s.costAmounts({ from: "2026-12-21", to: "2026-12-22" }).lines).toEqual([...dayOne, ...dayTwo]);
    expect(s.costAmounts({ from: "2026-12-23" }).lines).toEqual([]);
  });

  test("names every gap with its reason; one with no day falls on the day its run started", () => {
    const s = open();
    const started = "2026-12-21T23:30:00-02:00"; // December 22 in UTC.
    const notMeasured = endedRun(s, null, started);
    const notSplit = endedRun(s, [unsplit("old"), unsplit("unused", 0), used("a", part(DAY_2))], started);
    const early = endedRun(s, [used("a", part("2026-11-30T10:00:00.000Z"))]);
    const noPrice = endedRun(s, [used("b", part(DAY_2))]);
    s.appendRun(WORKER, { role: "worker" });
    openSession(s);
    s.prices.addPrices({ prices: [price()], days: [] });

    const undated = [gap(s, notMeasured, "not_measured", null), gap(s, notSplit, "not_split", "old")];
    const lateGaps = [...undated, gap(s, noPrice, "no_price", "b", "2026-12-22")];
    const earlyGap = gap(s, early, "before_first_price", "a", "2026-11-30");
    expect(s.costAmounts()).toEqual({ lines: [costLine(s, notSplit, 3, "2026-12-22")], missing: [earlyGap, ...lateGaps] });
    expect(s.costAmounts({ from: "2026-12-22", to: "2026-12-22" }).missing).toEqual(lateGaps);
    expect(s.costAmounts({ to: "2026-12-21" })).toEqual({ lines: [], missing: [earlyGap] });
  });

  test("an ended session with no cost is not measured", () => {
    const s = open();
    const id = openSession(s);
    s.endSession("host-a", "s");
    expect(s.costAmounts()).toEqual({ lines: [], missing: [gap(s, id, "not_measured", null)] });
  });

  test("usage without parts is not split whatever amount is stored, and split usage with none stored is priced", () => {
    const s = open();
    withPrices(s, price());
    const old = endedRun(s, [unsplit("a")]);
    const run = endedRun(s, [used("a", part(DAY_1))]);
    raw(`UPDATE runs SET amount = '${JSON.stringify(whole(line(3, [1])))}' WHERE id = '${old}'`);
    for (const stored of ["NULL", "'[]'"]) {
      raw(`UPDATE runs SET amount = ${stored} WHERE id = '${run}'`);
      expect(s.costAmounts({ from: "2026-12-01" })).toEqual({ lines: [costLine(s, run, 3, "2026-12-21")], missing: [gap(s, old, "not_split", "a")] });
    }
  });

  test("an empty record has no line and no gap", () => {
    expect(open().costAmounts()).toEqual({ lines: [], missing: [] });
  });
});

test("exchangeRatesOn gives the day's rates, else the last day's before it, else null", () => {
  const s = open();
  const friday = { date: "2026-12-18", base: "EUR", rates: { USD: 1.07 }, fetchedAt: DAY_1 };
  const monday = { ...friday, date: "2026-12-21", rates: { USD: 1.08 } };
  s.prices.addPrices({ prices: [], days: [monday, friday] });
  expect(s.exchangeRatesOn("2026-12-21")).toEqual(monday);
  expect(s.exchangeRatesOn("2026-12-20")).toEqual(friday);
  expect(s.exchangeRatesOn("2026-12-18")).toEqual(friday);
  expect(s.exchangeRatesOn("2026-12-17")).toBeNull();
});
