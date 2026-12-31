// The amounts of runs and sessions in the record: written with each cost, computed again when a price
// arrives, and read back with its source.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Amount, type Billing, type HostRunReading, type ModelUsage, type PublishedPrice, type Store, type UsagePart } from "../../../../src/engine/record/index.ts";
import { expectEveryRequestAsCost } from "../../../lib/model-requests.ts";
import { WORKER, openTestStore, peek, raw, useStoreFixture } from "../../../lib/store-fixtures.ts";
import { hostReportOf } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

const M = 1_000_000;
const DAY_1 = "2026-12-21T10:00:00.000Z";
const DAY_2 = "2026-12-22T10:00:00.000Z";
const TMB = { kind: "tmb", source: "lifecycle" };

let store: Store | undefined;
useStoreFixture(() => {
  if (store !== undefined) expectEveryRequestAsCost(store);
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

  describe("a reading higher in some counters and lower in others than the recorded one", () => {
    const deltasOf = (s: Store, id: string) => s.history(id).flatMap((event) => (event.data.usage_delta ?? []) as ModelUsage[]);
    const recorded = used("a", part(DAY_1, { cacheWriteTokens: M }));
    const mixed = used("a", part(DAY_1, { inputTokens: 2 * M }));

    test("leaves the recorded usage and its amount as they are until a reading covers it", () => {
      const s = open();
      withPrices(s, price(), price({ kind: "cache_write", amount: 6 }));
      const id = openSession(s);
      s.sessions.recordUsage("host-a", "s", [recorded]);
      const before = s.getSession(id)!;
      expect(before.amount).toEqual(whole(line(9, [1, 2])));

      expect(s.sessions.recordUsage("host-a", "s", [mixed])).toBe(false);
      expect(s.getSession(id)).toEqual(before);
      s.endSession("host-a", "s", [mixed]);
      expect(s.getSession(id)!.cost).toEqual([recorded]);
      expect(s.getSession(id)!.amount).toEqual(before.amount);
      expect(deltasOf(s, id)).toHaveLength(1);

      openSession(s);
      const covering = used("a", part(DAY_1, { inputTokens: 2 * M, cacheWriteTokens: M }));
      expect(s.sessions.recordUsage("host-a", "s", [covering])).toBe(true);
      expect(s.getSession(id)!.cost).toEqual([covering]);
      expect(s.getSession(id)!.amount).toEqual(whole(line(12, [1, 2])));
      expect(deltasOf(s, id).slice(1)).toEqual([unsplit("a", M)]);
    });

    test("still raises each counter of a recorded usage without parts", () => {
      const s = open();
      const id = openSession(s);
      s.sessions.recordUsage("host-a", "s", [{ ...unsplit("a", M), cacheWriteTokens: M }]);
      expect(s.sessions.recordUsage("host-a", "s", [mixed])).toBe(true);
      expect(s.getSession(id)!.cost).toEqual([{ ...unsplit("a", 2 * M), cacheWriteTokens: M }]);
      expect(deltasOf(s, id).slice(1)).toEqual([unsplit("a", M)]);
    });

    test("holds back only its own model", () => {
      const s = open();
      const id = openSession(s);
      s.sessions.recordUsage("host-a", "s", [recorded, used("b", part(DAY_1))]);
      const advanced = used("b", part(DAY_1), part(DAY_2));
      expect(s.sessions.recordUsage("host-a", "s", [mixed, advanced])).toBe(true);
      expect(s.getSession(id)!.cost).toEqual([recorded, advanced]);
      expect(deltasOf(s, id).slice(2)).toEqual([unsplit("b", M)]);
    });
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
    expect(hostReportOf(s, both)!.vendorReportedCost).toEqual({ amount: 0.5, currency: "USD" });
  });
});

describe("the provider decides whose prices make the amount", () => {
  const PRICES = [price({ vendor: "anthropic" }), price({ vendor: "openai", amount: 4 }), price({ vendor: "openrouter", model: "maker/a", amount: 5 })];
  const COST = [used("a", part(DAY_1))];
  const NONE: Amount = { lines: [], missing: [{ model: "a", day: "2026-12-21", why: "no_price" }] };
  const EXPECTED: [string, Amount][] = [["anthropic", whole(line(3, [1]))], ["firstParty", whole(line(3, [1]))], ["openrouter", whole(line(5, [3]))], ["bedrock", NONE]];
  const reading = (over: Partial<HostRunReading>): HostRunReading => ({
    report: { hostSessionId: null, models: [], tokens: [], vendorReportedCost: null, turns: null, durationMs: null, timeToFirstTokenMs: null, stopReason: null, status: null, isError: null, error: null, serviceTier: null, events: {} },
    answer: null, model: null, provider: null, usage: null, tools: null, nestedTools: null, ...over,
  });
  /** Holds PRICES, with the amounts that rebuilt records must give again. */
  function priced(): Store {
    const s = open();
    withPrices(s, ...PRICES);
    return s;
  }
  function expectSameAfterRebuild(s: Store): void {
    const rows = () => peek((db) => ["runs", "sessions"].map((table) => db.query(`SELECT id, provider, amount FROM ${table} ORDER BY id`).all()));
    const before = rows();
    s.rebuildProjections();
    expect(rows()).toEqual(before);
  }

  test("on a run, whether the cost, the provider or both in one event come first", () => {
    const s = priced();
    for (const [provider, amount] of EXPECTED) {
      const costFirst = endedRun(s, COST);
      expect(s.getRun(costFirst)!.amount).toEqual(NONE);
      s.setRunProvider(WORKER, costFirst, provider);
      const providerFirst = s.appendRun(WORKER, { role: "worker", startedAt: DAY_1 });
      s.setRunProvider(WORKER, providerFirst, provider);
      s.endRun(WORKER, providerFirst, { outcome: "finished", cost: COST });
      const costAgain = s.appendRun(WORKER, { role: "worker", startedAt: DAY_1 });
      s.setRunProvider(WORKER, costAgain, provider);
      s.setRunCost(WORKER, costAgain, COST);
      const together = s.appendRun(WORKER, { role: "worker", startedAt: DAY_1 });
      s.setHostReport({ kind: "tmb", source: "lifecycle" }, together, reading({ provider, usage: COST }), { exitCode: 0, signal: null, wallMs: 1 });
      const reportLast = endedRun(s, COST);
      s.setHostReport({ kind: "tmb", source: "lifecycle" }, reportLast, reading({ provider }), { exitCode: 0, signal: null, wallMs: 1 });
      for (const id of [costFirst, providerFirst, costAgain, together, reportLast]) expect(s.getRun(id)).toMatchObject({ provider, amount });
    }
    expectSameAfterRebuild(s);
  });

  test("on a session, in either order, and a change prices all of its cumulative cost again", () => {
    const s = priced();
    for (const [provider, amount] of EXPECTED) {
      const [costFirst, providerFirst] = [openSession(s, `cost-${provider}`), openSession(s, `provider-${provider}`)];
      s.sessions.recordUsage("host-a", `cost-${provider}`, COST);
      s.setSessionProvider("host-a", `cost-${provider}`, provider);
      s.setSessionProvider("host-a", `provider-${provider}`, provider);
      s.endSession("host-a", `provider-${provider}`, COST);
      for (const id of [costFirst, providerFirst]) expect(s.getSession(id)).toMatchObject({ provider, amount });
    }
    s.setSessionProvider("host-a", "cost-anthropic", "openrouter");
    expect(s.sessionOf("host-a", "cost-anthropic")!.amount).toEqual(whole(line(5, [3])));
    expectSameAfterRebuild(s);
  });

  test("a provider stored with nothing to price writes the provider alone", () => {
    const s = priced();
    const run = s.appendRun(WORKER, { role: "worker" });
    s.setRunProvider(WORKER, run, "anthropic");
    expect(lastEvent(s, run).data).toEqual({ provider: "anthropic" });
  });

  test("a late price of the vendor that served the model prices its usage, and another vendor's does not", () => {
    const s = open();
    const run = endedRun(s, COST);
    s.setRunProvider(WORKER, run, "openrouter");
    s.prices.addPrices({ prices: [price({ vendor: "anthropic" })], days: [] });
    expect(s.getRun(run)!.amount).toEqual(NONE);
    s.prices.addPrices({ prices: PRICES, days: [] });
    expect(s.getRun(run)!.amount).toEqual(whole(line(5, [3])));
    s.prices.addPrices({ prices: [price({ vendor: "openrouter", model: "other/a" })], days: [] });
    expect(s.getRun(run)!.amount).toEqual(NONE);
  });

  test("a split found later is priced for the provider held", () => {
    const s = priced();
    const run = endedRun(s, [unsplit("a", M)]);
    s.setRunProvider(WORKER, run, "openrouter");
    raw(`UPDATE runs SET amount = NULL WHERE id = '${run}'`);
    expect(s.prices.settleSplits(s.prices.unsplitUsages(), new Map([[run, COST]]))).toBe(1);
    expect(s.getRun(run)!.amount).toEqual(whole(line(5, [3])));
  });
});
