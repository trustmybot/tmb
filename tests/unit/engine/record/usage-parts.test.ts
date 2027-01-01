// The parts of a model's usage in the record: kept through a session's repeated readings that give no requests.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Store, type UsagePart } from "../../../../src/engine/record/index.ts";
import { openTestStore, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

const part = (inputTokens: number, over: Record<string, unknown> = {}): UsagePart => ({
  firstUsedAt: "2026-12-21T10:00:00.000Z", tier: "standard", region: null, promptOver: null, promptUpTo: 100_000, inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...over,
});
const totals = (model: string, inputTokens: number) => ({ model, inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
const split = (model: string, ...parts: UsagePart[]) => ({ ...totals(model, parts.reduce((sum, p) => sum + p.inputTokens, 0)), parts });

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
      events: () => s.history(id).length,
      rebuild: () => s.rebuildProjections(),
    };
  }

  const first = part(10);
  const second = part(7, { firstUsedAt: "2026-12-22T10:00:00.000Z" });

  test("keep parts that add up, and a stale reading changes nothing", () => {
    const s = session();
    s.record(split("a", first));
    expect(s.cost()).toMatchObject([split("a", first)]);
    s.record(split("a", first, second));
    expect(s.cost()).toMatchObject([split("a", first, second)]);
    s.record(split("a", first));
    s.rebuild();
    expect(s.cost()).toMatchObject([split("a", first, second)]);
    expect(s.events()).toBe(1);
  });

  test("a stale or unsplit reading of one model keeps its parts while another advances", () => {
    const s = session();
    s.record(split("a", first, second));
    s.record(split("a", first), split("b", first));
    s.record(totals("a", 17), split("b", first, second));
    expect(s.cost()).toMatchObject([split("a", first, second), split("b", first, second)]);
  });

  test("totals recorded without parts stay when a reading has a lower count, and give way to one that has none", () => {
    const s = session();
    s.record(totals("a", 10));
    s.record({ ...split("a", part(4, { outputTokens: 3 })), outputTokens: 3 });
    expect(s.cost()).toMatchObject([totals("a", 10)]);
    expect(s.cost()![0]).not.toHaveProperty("parts");
    const whole = { ...totals("a", 12), outputTokens: 4, parts: [part(12, { outputTokens: 4 })] };
    s.record(whole);
    expect(s.cost()).toMatchObject([whole]);
  });

  test("a held cost without parts takes a matching reading's", () => {
    const s = session();
    s.record(totals("a", 10));
    s.record(split("a", first), split("b", second));
    expect(s.cost()).toMatchObject([split("a", first), split("b", second)]);
  });
});
