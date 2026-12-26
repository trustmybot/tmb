// What a run has spent, for a limit tmb keeps itself.
import { expect, setDefaultTimeout, test } from "bun:test";
import { type ModelUsage, type PriceRow, pricesModel, spentOf } from "../../../../src/engine/record/index.ts";

setDefaultTimeout(30_000);

const AT = "2026-12-21T10:00:00.000Z";
const row = (over: Partial<PriceRow>): PriceRow => ({ id: 1, vendor: "openai", model: "m", kind: "input", cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 1, currency: "USD", validFrom: "2026-12-01T00:00:00.000Z", ...over });
const usage = (model: string, over: Partial<ModelUsage> = {}): ModelUsage => {
  const tokens = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  return { model, ...tokens, parts: [{ firstUsedAt: AT, tier: null, region: null, promptOver: null, promptUpTo: null, ...tokens }], ...over };
};

test("takes the dearer end where more than one price may apply, summed over the models", () => {
  const rows = [row({ promptUpTo: 272_000 }), row({ id: 2, promptOver: 272_000, amount: 2 }), row({ id: 3, model: "n", amount: 4 })];
  expect(spentOf([usage("m"), usage("n")], rows, "openai")).toEqual({ usd: 6 });
  expect(spentOf(null, rows, "openai")).toEqual({ usd: 0 });
});

test("names the model whose use has no price, is not split, or is priced in another currency", () => {
  expect(spentOf([usage("m"), usage("x")], [row({})], "openai")).toEqual({ unpriced: "x" });
  expect(spentOf([usage("m", { parts: undefined })], [row({})], "openai")).toEqual({ unpriced: "m" });
  expect(spentOf([usage("m")], [row({ currency: "EUR" })], "openai")).toEqual({ unpriced: "m" });
});

test("a model is priced once its input and its output are, at the provider that serves it", () => {
  const both = [row({}), row({ id: 2, kind: "output", amount: 10 })];
  const priced = (rows: PriceRow[]) => pricesModel("m", rows, "openai", new Date(AT));
  expect(priced(both)).toBe(true);
  expect(priced(both.slice(0, 1))).toBe(false);
  expect(priced(both.map((each) => ({ ...each, vendor: "openrouter" })))).toBe(false);
});
