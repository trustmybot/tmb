// A person accepts a page by starting the workflow by hand (--accept); the same page read the next day without
// --accept must then change nothing and not be refused again (trustmybot/tmb#840).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { main, type Io } from "../../../../scripts/price-list/index.ts";
import { parseFile } from "../../../../scripts/price-list/file.ts";
import { GOOGLE_PRICING, OPENAI_PRICING, SAVED_PAGES } from "./fixtures.ts";

setDefaultTimeout(30_000);

const OPENAI = "https://developers.openai.com/api/docs/pricing.md";
const GOOGLE = "https://aistudio.google.com/docs/pricing.md";

const DAY_1 = "2026-12-21T17:17:00.000Z";
const DAY_2 = "2026-12-22T17:17:00.000Z";
const DAY_3 = "2026-12-23T17:17:00.000Z";

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "price-list-accept-"));
  const file = path.join(dir, "prices.json");
  const err: string[] = [];
  const io = (over: Record<string, string>, time: string): Io => ({
    fetchText: async (url) => over[url] ?? SAVED_PAGES[url]!,
    fetchArchived: async (url) => {
      throw new Error(`the daily read asked the archive for ${url}`);
    },
    now: () => new Date(time),
    out: () => {},
    err: (l) => err.push(l),
  });
  return { file, err, io, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const pricesOf = (file: string) => parseFile(readFileSync(file, "utf8"), file).prices;

const gutted = OPENAI_PRICING.split("\n").filter((l) => !l.startsWith("| gpt-6.2-sol") && !l.startsWith("| gpt-4.1 ") && !l.startsWith("| gpt-5.5 ")).join("\n");
const repriced = OPENAI_PRICING.replace(/\$(\d+\.\d+)/g, (_, n: string) => `$${(Number(n) * 1.5).toFixed(3)}`);
const caches = GOOGLE_PRICING.replace("$0.20   \nImplicit caching only (explicit caching is not supported).", "$0.20 per 1M tokens");

const refused: [string, string, string][] = [
  ["gone", OPENAI, gutted],
  ["changed", OPENAI, repriced],
  ["10x now", OPENAI, OPENAI_PRICING.replace("| gpt-4.1 | $2.00 |", "| gpt-4.1 | $25.00 |")],
  ["10x dated", GOOGLE, GOOGLE_PRICING.replace("$1.50 starting January 1, 2027.", "$15.00 starting January 1, 2027.")],
  ["still on the page: caching cell", GOOGLE, caches],
  ["still on the page: label", GOOGLE, GOOGLE_PRICING.replace("Context caching price", "Cached input price")],
  ["still on the page: header", GOOGLE, GOOGLE_PRICING.replace("Paid Tier, per 1M tokens in USD", "Paid Tier, per million tokens")],
];

describe("a page a person accepted", () => {
  for (const [rule, url, page] of refused) {
    test(`${rule}: read again the next day without --accept it exits 0 and adds no row`, async () => {
      const t = setup();
      await main([t.file], t.io({}, DAY_1));
      expect(await main([t.file], t.io({ [url]: page }, DAY_2))).toBe(1);
      expect(t.err.join("\n")).toMatch(/refused/);
      t.err.length = 0;
      expect(await main([t.file, "--accept", url === OPENAI ? "openai" : "google"], t.io({ [url]: page }, DAY_2))).toBe(0);
      const accepted = pricesOf(t.file);
      expect(await main([t.file], t.io({ [url]: page }, DAY_3))).toBe(0);
      expect(t.err).toEqual([]);
      expect(pricesOf(t.file)).toEqual(accepted);
      t.done();
    });
  }

  test("a price that returns at a jump is refused until accepted, then read again without a row", async () => {
    const t = setup();
    const missing = OPENAI_PRICING.split("\n").filter((l) => !l.startsWith("| gpt-4.1 ")).join("\n");
    const back = OPENAI_PRICING.replace("| gpt-4.1 | $2.00 |", "| gpt-4.1 | $25.00 |");
    await main([t.file], t.io({}, DAY_1));
    expect(await main([t.file], t.io({ [OPENAI]: missing }, DAY_2))).toBe(0);
    const ended = pricesOf(t.file);
    expect(await main([t.file], t.io({ [OPENAI]: back }, DAY_3))).toBe(1);
    expect(t.err.join("\n")).toMatch(/openai: refused: 1 prices change by more than 10x .*gpt-4\.1 input 2 -> 25/);
    expect(pricesOf(t.file)).toEqual(ended);
    t.err.length = 0;
    expect(await main([t.file, "--accept", "openai"], t.io({ [OPENAI]: back }, DAY_3))).toBe(0);
    const accepted = pricesOf(t.file);
    expect(accepted.length).toBeGreaterThan(ended.length);
    expect(await main([t.file], t.io({ [OPENAI]: back }, "2026-12-24T17:17:00.000Z"))).toBe(0);
    expect(t.err).toEqual([]);
    expect(pricesOf(t.file)).toEqual(accepted);
    t.done();
  });

  test("a first read that holds a dated price over 10x is followed by a clean second read", async () => {
    const t = setup();
    const wild = GOOGLE_PRICING.replace("$1.50 starting January 1, 2027.", "$15.00 starting January 1, 2027.");
    expect(await main([t.file], t.io({ [GOOGLE]: wild }, DAY_1))).toBe(0);
    const first = pricesOf(t.file);
    expect(await main([t.file], t.io({ [GOOGLE]: wild }, DAY_2))).toBe(0);
    expect(t.err).toEqual([]);
    expect(pricesOf(t.file)).toEqual(first);
    t.done();
  });
});
