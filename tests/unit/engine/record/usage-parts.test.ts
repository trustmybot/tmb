// The parts of a model's usage in the record: read back from a stored cost, and kept through a
// session's repeated readings.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Store, runCostOf, type UsagePart } from "../../../../src/engine/record/index.ts";
import { openTestStore, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const part = (inputTokens: number, over: Record<string, unknown> = {}): UsagePart => ({
  firstUsedAt: "2026-12-21T10:00:00.000Z", tier: "standard", region: null, promptOver: null, promptUpTo: 100_000, inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...over,
});
const totals = (model: string, inputTokens: number) => ({ model, inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
const split = (model: string, ...parts: UsagePart[]) => ({ ...totals(model, parts.reduce((sum, p) => sum + p.inputTokens, 0)), parts });

describe("runCostOf", () => {
  test("reads valid parts, with only the fields it knows", () => {
    const written = { ...totals("a", 5), cacheWriteTokens: 9, parts: [part(5, { cacheWriteTokens: 9, cacheWrites: { "5m": 4, "1h": 3 } })] };
    expect(runCostOf(JSON.stringify([written]))).toEqual([written]);
    expect(runCostOf([{ ...totals("a", 5), parts: [{ ...part(5), extra: 1 }] }])).toEqual([split("a", part(5))]);
  });

  test("a cost without parts, or with malformed ones, reads with its totals and no parts", () => {
    const bad: unknown[] = [
      undefined, null, "x", {}, [], [null], [7], [part(4)], [part(5), null],
      [part(5, { firstUsedAt: "soon" })], [part(5, { firstUsedAt: undefined })], [part(5, { tier: 1 })], [part(5, { tier: undefined })], [part(5, { region: 1 })],
      [part(5, { promptOver: "1" })], [part(5, { promptUpTo: undefined })], [part(5, { outputTokens: null })], [part(6), part(-1)],
      [part(5, { cacheWrites: [] })], [part(5, { cacheWrites: null })], [part(5, { cacheWrites: { "5m": "1" } })], [part(5, { cacheWrites: { "5m": 1 } })],
    ];
    for (const parts of bad) {
      const [usage] = runCostOf(JSON.stringify([{ ...totals("a", 5), parts }]))!;
      expect(usage).toStrictEqual(totals("a", 5));
    }
  });

  test("one model's malformed parts leave another's in place", () => {
    expect(runCostOf([{ ...totals("a", 5), parts: [part(4)] }, split("b", part(3))])).toEqual([totals("a", 5), split("b", part(3))]);
  });
});

describe("a session's repeated readings", () => {
  let store: Store | undefined;
  useStoreFixture(() => {
    store?.close();
    store = undefined;
  });

  function session() {
    const s = (store = openTestStore());
    const id = s.openSession({ host: "host-a", hostSessionId: "abc", role: "planner" });
    return {
      record: (...cost: ReturnType<typeof totals>[]) => s.sessions.recordUsage("host-a", "abc", cost),
      cost: () => s.sessionOf("host-a", "abc")!.cost,
      deltas: () => s.history(id).flatMap((event) => (event.data.usage_delta ?? []) as object[]),
      rebuild: () => s.rebuildProjections(),
    };
  }

  const first = part(10);
  const second = part(7, { firstUsedAt: "2026-12-22T10:00:00.000Z" });

  test("keep parts that add up, a stale reading changes nothing, and a delta never holds parts", () => {
    const s = session();
    expect(s.record(split("a", first))).toBe(true);
    expect(s.cost()).toEqual([split("a", first)]);
    expect(s.record(split("a", first, second))).toBe(true);
    expect(s.cost()).toEqual([split("a", first, second)]);
    expect(s.record(split("a", first, second))).toBe(false);
    expect(s.record(split("a", first))).toBe(false);
    s.rebuild();
    expect(s.cost()).toEqual([split("a", first, second)]);
    expect(s.deltas()).toStrictEqual([totals("a", 10), totals("a", 7)]);
  });

  test("a stale or unsplit reading of one model keeps its parts while another advances", () => {
    const s = session();
    s.record(split("a", first, second));
    s.record(split("a", first), split("b", first));
    s.record(totals("a", 17), split("b", first, second));
    expect(s.cost()).toEqual([split("a", first, second), split("b", first, second)]);
  });

  test("totals that match no reading have no parts, until a later reading matches them", () => {
    const s = session();
    s.record(split("a", first));
    s.record({ ...split("a", part(4, { outputTokens: 3 })), outputTokens: 3 });
    expect(s.cost()).toStrictEqual([{ ...totals("a", 10), outputTokens: 3 }]);
    const whole = { ...totals("a", 12), outputTokens: 4, parts: [part(12, { outputTokens: 4 })] };
    s.record(whole);
    expect(s.cost()).toEqual([whole]);
  });

  test("a held cost without parts takes a matching reading's, which alone writes nothing", () => {
    const s = session();
    s.record(totals("a", 10));
    expect(s.record(split("a", first))).toBe(false);
    expect(s.cost()).toStrictEqual([totals("a", 10)]);
    s.record(split("a", first), split("b", second));
    expect(s.cost()).toEqual([split("a", first), split("b", second)]);
    expect(s.deltas()).toStrictEqual([totals("a", 10), totals("b", 7)]);
  });
});
