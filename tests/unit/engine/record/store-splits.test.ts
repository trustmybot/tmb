// Usage stored as totals only: what waits for its split, and what a search for it writes.
import { Database } from "bun:sqlite";
import { expect, setDefaultTimeout, test } from "bun:test";
import type { ModelUsage, NewRun, Store } from "../../../../src/engine/record/index.ts";
import { forgetAmounts, totals } from "../../../lib/older-usage.ts";
import { expectEveryRequestAsCost } from "../../../lib/model-requests.ts";
import { dbPath, openTestStore, peek, useStoreFixture, WORKER } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

const START = "2026-12-10T10:00:00.000Z";
const END = "2026-12-10T11:00:00.000Z";

let store: Store | undefined;
useStoreFixture(() => {
  if (store !== undefined) expectEveryRequestAsCost(store);
  store?.close();
  store = undefined;
});
const open = (): Store => (store = openTestStore());

const split = (model: string, inputTokens: number): ModelUsage => {
  const usage = totals(model, inputTokens);
  const { model: _model, ...counts } = usage;
  return { ...usage, parts: [{ firstUsedAt: START, tier: "standard", region: null, promptOver: null, promptUpTo: null, ...counts }] };
};
const olderRun = (s: Store, cost: NewRun["cost"], endedAt: string | null = END): string => s.appendRun(WORKER, { role: "worker", startedAt: START, endedAt, cost });
/** Stores the number of the last search, as another build would. */
function storeSearch(number: number): void {
  const db = new Database(dbPath);
  try {
    db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('split_search', ?)", [JSON.stringify(number)]);
  } finally {
    db.close();
  }
}
const stored = (id: string) => peek((db) => db.query("SELECT cost, amount FROM runs WHERE id = ?").get(id) as { cost: string; amount: string | null });

test("ended runs and sessions with tokens not split wait, with the session a run names", () => {
  const s = open();
  const session = s.openSession({ host: "host-b", hostSessionId: "s1", role: "planner" });
  s.endSession("host-b", "s1", [totals("a", 7)]);
  const named = s.appendRun({ ...WORKER, session } as typeof WORKER, { role: "worker", startedAt: START, endedAt: END, cost: [totals("a", 5)] });
  const unnamed = olderRun(s, [totals("a", 6)]);
  olderRun(s, [totals("a", 5)], null);
  olderRun(s, null);
  olderRun(s, [split("a", 5)]);
  olderRun(s, [totals("<synthetic>", 0)]);
  forgetAmounts(dbPath);
  expect(s.prices.unsplitUsages()).toEqual([
    { of: "run", id: named, host: "host-b", hostSessionId: "s1", startedAt: START, endedAt: END, cost: [totals("a", 5)] },
    { of: "run", id: unnamed, host: "host-b", hostSessionId: null, startedAt: START, endedAt: END, cost: [totals("a", 6)] },
    { of: "session", id: session, host: "host-b", hostSessionId: "s1", startedAt: expect.any(String), endedAt: expect.any(String), cost: [totals("a", 7)] },
  ]);
});

test("a split found is written with its amount in one event of tmb's, and the totals stay", () => {
  const s = open();
  const id = olderRun(s, [totals("<synthetic>", 0), totals("a", 5)]);
  forgetAmounts(dbPath);
  const waiting = s.prices.unsplitUsages();
  expect(s.prices.settleSplits(waiting, new Map([[id, [split("a", 5)]]]))).toBe(1);
  expect(s.getRun(id)).toMatchObject({ cost: [totals("<synthetic>", 0), split("a", 5)], amount: { lines: [], missing: [{ model: "a", day: "2026-12-10" }] } });
  expect(s.history(id)).toHaveLength(2);
  expect(s.history(id)[1]).toMatchObject({ actor: { kind: "tmb", source: "lifecycle" }, data: { cost: expect.any(Array), amount: expect.any(Object) } });
  expect(s.prices.usedModels()).toEqual(["a"]);
  const before = stored(id);
  s.rebuildProjections();
  expect(stored(id)).toEqual(before);
});

test("no split, or parts that do not add up to the totals, keeps the cost and says not_split; neither waits again", () => {
  const s = open();
  const none = olderRun(s, [totals("a", 5)]);
  const wrong = olderRun(s, [totals("a", 5)]);
  const partly = olderRun(s, [totals("a", 5), totals("b", 5)]);
  forgetAmounts(dbPath);
  const before = [none, wrong, partly].map((id) => stored(id).cost);
  expect(s.prices.settleSplits(s.prices.unsplitUsages(), new Map([[wrong, [split("a", 6)]], [partly, [split("b", 5)]]]))).toBe(0);
  expect([none, wrong, partly].map((id) => stored(id).cost)).toEqual(before);
  expect(s.getRun(none)!.amount).toEqual({ lines: [], missing: [{ model: "a", why: "not_split" }] });
  expect(s.getRun(wrong)!.amount).toEqual(s.getRun(none)!.amount);
  expect(s.getRun(partly)!.amount!.missing.map(({ why }) => why)).toEqual(["not_split", "not_split"]);
  s.prices.noteSplitSearch();
  expect(s.prices.unsplitUsages()).toEqual([]);
});

test("a search with a higher number takes what is still not split once more, and writes an event only for a split it finds", () => {
  const s = open();
  const [found, lost] = [olderRun(s, [totals("a", 5)]), olderRun(s, [totals("a", 6)])];
  const done = olderRun(s, [split("a", 7)]);
  s.prices.noteSplitSearch();
  expect(s.prices.unsplitUsages()).toEqual([]);
  storeSearch(0);
  expect(s.prices.unsplitUsages().map(({ id }) => id)).toEqual([found, lost]);
  expect(s.prices.splitUsages().map(({ id }) => id)).toEqual([done]);
  expect(s.prices.settleSplits(s.prices.unsplitUsages(), new Map([[found, [split("a", 5)]]]))).toBe(1);
  expect([found, lost].map((id) => s.history(id).length)).toEqual([2, 1]);
  s.prices.noteSplitSearch();
  expect(s.prices.unsplitUsages()).toEqual([]);
  // A newer build's number stays.
  storeSearch(99);
  s.prices.noteSplitSearch();
  expect(peek((db) => db.query("SELECT value FROM meta WHERE key = 'split_search'").get())).toEqual({ value: "99" });
});

test("the plugin's flat cost gets its parts and keeps its other fields", () => {
  const s = open();
  const flat = { tokens_in: 5, tokens_out: 0, model: "a", effort: "low", tool_uses: 3, duration_ms: 9 };
  const id = olderRun(s, flat);
  forgetAmounts(dbPath);
  expect(s.prices.settleSplits(s.prices.unsplitUsages(), new Map([[id, [split("a", 5)]]]))).toBe(1);
  expect(JSON.parse(stored(id).cost)).toEqual({ ...flat, parts: split("a", 5).parts });
  expect(s.getRun(id)!.cost).toEqual([split("a", 5)]);
});

test("a run written since it was read is left alone", () => {
  const s = open();
  const id = olderRun(s, [totals("a", 5)]);
  forgetAmounts(dbPath);
  const waiting = s.prices.unsplitUsages();
  s.setRunCost(WORKER, id, [totals("a", 9)]);
  forgetAmounts(dbPath);
  expect(s.prices.settleSplits(waiting, new Map([[id, [split("a", 5)]]]))).toBe(0);
  expect(s.getRun(id)).toMatchObject({ cost: [totals("a", 9)], amount: null });
});
