// The amount of a cost: each part at the price in force when it was used, and the model days that have none.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type AmountLine, amountOf, type MissingAmount, type ModelUsage, type PriceRow, type UsagePart } from "../../../../src/engine/record/index.ts";

setDefaultTimeout(30_000);

const LIMIT = 200_000;
const M = 1_000_000;
const DAY_1 = "2026-12-21T10:00:00.000Z";
const DAY_2 = "2026-12-22T10:00:00.000Z";

const row = (id: number, kind: PriceRow["kind"], amount: number | null, over: Partial<PriceRow> = {}): PriceRow => ({
  id, vendor: "vendor-a", model: "a", kind, cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount, currency: "USD", validFrom: "2026-12-01T00:00:00Z", ...over,
});
const part = (over: Partial<UsagePart>): UsagePart => ({
  firstUsedAt: DAY_1, tier: "standard", region: null, promptOver: null, promptUpTo: null, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...over,
});
function split(model: string, ...parts: UsagePart[]): ModelUsage {
  const sum = (key: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens") => parts.reduce((total, p) => total + p[key], 0);
  return { model, inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), cacheReadTokens: sum("cacheReadTokens"), cacheWriteTokens: sum("cacheWriteTokens"), parts };
}
const line = (low: number, prices: number[], over: Partial<AmountLine> = {}): AmountLine => ({ model: "a", day: "2026-12-21", currency: "USD", low, high: low, prices, ...over });
const priced = (...lines: AmountLine[]) => ({ lines, missing: [] });
const unpriced = (...missing: MissingAmount[]) => ({ lines: [], missing });
const NO_PRICE: MissingAmount = { model: "a", day: "2026-12-21", why: "no_price" };

describe("the price of each part", () => {
  test("two days, two write lifetimes, two tiers and both sides of a prompt limit give one line per model and day", () => {
    const rows = [
      row(1, "input", 3, { promptUpTo: LIMIT }),
      row(2, "input", 6, { promptOver: LIMIT }),
      row(3, "output", 15, { promptUpTo: LIMIT }),
      row(4, "output", 22.5, { promptOver: LIMIT }),
      row(5, "cache_read", 0.3),
      row(6, "cache_write", 3.75, { cacheTtl: "5m" }),
      row(7, "cache_write", 6, { cacheTtl: "1h" }),
      row(8, "input", 30, { tier: "fast" }),
      row(9, "output", 150, { tier: "fast" }),
      row(10, "input", 1, { model: "b" }),
    ];
    const cost = [
      split("b", part({ inputTokens: 500_000 })),
      split(
        "a",
        // 0.3 + 0.15 + 0.03 + (0.15 + 0.12) = 0.75
        part({ promptUpTo: LIMIT, inputTokens: 100_000, outputTokens: 10_000, cacheReadTokens: 100_000, cacheWriteTokens: 60_000, cacheWrites: { "5m": 40_000, "1h": 20_000 } }),
        // 1.8 + 0.225 = 2.025
        part({ promptOver: LIMIT, inputTokens: 300_000, outputTokens: 10_000 }),
        // 0.3 + 0.15 = 0.45
        part({ firstUsedAt: DAY_2, tier: "fast", inputTokens: 10_000, outputTokens: 1_000 }),
      ),
    ];
    expect(amountOf(cost, rows)).toEqual(priced(line(2.775, [1, 2, 3, 4, 5, 6, 7]), line(0.5, [10], { model: "b" }), line(0.45, [8, 9], { day: "2026-12-22" })));
  });

  test("a range that only touches the part's does not fit, and a part of unknown size takes both sides", () => {
    const rows = [row(1, "input", 3, { promptUpTo: LIMIT }), row(2, "input", 6, { promptOver: LIMIT })];
    expect(amountOf([split("a", part({ promptOver: LIMIT, inputTokens: M }))], rows)).toEqual(priced(line(6, [2])));
    expect(amountOf([split("a", part({ promptUpTo: LIMIT, inputTokens: M }))], rows)).toEqual(priced(line(3, [1])));
    expect(amountOf([split("a", part({ promptOver: 100_000, promptUpTo: LIMIT, inputTokens: M }))], rows)).toEqual(priced(line(3, [1])));
    expect(amountOf([split("a", part({ inputTokens: M }))], rows)).toEqual(priced(line(3, [1, 2], { high: 6 })));
  });

  test("an unnamed tier is standard, and another tier or region is never the nearest one", () => {
    const rows = [row(1, "input", 3), row(2, "input", 3.3, { region: "us" })];
    expect(amountOf([split("a", part({ tier: null, inputTokens: M }))], rows)).toEqual(priced(line(3, [1])));
    expect(amountOf([split("a", part({ region: "us", inputTokens: M }))], rows)).toEqual(priced(line(3.3, [2])));
    for (const over of [{ tier: "flex" }, { region: "eu" }]) expect(amountOf([split("a", part({ ...over, inputTokens: M }))], rows)).toEqual(unpriced(NO_PRICE));
  });

  test("usage of the default tier is low at the off-peak price and high at the peak one; a named tier fits only itself", () => {
    const rows = [row(1, "input", 0.15, { tier: "off_peak" }), row(2, "input", 0.3, { tier: "peak" }), row(3, "output", 0.6, { tier: "off_peak" }), row(4, "output", 1.2, { tier: "peak" })];
    for (const tier of [null, "standard"]) expect(amountOf([split("a", part({ tier, inputTokens: M, outputTokens: M }))], rows)).toEqual(priced(line(0.75, [1, 2, 3, 4], { high: 1.5 })));
    expect(amountOf([split("a", part({ tier: "peak", inputTokens: M }))], rows)).toEqual(priced(line(0.3, [2])));
    for (const tier of ["priority", "batch"]) expect(amountOf([split("a", part({ tier, inputTokens: M }))], rows)).toEqual(unpriced(NO_PRICE));
    expect(amountOf([split("a", part({ tier: "off_peak", inputTokens: M }))], [row(1, "input", 3)])).toEqual(unpriced(NO_PRICE));
  });

  test("the order of the parts does not change the figure", () => {
    const parts = [1, 7, 3, 1_234_567, 11, 999_999].map((inputTokens) => part({ inputTokens }));
    const rows = [row(1, "input", 0.01875)];
    // 2_234_588 x 0.01875 / 1,000,000 = 0.041898525
    expect(amountOf([split("a", ...parts)], rows)).toEqual(priced(line(0.041898525, [1])));
    expect(amountOf([split("a", ...parts.toReversed())], rows)).toEqual(amountOf([split("a", ...parts)], rows));
  });

  test("currencies make separate lines, and one count priced in two has no price", () => {
    const rows = [row(1, "input", 3), row(2, "output", 10, { currency: "EUR" })];
    expect(amountOf([split("a", part({ inputTokens: M, outputTokens: M }))], rows)).toEqual(priced(line(10, [2], { currency: "EUR" }), line(3, [1])));
    const mixed = [row(1, "input", 3, { promptUpTo: LIMIT }), row(2, "input", 6, { promptOver: LIMIT, currency: "EUR" })];
    expect(amountOf([split("a", part({ inputTokens: M }))], mixed)).toEqual(unpriced(NO_PRICE));
  });
});

describe("the time of a price", () => {
  const rows = [row(1, "input", 1, { validFrom: "2026-12-21T00:00:00Z" }), row(2, "input", 2, { validFrom: DAY_2 }), row(3, "input", 9, { validFrom: "2026-12-25T00:00:00Z" })];

  test("each part has the price in force at its own time, from the moment it starts", () => {
    const cost = [split("a", part({ inputTokens: M }), part({ firstUsedAt: "2026-12-22T09:59:59.999Z", inputTokens: M }), part({ firstUsedAt: DAY_2, inputTokens: M }))];
    expect(amountOf(cost, rows)).toEqual(priced(line(1, [1]), line(3, [1, 2], { day: "2026-12-22" })));
  });

  test("a part before the model's first price is named as missing, and the day after it keeps its line", () => {
    const cost = [split("a", part({ firstUsedAt: "2026-12-20T23:59:59.999Z", inputTokens: M }), part({ inputTokens: M }))];
    expect(amountOf(cost, rows)).toEqual({ lines: [line(1, [1])], missing: [{ model: "a", day: "2026-12-20", why: "before_first_price" }] });
  });

  test("a day with one part before the first price has no line, though a later part has a price", () => {
    const midday = [row(1, "input", 1, { validFrom: "2026-12-21T12:00:00Z" })];
    const before = part({ inputTokens: M });
    // A part after the first price whose output has none: the earlier part's reason stands, in either order.
    const after = part({ firstUsedAt: "2026-12-21T13:00:00.000Z", inputTokens: M, outputTokens: 1 });
    for (const parts of [[before, after], [after, before]]) expect(amountOf([split("a", ...parts)], midday)).toEqual(unpriced({ ...NO_PRICE, why: "before_first_price" }));
  });

  test("a needed kind whose only price starts later has no price", () => {
    const later = [...rows, row(4, "output", 5, { validFrom: DAY_2 })];
    expect(amountOf([split("a", part({ inputTokens: M, outputTokens: 1 }))], later)).toEqual(unpriced(NO_PRICE));
  });

  test("of two rows from the same moment, the later one in the file holds", () => {
    const corrected = row(5, "input", 4, { validFrom: "2026-12-21T00:00:00.000Z" });
    expect(amountOf([split("a", part({ inputTokens: M }))], [corrected, ...rows])).toEqual(priced(line(4, [5])));
  });
});

describe("cache writes", () => {
  const rows = [row(1, "cache_write", 3.75, { cacheTtl: "5m" }), row(2, "cache_write", 5, { cacheTtl: "30m" }), row(3, "cache_write", 6, { cacheTtl: "1h" })];

  test("of unknown lifetime are low at the cheapest lifetime and high at the dearest", () => {
    expect(amountOf([split("a", part({ cacheWriteTokens: M }))], rows)).toEqual(priced(line(3.75, [1, 3], { high: 6 })));
  });

  test("of known lifetime keep their own price beside the unknown rest", () => {
    // 5m: 0.4 x 3.75 = 1.5; the rest: 0.6 x 3.75 = 2.25 to 0.6 x 6 = 3.6
    expect(amountOf([split("a", part({ cacheWriteTokens: M, cacheWrites: { "5m": 400_000 } }))], rows)).toEqual(priced(line(3.75, [1, 3], { high: 5.1 })));
  });

  test("of a lifetime the model has no row of take the row that states none", () => {
    const cost = [split("a", part({ cacheWriteTokens: M, cacheWrites: { "12h": M } }))];
    expect(amountOf(cost, [...rows, row(4, "cache_write", 7)])).toEqual(priced(line(7, [4])));
    expect(amountOf(cost, rows)).toEqual(unpriced(NO_PRICE));
    expect(amountOf(cost, [row(4, "cache_write", 7), row(5, "cache_write", 8, { cacheTtl: "12h", validFrom: DAY_2 })])).toEqual(priced(line(7, [4])));
  });

  test("of a withdrawn lifetime have no price", () => {
    const withdrawn = [row(1, "cache_write", 7), row(2, "cache_write", 6, { cacheTtl: "1h" }), row(3, "cache_write", null, { cacheTtl: "1h", validFrom: DAY_1 })];
    expect(amountOf([split("a", part({ cacheWriteTokens: M, cacheWrites: { "1h": M } }))], withdrawn)).toEqual(unpriced(NO_PRICE));
  });
});

describe("tokens without an amount", () => {
  const rows = [row(1, "input", 3)];
  const usage = split("a", part({ inputTokens: M }));
  const { parts: _parts, ...whole } = split("b", part({ inputTokens: 1 }));

  test("a cost that is null or empty was not measured", () => {
    for (const cost of [null, []]) expect(amountOf(cost, rows)).toBeNull();
  });

  test("a model that is not split is missing without a day, and the others keep their lines; one with no tokens is passed over", () => {
    expect(amountOf([whole, usage], rows)).toEqual({ lines: [line(3, [1])], missing: [{ model: "b", why: "not_split" }] });
    expect(amountOf([usage, { ...whole, inputTokens: 0 }], rows)).toEqual(priced(line(3, [1])));
  });

  test("a model with no row of its exact id, or with rows of two vendors, has no price on each of its days", () => {
    const twoDays = split("a-1", part({ inputTokens: 1 }), part({ firstUsedAt: DAY_2, inputTokens: 1 }));
    expect(amountOf([usage, twoDays], rows)).toEqual({ lines: [line(3, [1])], missing: [{ ...NO_PRICE, model: "a-1" }, { ...NO_PRICE, model: "a-1", day: "2026-12-22" }] });
    expect(amountOf([usage], [...rows, row(2, "input", 3, { vendor: "vendor-b" })])).toEqual(unpriced(NO_PRICE));
  });

  test("a day with one count that has no price adds no partial line, and other days and models keep theirs", () => {
    const cost = [split("a", part({ inputTokens: M }), part({ tier: "flex", inputTokens: 1 }), part({ firstUsedAt: DAY_2, inputTokens: M })), split("b", part({ inputTokens: M }))];
    expect(amountOf(cost, [...rows, row(2, "input", 1, { model: "b" })])).toEqual({ lines: [line(1, [2], { model: "b" }), line(3, [1], { day: "2026-12-22" })], missing: [NO_PRICE] });
  });

  test("what is missing is in order of day then model, with the models of no day first", () => {
    const later = part({ firstUsedAt: DAY_2, inputTokens: 1 });
    const cost = [split("d", later, part({ inputTokens: 1 })), split("c", later), { ...whole, model: "z" }, whole];
    expect(amountOf(cost, rows)).toEqual(unpriced({ model: "b", why: "not_split" }, { model: "z", why: "not_split" }, { ...NO_PRICE, model: "d" }, { ...NO_PRICE, model: "c", day: "2026-12-22" }, { ...NO_PRICE, model: "d", day: "2026-12-22" }));
  });

  test("a withdrawn price is none from then on, and holds before", () => {
    const withdrawn = [...rows, row(2, "input", null, { validFrom: DAY_2 })];
    expect(amountOf([usage], withdrawn)).toEqual(priced(line(3, [1])));
    expect(amountOf([split("a", part({ firstUsedAt: DAY_2, inputTokens: 1 }))], withdrawn)).toEqual(unpriced({ ...NO_PRICE, day: "2026-12-22" }));
  });
});

describe("the vendor that served the model", () => {
  const M_IN = part({ inputTokens: M });
  const amountAt = (model: string, provider: string | null, rows: PriceRow[]) => amountOf([split(model, M_IN)], rows, provider);
  const none = (model: string) => unpriced({ ...NO_PRICE, model });
  const own = [row(1, "input", 3, { vendor: "anthropic" }), row(2, "input", 4, { vendor: "openai" }), row(3, "input", 5, { vendor: "google" }), row(4, "input", 6, { vendor: "openrouter" })];

  test("prices with its own rows alone, whatever the letter case of the host's word", () => {
    const words: [string, number, number][] = [["anthropic", 3, 1], ["firstParty", 3, 1], ["FIRSTPARTY", 3, 1], ["openai", 4, 2], ["OpenAI", 4, 2], ["google", 5, 3], ["gemini", 5, 3], ["openrouter", 6, 4]];
    for (const [provider, amount, id] of words) expect(amountAt("a", provider, own)).toEqual(priced(line(amount, [id])));
  });

  test("of Alibaba, DeepSeek, MiniMax, Mistral, Moonshot, xAI or Z.ai prices with its own rows alone, never with another vendor's of an equal id", () => {
    const vendors = ["alibaba", "deepseek", "minimax", "mistral", "moonshot", "xai", "zai"];
    const rows = vendors.map((vendor, i) => row(i + 1, "input", i + 1, { vendor }));
    for (const [i, vendor] of vendors.entries()) {
      for (const word of [vendor, vendor.toUpperCase()]) expect(amountAt("a", word, [...rows, ...own.map((r) => ({ ...r, id: r.id + 10 }))])).toEqual(priced(line(i + 1, [i + 1])));
      expect(amountAt("a", vendor, [...rows.filter((r) => r.vendor !== vendor), ...own])).toEqual(none("a"));
      expect(amountAt("a", "openai", rows)).toEqual(none("a"));
    }
  });

  test("of a host of open models prices with its own rows alone, by each word a coding tool has for it", () => {
    const words: [string, string][] = [["cerebras", "cerebras"], ["deepinfra", "deepinfra"], ["fireworks", "fireworks"], ["fireworks-ai", "fireworks"], ["groq", "groq"], ["together", "together"], ["togetherai", "together"]];
    const rows = [...new Set(words.map(([, vendor]) => vendor))].map((vendor, i) => row(i + 1, "input", i + 1, { vendor }));
    for (const [word, vendor] of words) {
      const { id, amount } = rows.find((r) => r.vendor === vendor)!;
      for (const spelled of [word, word.toUpperCase()]) expect(amountAt("a", spelled, rows)).toEqual(priced(line(amount!, [id])));
      expect(amountAt("a", word, rows.filter((r) => r.vendor !== vendor))).toEqual(none("a"));
      expect(amountAt("a", "openrouter", rows)).toEqual(none("a"));
    }
    expect(amountAt("a", null, rows)).toEqual(none("a"));
  });

  test("with no row for the model, or not known, is never replaced by another vendor", () => {
    expect(amountAt("a", "openai", [own[0]!])).toEqual(none("a"));
    for (const provider of ["bedrock", "my-proxy", "constructor", ""]) expect(amountAt("a", provider, [own[0]!])).toEqual(none("a"));
  });

  test("not named keeps the exact id: one vendor's rows price it, two vendors' do not", () => {
    expect(amountAt("a", null, [own[0]!])).toEqual(priced(line(3, [1])));
    expect(amountAt("a", null, own)).toEqual(none("a"));
    expect(amountAt("opus-5-6", null, [row(1, "input", 3, { vendor: "openrouter", model: "anthropic/opus-5.6" })])).toEqual(none("opus-5-6"));
  });

  test("OpenRouter's own spelling of the id fits, after the exact id", () => {
    const routed = (id: number, model: string, amount = 3) => row(id, "input", amount, { vendor: "openrouter", model });
    const spelled = routed(1, "anthropic/opus-5.6");
    expect(amountAt("opus-5-6", "openrouter", [spelled])).toEqual(priced(line(3, [1], { model: "opus-5-6" })));
    expect(amountAt("anthropic/opus-5.6", "openrouter", [spelled])).toEqual(priced(line(3, [1], { model: "anthropic/opus-5.6" })));
    expect(amountAt("opus-5-6", "openrouter", [spelled, routed(2, "opus-5-6", 9)])).toEqual(priced(line(9, [2], { model: "opus-5-6" })));
    expect(amountAt("opus-5-6", "anthropic", [{ ...spelled, vendor: "anthropic" }])).toEqual(none("opus-5-6"));
  });

  test("Google's price of a model prices its name with an effort at the end, also when no provider is named", () => {
    const helium = row(1, "input", 3, { vendor: "google", model: "gemini-helium" });
    for (const provider of ["google", "Gemini", null]) {
      for (const effort of ["low", "medium", "high", "xhigh"]) expect(amountAt(`gemini-helium-${effort}`, provider, [helium])).toEqual(priced(line(3, [1], { model: `gemini-helium-${effort}` })));
      for (const model of ["gemini-helium-minimal", "gemini-helium-lite", "gemini-helium-high-low", "gemini-heliumlow"]) expect(amountAt(model, provider, [helium])).toEqual(none(model));
    }
    for (const provider of ["openai", "openrouter", "bedrock"]) expect(amountAt("gemini-helium-medium", provider, [helium])).toEqual(none("gemini-helium-medium"));
    expect(amountAt("gemini-helium-medium", null, [{ ...helium, vendor: "openrouter" }])).toEqual(none("gemini-helium-medium"));
  });

  test("the exact id wins over the name without its effort, at whichever vendor it is", () => {
    const helium = row(1, "input", 3, { vendor: "google", model: "gemini-helium" });
    const exact = (vendor: string) => row(2, "input", 9, { vendor, model: "gemini-helium-medium" });
    for (const provider of ["google", null]) expect(amountAt("gemini-helium-medium", provider, [helium, exact("google")])).toEqual(priced(line(9, [2], { model: "gemini-helium-medium" })));
    expect(amountAt("gemini-helium-medium", null, [helium, exact("openai")])).toEqual(priced(line(9, [2], { model: "gemini-helium-medium" })));
    expect(amountAt("gemini-helium-medium", "google", [helium, exact("openai")])).toEqual(none("gemini-helium-medium"));
  });

  test("two makers of one name, and a variant the model does not name, have no price at OpenRouter", () => {
    const routed = (id: number, model: string) => row(id, "input", 3, { vendor: "openrouter", model });
    expect(amountAt("x-1", "openrouter", [routed(1, "one/x-1"), routed(2, "two/x.1")])).toEqual(none("x-1"));
    expect(amountAt("x-1", "openrouter", [routed(1, "one/x-1:free")])).toEqual(none("x-1"));
    expect(amountAt("x-1:free", "openrouter", [routed(1, "one/x-1:free"), routed(2, "one/x-1")])).toEqual(priced(line(3, [1], { model: "x-1:free" })));
  });
});
