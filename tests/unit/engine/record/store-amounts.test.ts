// The amounts of runs and sessions: worked out from their requests at the prices held when they are read, in no event, each with its source.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Amount, type Billing, type HostRunReading, type ModelUsage, type PublishedPrice, type Store, type UsagePart } from "../../../../src/engine/record/index.ts";
import { expectEveryRequestAsCost } from "../../../lib/model-requests.ts";
import { WORKER, openTestStore, peek, raw, useStoreFixture } from "../../../lib/store-fixtures.ts";
import { hostReportOf } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

const M = 1_000_000;
const DAY_1 = "2026-12-21T10:00:00.000Z";
const DAY_2 = "2026-12-22T10:00:00.000Z";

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
  s.prices.addPrices({ prices, days: [] }, s.modelRequests.modelsByProvider());
}
const lastEvent = (s: Store, id: string) => s.history(id).at(-1)!;

describe("an amount is worked out when it is read", () => {
  test("at a run's end, at a later reading, and of a run made with its cost, and no event holds it or the cost", () => {
    const s = open();
    withPrices(s, price());
    const run = endedRun(s, [used("a", part(DAY_1))]);
    expect(s.getRun(run)!.amount).toEqual(whole(line(3, [1])));
    expect(s.history(run)).toHaveLength(2);
    s.setRunCost(WORKER, run, [used("a", part(DAY_1), part(DAY_2))]);
    expect(s.getRun(run)!.amount).toEqual(whole(line(3, [1]), line(3, [1], "2026-12-22")));
    expect(s.history(run)).toHaveLength(3);

    const made = s.appendRun(WORKER, { role: "worker", cost: [used("a", part(DAY_1))] });
    expect(s.getRun(made)!.amount).toEqual(whole(line(3, [1])));
    for (const event of [...s.history(run), ...s.history(made)]) for (const key of ["cost", "amount", "usage_delta"]) expect(event.data).not.toHaveProperty(key);
  });

  test("at each reading of a session's tokens and at its end", () => {
    const s = open();
    withPrices(s, price());
    const id = openSession(s);
    s.sessions.recordUsage("host-a", "s", [used("a", part(DAY_1))]);
    expect(s.getSession(id)!.amount).toEqual(whole(line(3, [1])));
    s.endSession("host-a", "s", [used("a", part(DAY_1), part(DAY_2))]);
    expect(s.getSession(id)!.amount).toEqual(whole(line(3, [1]), line(3, [1], "2026-12-22")));
    expect(s.history(id)).toHaveLength(2);
    expect(Object.keys(lastEvent(s, id).data)).toEqual(["ended_at"]);
  });

  describe("a reading higher in some counters and lower in others than the recorded one", () => {
    const recorded = used("a", part(DAY_1, { cacheWriteTokens: M }));
    const mixed = used("a", part(DAY_1, { inputTokens: 2 * M }));

    test("leaves the recorded usage and its amount as they are until a reading covers it", () => {
      const s = open();
      withPrices(s, price(), price({ kind: "cache_write", amount: 6 }));
      const id = openSession(s);
      s.sessions.recordUsage("host-a", "s", [recorded]);
      const before = s.getSession(id)!;
      expect(before.amount).toEqual(whole(line(9, [1, 2])));

      s.sessions.recordUsage("host-a", "s", [mixed]);
      expect(s.getSession(id)).toEqual(before);
      s.endSession("host-a", "s", [mixed]);
      expect(s.getSession(id)!.cost).toMatchObject([recorded]);
      expect(s.getSession(id)!.amount).toEqual(before.amount);

      openSession(s);
      const covering = used("a", part(DAY_1, { inputTokens: 2 * M, cacheWriteTokens: M }));
      s.sessions.recordUsage("host-a", "s", [covering]);
      expect(s.getSession(id)!.cost).toMatchObject([covering]);
      expect(s.getSession(id)!.amount).toEqual(whole(line(12, [1, 2])));
    });

    test("holds back only its own model", () => {
      const s = open();
      const id = openSession(s);
      s.sessions.recordUsage("host-a", "s", [recorded, used("b", part(DAY_1))]);
      const advanced = used("b", part(DAY_1), part(DAY_2));
      s.sessions.recordUsage("host-a", "s", [mixed, advanced]);
      expect(s.getSession(id)!.cost).toMatchObject([recorded, advanced]);
    });
  });

  test("a run asked for a model has none until its stop, whose one event writes the reported model", () => {
    const s = open();
    withPrices(s, price());
    const run = s.appendRun(WORKER, { role: "worker", startedAt: DAY_1, requestedModel: "alias" });
    expect(s.getRun(run)).toMatchObject({ model: null, requestedModel: "alias", cost: null, amount: null });
    s.endRun(WORKER, run, { outcome: "finished", cost: [used("a", part(DAY_1))], model: "a" });
    expect(s.history(run)).toHaveLength(2);
    expect(lastEvent(s, run).data).toMatchObject({ model: "a" });
    expect(s.getRun(run)).toMatchObject({ model: "a", requestedModel: "alias", amount: whole(line(3, [1])) });
  });

  test("a run has none until a reading, keeps it through a stop that measured nothing, and one whose reading holds no tokens has none", () => {
    const s = open();
    withPrices(s, price());
    const run = endedRun(s, null);
    expect(s.getRun(run)!.amount).toBeNull();
    s.setRunCost(WORKER, run, [used("a", part(DAY_1))]);
    s.reopenRun(WORKER, run, "agent-1");
    s.endRun(WORKER, run, { outcome: "finished" });
    expect(s.getRun(run)!.amount).toEqual(whole(line(3, [1])));
    const empty = endedRun(s, null);
    s.setRunCost(WORKER, empty, []);
    expect(s.getRun(empty)).toMatchObject({ cost: [], amount: null });
  });

  test("cache writes of an unknown lifetime give a low and a high amount", () => {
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
});

describe("a price that arrives", () => {
  test("late gives the amount at the price in force at the use; a correction changes it; and no copy writes an event", () => {
    const s = open();
    const early = endedRun(s, [used("a", part("2026-11-30T10:00:00.000Z"))]);
    const run = endedRun(s, [used("a", part(DAY_1))]);
    const other = endedRun(s, [used("b", part(DAY_1))]);
    const session = openSession(s);
    s.sessions.recordUsage("host-a", "s", [used("a", part(DAY_1))]);
    expect(s.getRun(run)!.amount).toEqual({ lines: [], missing: [{ model: "a", day: "2026-12-21", why: "no_price" }] });

    const newest = s.newestEventId();
    const file = { prices: [price(), price({ amount: 9, validFrom: "2026-12-22T00:00:00Z" })], days: [] };
    s.prices.addPrices(file, s.modelRequests.modelsByProvider());
    expect(s.getRun(run)!.amount).toEqual(whole(line(3, [1])));
    expect(s.getSession(session)).toMatchObject({ endedAt: null, amount: whole(line(3, [1])) });
    expect(s.getRun(early)!.amount).toEqual({ lines: [], missing: [{ model: "a", day: "2026-11-30", why: "before_first_price" }] });
    expect(s.getRun(other)!.amount!.missing).toHaveLength(1);
    s.prices.addPrices(file, s.modelRequests.modelsByProvider());
    s.prices.addPrices({ prices: [...file.prices, price({ amount: 2 })], days: [] }, s.modelRequests.modelsByProvider());
    expect(s.getRun(run)!.amount).toEqual(whole(line(2, [3])));

    expect(s.newestEventId()).toBe(newest);

    const rows = () => [s.getRun(run), s.getRun(early), s.getSession(session)];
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

  test("a late price gives the source with the amount", () => {
    const s = open();
    const run = endedRun(s, [used("a", part(DAY_1))], DAY_1, "api");
    expect(s.getRun(run)!.amountSource).toBeNull();
    s.prices.addPrices({ prices: [price()], days: [] }, s.modelRequests.modelsByProvider());
    expect(s.getRun(run)).toMatchObject({ amount: whole(line(3, [1])), amountSource: "computed" });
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
    const ids = (of: "run" | "session") => peek((db) => (db.query(`SELECT id FROM ${of}s ORDER BY id`).all() as { id: string }[]).map(({ id }) => id));
    const rows = () => (["run", "session"] as const).flatMap((of) => ids(of).map((id) => [id, s.modelRequests.amountOf({ of, id })]));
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

  test("a provider is written alone", () => {
    const s = priced();
    const run = s.appendRun(WORKER, { role: "worker" });
    s.setRunProvider(WORKER, run, "anthropic");
    expect(lastEvent(s, run).data).toEqual({ provider: "anthropic" });
  });

  test("a late price of the vendor that served the model prices its usage, and another vendor's does not", () => {
    const s = open();
    const run = endedRun(s, COST);
    s.setRunProvider(WORKER, run, "openrouter");
    s.prices.addPrices({ prices: [price({ vendor: "anthropic" })], days: [] }, s.modelRequests.modelsByProvider());
    expect(s.getRun(run)!.amount).toEqual(NONE);
    s.prices.addPrices({ prices: PRICES, days: [] }, s.modelRequests.modelsByProvider());
    expect(s.getRun(run)!.amount).toEqual(whole(line(5, [3])));
    s.prices.addPrices({ prices: [price({ vendor: "openrouter", model: "other/a" })], days: [] }, s.modelRequests.modelsByProvider());
    expect(s.getRun(run)!.amount).toEqual(NONE);
  });
});
