// The amounts of runs and sessions in the record: written with each cost, computed again when a price
// arrives, and read back per period with every gap named.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Amount, type Billing, type CostGap, type CostLine, type HostRunReading, type ModelUsage, type PublishedPrice, type Store, type UsagePart } from "../../../../src/engine/record/index.ts";
import { WORKER, dbPath, openTestStore, peek, useStoreFixture } from "./store-fixtures.ts";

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
function endedRun(s: Store, cost: ModelUsage[] | null, startedAt = DAY_1, billing: Billing | null = null): string {
  const id = s.appendRun(WORKER, { role: "worker", startedAt, billing });
  s.endRun(WORKER, id, { outcome: "finished", cost });
  return id;
}
function openSession(s: Store, name = "s", billing: Billing | null = null): string {
  return s.openSession({ host: "host-a", hostSessionId: name, role: "planner", billing });
}
/** Stores what a host reported of a run: this cost of its own, and no tokens. */
function reportCost(s: Store, run: string, vendorReportedCost: HostRunReading["report"]["vendorReportedCost"]): void {
  const report = { hostSessionId: null, models: [], tokens: [], vendorReportedCost, turns: null, durationMs: null, timeToFirstTokenMs: null, stopReason: null, status: null, isError: null, error: null, serviceTier: null, events: {} };
  s.setHostReport({ kind: "tmb", source: "lifecycle" }, run, { report, answer: null, model: null, provider: null, usage: null, tools: null, nestedTools: null }, { exitCode: 0, signal: null, wallMs: 1 });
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

describe("an amount names its source", () => {
  const BILLED: [Billing | null, string][] = [["api", "computed"], ["subscription", "estimate"], [null, "estimate"]];

  test("computed when billed as api, estimate on a subscription or unknown, on a run and a session", () => {
    const s = open();
    withPrices(s, price());
    for (const [billing, amountSource] of BILLED) {
      const run = endedRun(s, [used("a", part(DAY_1))], DAY_1, billing);
      const session = openSession(s, `s-${billing}`, billing);
      s.sessions.recordUsage("host-a", `s-${billing}`, [used("a", part(DAY_1))]);
      for (const held of [s.getRun(run)!, s.getSession(session)!]) expect(held).toMatchObject({ billing, amount: whole(line(3, [1])), amountSource });
    }
  });

  test("none with no amount or nothing priced; one with a gap beside a priced day still names it", () => {
    const s = open();
    withPrices(s, price());
    const unmeasured = endedRun(s, null, DAY_1, "api");
    const unpriced = endedRun(s, [used("b", part(DAY_1))], DAY_1, "api");
    const inPart = endedRun(s, [used("a", part(DAY_1)), used("b", part(DAY_1))], DAY_1, "api");
    expect([unmeasured, unpriced, inPart].map((id) => s.getRun(id)!.amountSource)).toEqual([null, null, "computed"]);
    expect(s.getRun(unpriced)!.amount!.missing).toHaveLength(1);
    expect(s.getSession(openSession(s, "new", "api"))).toMatchObject({ amount: null, amountSource: null });
  });

  test("a late price gives the source with the amount, and writes the amount alone", () => {
    const s = open();
    const run = endedRun(s, [used("a", part(DAY_1))], DAY_1, "api");
    expect(s.getRun(run)!.amountSource).toBeNull();
    s.prices.addPrices({ prices: [price()], days: [] });
    expect(s.getRun(run)).toMatchObject({ amount: whole(line(3, [1])), amountSource: "computed" });
    expect(Object.keys(lastEvent(s, run).data)).toEqual(["amount"]);
  });

  test("the vendor's own figure stands beside the amount, with or without one, and is in no line", () => {
    const s = open();
    withPrices(s, price());
    const [both, alone, neither] = [endedRun(s, [used("a", part(DAY_1))]), endedRun(s, null), endedRun(s, null)];
    for (const run of [both, alone]) reportCost(s, run, { amount: 0.5, currency: "USD" });
    reportCost(s, neither, null);
    const vendorReportedCost = { source: "vendor_reported", amount: 0.5, currency: "USD" };
    expect(s.getRun(both)).toMatchObject({ amount: whole(line(3, [1])), amountSource: "estimate", vendorReportedCost });
    expect(s.getRun(alone)).toMatchObject({ amount: null, amountSource: null, vendorReportedCost });
    expect(s.getRun(neither)!.vendorReportedCost).toBeNull();
    expect(s.runs.hostReport(both)!.vendorReportedCost).toEqual({ amount: 0.5, currency: "USD" });
    const { lines, missing } = s.costAmounts({ from: "2026-12-01" });
    expect(lines.map(({ id, low, source }) => [id, low, source])).toEqual([[both, 3, "estimate"]]);
    expect(missing.map(({ id, why }) => [id, why])).toEqual([[alone, "not_measured"], [neither, "not_measured"]]);
  });
});

describe("costAmounts", () => {
  const source = (s: Store, id: string) => {
    const run = s.getRun(id);
    return run === null
      ? { of: "session" as const, id, role: "planner", host: "host-a", taskId: null, sessionId: id }
      : { of: "run" as const, id, role: "worker", host: "host-b", taskId: null, sessionId: null };
  };
  const costLine = (s: Store, id: string, low: number, day: string, model = "a"): CostLine => ({ ...source(s, id), model, day, currency: "USD", low, high: low, source: "estimate" });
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

  test("one task's api run and subscription run on one model and day are two lines, each with its source", () => {
    const s = open();
    withPrices(s, price());
    const issueId = s.createIssue(WORKER, { title: "an issue" });
    const taskId = s.appendTask(WORKER, { issueId, title: "a task", state: "in_progress", kind: "code" });
    const run = (billing: Billing) => {
      const id = s.appendRun(WORKER, { role: "worker", taskId, startedAt: DAY_1, billing });
      s.endRun(WORKER, id, { outcome: "finished", cost: [used("a", part(DAY_1))] });
      return id;
    };
    const [api, subscription] = [run("api"), run("subscription")];
    // An amount the record holds none for is priced at the read, with its source.
    raw(`UPDATE runs SET amount = NULL WHERE id = '${api}'`);
    openSession(s, "s", "api");
    s.sessions.recordUsage("host-a", "s", [used("a", part(DAY_1))]);
    const { lines } = s.costAmounts({ from: "2026-12-21" });
    expect(lines.map(({ of, id, low, source }) => [of, id, low, source])).toEqual([["run", api, 3, "computed"], ["run", subscription, 3, "estimate"], ["session", s.sessionOf("host-a", "s")!.id, 3, "computed"]]);
    expect(lines.slice(0, 2)).toMatchObject([{ taskId, model: "a", day: "2026-12-21" }, { taskId, model: "a", day: "2026-12-21" }]);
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
