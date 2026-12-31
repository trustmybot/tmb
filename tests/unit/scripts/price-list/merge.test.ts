import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { rowsToAdd } from "../../../../scripts/price-list/merge.ts";
import { ecbImplausible, vendorImplausible } from "../../../../scripts/price-list/plausibility.ts";
import { Collector, type Row, type Step } from "../../../../scripts/price-list/types.ts";

setDefaultTimeout(30_000);

const DAY1 = "2026-12-21T17:17:00.000Z";
const DAY2 = "2026-12-22T17:17:00.000Z";
const ctx = (now: string) => ({ vendor: "openai" as const, currency: "USD", source: "https://example.test/pricing", now });

/** What a page lists: model name -> steps of its input price. */
function page(listed: Record<string, Step[]>) {
  const out = new Collector();
  for (const [model, steps] of Object.entries(listed)) out.add({ model, kind: "input", tier: "standard" }, steps);
  return out.result();
}
const now = (amount: number): Step[] => [{ from: null, amount }];

/** Reads a page into a file's rows at a time, as the CLI does, and returns the rows after. */
function read(prices: Row[], listed: Record<string, Step[]>, at: string): { prices: Row[]; added: Row[] } {
  const added = rowsToAdd(prices, page(listed), ctx(at));
  return { prices: [...prices, ...added], added };
}

describe("rows are only added", () => {
  test("the first read adds one row per key, with its amount, valid from, basis, fetched at and source", () => {
    const { added } = read([], { "gpt-a": now(2), "gpt-b": now(3) }, DAY1);
    expect(added).toEqual([
      expect.objectContaining({ vendor: "openai", model: "gpt-a", kind: "input", cache_ttl: null, tier: "standard", prompt_over: null, prompt_up_to: null, region: null, amount: 2, currency: "USD", valid_from: DAY1, valid_from_basis: "first_seen", fetched_at: DAY1, source: "https://example.test/pricing" }),
      expect.objectContaining({ model: "gpt-b", amount: 3 }),
    ]);
  });

  test("a second read with no change adds nothing", () => {
    const first = read([], { "gpt-a": now(2) }, DAY1);
    expect(read(first.prices, { "gpt-a": now(2) }, DAY2).added).toEqual([]);
  });

  test("a changed price appends a row and the earlier row stays identical", () => {
    const first = read([], { "gpt-a": now(2) }, DAY1);
    const frozen = JSON.stringify(first.prices);
    const second = read(first.prices, { "gpt-a": now(4) }, DAY2);
    expect(second.added).toEqual([expect.objectContaining({ amount: 4, valid_from: DAY2, valid_from_basis: "first_seen" })]);
    expect(JSON.stringify(second.prices.slice(0, 1))).toBe(JSON.stringify(JSON.parse(frozen)));
  });

  test("a future price appends a published row at its date, once", () => {
    const listed = { "gpt-a": [{ from: null, amount: 2 }, { from: "2027-01-01", amount: 5 }] };
    const first = read([], listed, DAY1);
    expect(first.added.map((r) => [r.amount, r.valid_from, r.valid_from_basis])).toEqual([[2, DAY1, "first_seen"], [5, "2027-01-01T00:00:00.000Z", "published"]]);
    expect(read(first.prices, listed, DAY2).added).toEqual([]);
  });

  test("a future price the page withdraws appends a row that restores the price at that date", () => {
    const first = read([], { "gpt-a": [{ from: null, amount: 2 }, { from: "2027-01-01", amount: 5 }] }, DAY1);
    const second = read(first.prices, { "gpt-a": now(2) }, DAY2);
    expect(second.added).toEqual([expect.objectContaining({ amount: 2, valid_from: "2027-01-01T00:00:00.000Z", valid_from_basis: "first_seen" })]);
    // the later row wins the tie at that date, and a third read agrees
    expect(read(second.prices, { "gpt-a": now(2) }, "2026-12-23T17:17:00.000Z").added).toEqual([]);
  });

  test("a delisted price appends a null row, once, and a relisted one a new row", () => {
    const first = read([], { "gpt-a": now(2), "gpt-b": now(3) }, DAY1);
    const second = read(first.prices, { "gpt-b": now(3) }, DAY2);
    expect(second.added).toEqual([expect.objectContaining({ model: "gpt-a", amount: null, valid_from: DAY2 })]);
    const third = read(second.prices, { "gpt-b": now(3) }, "2026-12-23T17:17:00.000Z");
    expect(third.added).toEqual([]);
    const fourth = read(third.prices, { "gpt-a": now(2), "gpt-b": now(3) }, "2026-12-24T17:17:00.000Z");
    expect(fourth.added).toEqual([expect.objectContaining({ model: "gpt-a", amount: 2 })]);
  });

  test("rows of another vendor are not touched by a read", () => {
    const other = read([], { "gpt-a": now(2) }, DAY1).prices.map((r) => ({ ...r, vendor: "google" as const }));
    expect(rowsToAdd(other, page({}), ctx(DAY2))).toEqual([]);
  });
});

describe("plausibility", () => {
  const listed = (n: number, price = 1): Record<string, Step[]> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}`, now(price)]));
  const base = read([], listed(10), DAY1).prices;

  test("nothing is refused on the first read", () => {
    expect(vendorImplausible([], "openai", page({}), DAY1)).toBeNull();
  });

  test("more than 20% of the listed keys gone is refused, 20% is not", () => {
    expect(vendorImplausible(base, "openai", page(listed(8)), DAY2)).toBeNull();
    expect(vendorImplausible(base, "openai", page(listed(7)), DAY2)).toMatch(/3 of 10 listed prices are gone/);
  });

  test("more than 50% of the keys changing is refused", () => {
    const six = { ...listed(10), ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`m${i}`, now(1.5)])) };
    expect(vendorImplausible(base, "openai", page(six), DAY2)).toMatch(/6 of 10 listed prices change/);
    const five = { ...listed(10), ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`m${i}`, now(1.5)])) };
    expect(vendorImplausible(base, "openai", page(five), DAY2)).toBeNull();
  });

  test("one price changing by more than 10x, or to or from 0, is refused", () => {
    expect(vendorImplausible(base, "openai", page({ ...listed(10), m0: now(11) }), DAY2)).toMatch(/more than 10x/);
    expect(vendorImplausible(base, "openai", page({ ...listed(10), m0: now(0.05) }), DAY2)).toMatch(/more than 10x/);
    expect(vendorImplausible(base, "openai", page({ ...listed(10), m0: now(0) }), DAY2)).toMatch(/to or from 0/);
    expect(vendorImplausible(base, "openai", page({ ...listed(10), m0: now(10) }), DAY2)).toBeNull();
  });

  test("openrouter: jumps in at most 1% of the prices are returned to hold back, more are refused; another vendor's are refused", () => {
    const rows = read([], listed(200), DAY1).prices;
    const openrouter = rows.map((r) => ({ ...r, vendor: "openrouter" as const }));
    const two = page({ ...listed(200), m0: now(11), m1: now(0) });
    expect(vendorImplausible(openrouter, "openrouter", two, DAY2)).toEqual([
      expect.objectContaining({ key: expect.objectContaining({ model: "m0", kind: "input" }), was: 1, is: 11 }),
      expect.objectContaining({ key: expect.objectContaining({ model: "m1", kind: "input" }), was: 1, is: 0 }),
    ]);
    expect(vendorImplausible(openrouter, "openrouter", page({ ...listed(200), m0: now(11), m1: now(0), m2: now(11) }), DAY2)).toMatch(/^3 prices change by more than 10x/);
    expect(vendorImplausible(rows, "openai", two, DAY2)).toMatch(/^2 prices change by more than 10x/);
  });

  describe("a price that returns", () => {
    const DAY3 = "2026-12-23T17:17:00.000Z";
    const without = (n: number, gone: number) => Object.fromEntries(Object.entries(listed(n)).slice(gone));
    /** The rows after a read of n prices at 1 and one that lacks the first of them. */
    const ended = (n: number, gone = 1): Row[] => read(read([], listed(n), DAY1).prices, without(n, gone), DAY2).prices;
    const asOpenrouter = (rows: Row[]) => rows.map((r) => ({ ...r, vendor: "openrouter" as const }));
    const later = (amount: number): Step => ({ from: "2027-01-01", amount });

    test("within the limits is let in, also with an announced later price, and so is a first price", () => {
      for (const steps of [now(1), now(10), now(0.1), [...now(2), later(15)], [later(10)]]) {
        expect(vendorImplausible(ended(10), "openai", page({ ...listed(10), m0: steps }), DAY3)).toBeNull();
      }
      expect(vendorImplausible(ended(10), "openai", page({ ...without(10, 1), fresh: now(500) }), DAY3)).toBeNull();
      expect(vendorImplausible(ended(10), "openai", page({ ...without(10, 1), fresh: [later(500)] }), DAY3)).toBeNull();
    });

    test("at a jump from its last known amount is refused, now or from an announced date", () => {
      expect(vendorImplausible(ended(10), "openai", page({ ...listed(10), m0: now(11) }), DAY3)).toMatch(/^1 prices change .* m0 input 1 -> 11$/);
      expect(vendorImplausible(ended(10), "openai", page({ ...listed(10), m0: now(0) }), DAY3)).toMatch(/m0 input 1 -> 0$/);
      expect(vendorImplausible(ended(10), "openai", page({ ...listed(10), m0: [later(11)] }), DAY3)).toMatch(/m0 input 1 -> 11 from 2027-01-01$/);
    });

    test("at 0 is let in when it was 0 before", () => {
      const free = { ...listed(10), m0: now(0) };
      const rows = read(read([], free, DAY1).prices, without(10, 1), DAY2).prices;
      expect(vendorImplausible(rows, "openai", page(free), DAY3)).toBeNull();
    });

    test("is not compared with an announced amount that was withdrawn before its date", () => {
      const first = read([], { ...listed(10), m0: [...now(1), later(20)] }, DAY1).prices;
      const rows = read(first, without(10, 1), DAY2).prices;
      const after = "2027-01-02T17:17:00.000Z";
      expect(vendorImplausible(rows, "openai", page({ ...listed(10), m0: now(20) }), after)).toMatch(/m0 input 1 -> 20$/);
      expect(vendorImplausible(rows, "openai", page(listed(10)), after)).toBeNull();
    });

    test("counts neither as changed nor as gone", () => {
      // 5 of the 9 in force would be too many; with the returning one in the counts, 5 of 10 would pass
      const five = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`m${i + 1}`, now(1.5)]));
      expect(vendorImplausible(ended(10), "openai", page({ ...listed(10), ...five }), DAY3)).toMatch(/^5 of 9 listed prices change/);
      const four = { ...five, m5: now(1) };
      expect(vendorImplausible(ended(10), "openai", page({ ...listed(10), ...four, m0: now(2) }), DAY3)).toBeNull();
    });

    test("openrouter: a jump is held back and counts toward the 1% of the prices in force", () => {
      const rows = asOpenrouter(ended(201));
      const jump = (model: string) => expect.objectContaining({ key: expect.objectContaining({ model }), was: 1, is: 20 });
      expect(vendorImplausible(rows, "openrouter", page({ ...listed(201), m0: now(20), m1: now(20) }), DAY3)).toEqual([jump("m0"), jump("m1")]);
      expect(vendorImplausible(rows, "openrouter", page({ ...listed(201), m0: now(20), m1: now(20), m2: now(20) }), DAY3)).toMatch(/^3 prices change by more than 10x/);
    });

    test("with no price in force: a jump refuses the page for every vendor, a plausible return does not", () => {
      const rows = ended(200, 200);
      const one = page({ ...listed(200), m0: now(20) });
      expect(vendorImplausible(rows, "openai", one, DAY3)).toMatch(/m0 input 1 -> 20$/);
      expect(vendorImplausible(asOpenrouter(rows), "openrouter", one, DAY3)).toMatch(/m0 input 1 -> 20$/);
      expect(vendorImplausible(asOpenrouter(rows), "openrouter", page(listed(200, 2)), DAY3)).toBeNull();
    });
  });

  test("ecb: currencies gone and a rate changing 10x are refused", () => {
    const day = { date: "2026-12-19", base: "EUR" as const, rates: { USD: 1, JPY: 100, GBP: 0.8, CHF: 0.9, CAD: 1.4 }, fetched_at: DAY1 };
    expect(ecbImplausible(undefined, { date: "2026-12-20", rates: {} })).toBeNull();
    expect(ecbImplausible(day, { date: "2026-12-20", rates: { USD: 1.1, JPY: 101, GBP: 0.8, CHF: 0.9 } })).toBeNull();
    expect(ecbImplausible(day, { date: "2026-12-20", rates: { USD: 1.1, JPY: 101, GBP: 0.8 } })).toMatch(/2 of 5 currencies are gone/);
    expect(ecbImplausible(day, { date: "2026-12-20", rates: { USD: 1, JPY: 1001, GBP: 0.8, CHF: 0.9, CAD: 1.4 } })).toMatch(/JPY/);
  });
});
