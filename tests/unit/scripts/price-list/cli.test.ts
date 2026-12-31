import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { main, parseArgs, type Io } from "../../../../scripts/price-list/index.ts";
import { parseFile } from "../../../../scripts/price-list/file.ts";
import { SOURCE_NAMES } from "../../../../scripts/price-list/sources.ts";
import { VENDORS, VENDOR_SOURCES } from "../../../../scripts/price-list/vendors.ts";
import { DEEPINFRA_MODELS, FIREWORKS_PRICING, GROQ_MODELS, TOGETHER_MODELS, cerebrasModel } from "./fixtures.ts";
import { ANTHROPIC_PRICING, DEEPSEEK_PRICING, ECB_FEED, GOOGLE_PRICING, MINIMAX_PRICING, OPENAI_PRICING, OPENROUTER_MODELS, SAVED_PAGES, XAI_PRICING, ZAI_PRICING } from "./fixtures.ts";
import { ALIBABA_PRICING, MISTRAL_LARGE, MISTRAL_LARGE_URL, MOONSHOT_PRICING } from "./fixtures.ts";

setDefaultTimeout(30_000);

function setup(pages: Record<string, string> = SAVED_PAGES, at = "2026-12-21T17:17:00.000Z") {
  const dir = mkdtempSync(path.join(tmpdir(), "price-list-"));
  const file = path.join(dir, "prices.json");
  const out: string[] = [];
  const err: string[] = [];
  const io = (over: Record<string, string | Error> = {}, time = at): Io => ({
    fetchText: async (url) => {
      const page = over[url] ?? pages[url];
      if (page === undefined) throw new Error(`no page for ${url}`);
      if (page instanceof Error) throw page;
      return page;
    },
    fetchArchived: async (url) => {
      throw new Error(`the daily read asked the archive for ${url}`);
    },
    now: () => new Date(time),
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { dir, file, out, err, io, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const rowsOf = (file: string) => parseFile(readFileSync(file, "utf8"), file);

describe("the command line", () => {
  test("arguments", () => {
    expect(parseArgs(["f.json"])).toEqual({ file: "f.json", check: false, accept: new Set() });
    expect(parseArgs(["f.json", "--accept", "ecb", "--accept", "google"])).toEqual({ file: "f.json", check: false, accept: new Set(["ecb", "google"]) });
    expect(parseArgs(["--check", "f.json"])).toEqual({ file: "f.json", check: true, accept: new Set() });
    expect(parseArgs(["f.json", "--history-since", "2026-11-01"])).toEqual({ file: "f.json", check: false, accept: new Set(), historySince: "2026-11-01" });
    for (const bad of [[], ["f.json", "--accept"], ["f.json", "--accept", "meta"], ["--check"], ["a.json", "b.json"], ["f.json", "--force"], ["f.json", "--history-since"], ["f.json", "--history-since", "2026-02-30"], ["f.json", "--history-since", "20261101"], ["f.json", "--history-since", "2026-11-01", "--accept", "openai"], ["--check", "f.json", "--history-since", "2026-11-01"]]) {
      expect(typeof parseArgs(bad)).toBe("string");
    }
  });
});

describe("updating the file", () => {
  test("a missing file starts empty and gets a row per vendor, the vendors' stamps and the rates", async () => {
    const t = setup();
    expect(await main([t.file], t.io())).toBe(0);
    const file = rowsOf(t.file);
    expect(file.prices.length).toBeGreaterThan(100);
    expect(new Set(file.prices.map((r) => r.vendor))).toEqual(new Set(VENDORS));
    expect(Object.keys(file.vendors).sort()).toEqual([...VENDORS].sort());
    expect(file.exchange_rates.days).toEqual([{ date: "2026-12-19", base: "EUR", rates: { USD: 1.05, JPY: 160.5, GBP: 0.84 }, fetched_at: "2026-12-21T17:17:00.000Z" }]);
    expect(t.out.some((l) => /^anthropic: \d+ rows added/.test(l))).toBe(true);
    expect(t.out).toContain("google: skipped gemini-3.5-transcribe (standard): no text input price and text output price");
    expect(readdirSync(t.dir)).toEqual(["prices.json"]);
    t.done();
  });

  test("the file has one row per line", async () => {
    const t = setup();
    await main([t.file], t.io());
    const text = readFileSync(t.file, "utf8");
    const rows = rowsOf(t.file).prices.length;
    expect(text.split("\n").filter((l) => l.startsWith('    {"vendor"')).length).toBe(rows);
    t.done();
  });

  test("a second run with nothing changed adds no row and writes only checked_at and the day stays one", async () => {
    const t = setup();
    await main([t.file], t.io());
    const first = rowsOf(t.file);
    expect(await main([t.file], t.io({}, "2026-12-22T17:17:00.000Z"))).toBe(0);
    const second = rowsOf(t.file);
    expect(second.prices).toEqual(first.prices);
    expect(second.exchange_rates.days).toEqual(first.exchange_rates.days);
    expect(second.vendors.openai?.checked_at).toBe("2026-12-22T17:17:00.000Z");
    expect(second.exchange_rates.checked_at).toBe("2026-12-22T17:17:00.000Z");
    t.done();
  });

  test("a new ECB date is a new day, earlier days stay, and an older date is refused", async () => {
    const t = setup();
    await main([t.file], t.io());
    const feed = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
    expect(await main([t.file], t.io({ [feed]: ECB_FEED("2026-12-22", "1.06") }, "2026-12-22T17:17:00.000Z"))).toBe(0);
    expect(rowsOf(t.file).exchange_rates.days.map((d) => [d.date, d.rates.USD])).toEqual([["2026-12-19", 1.05], ["2026-12-22", 1.06]]);
    expect(await main([t.file], t.io({ [feed]: ECB_FEED("2026-12-20") }, "2026-12-23T17:17:00.000Z"))).toBe(1);
    expect(t.err.join("\n")).toMatch(/ecb: the feed's date 2026-12-20 is older/);
    expect(rowsOf(t.file).exchange_rates.days.length).toBe(2);
    t.done();
  });

  test("a changed price appends a row and keeps the old bytes of every earlier line", async () => {
    const t = setup();
    await main([t.file], t.io());
    const before = readFileSync(t.file, "utf8").split("\n").filter((l) => l.startsWith('    {"vendor"'));
    const cheaper = OPENAI_PRICING.replace("| gpt-4.1 | $2.00 | $8.00 | $0.50 |", "| gpt-4.1 | $1.80 | $8.00 | $0.50 |");
    expect(await main([t.file], t.io({ "https://developers.openai.com/api/docs/pricing.md": cheaper }, "2026-12-22T17:17:00.000Z"))).toBe(0);
    const after = readFileSync(t.file, "utf8").split("\n").filter((l) => l.startsWith('    {"vendor"'));
    expect(after.length).toBe(before.length + 1);
    expect(after.slice(0, before.length).map((l) => l.replace(/,$/, ""))).toEqual(before.map((l) => l.replace(/,$/, "")));
    expect(JSON.parse(after.at(-1)!.replace(/,$/, ""))).toMatchObject({ model: "gpt-4.1", kind: "input", tier: "standard", amount: 1.8 });
    t.done();
  });
});

describe("a source that fails", () => {
  test("one that cannot be read changes nothing for it, says why, exits 1, and the others are written", async () => {
    const t = setup();
    const gone = { "https://developers.openai.com/api/docs/pricing.md": new Error("answered 503") };
    expect(await main([t.file], t.io(gone))).toBe(1);
    expect(t.err).toEqual(["openai: answered 503"]);
    const file = rowsOf(t.file);
    expect(file.prices.some((r) => r.vendor === "openai")).toBe(false);
    expect(file.vendors.openai).toBeUndefined();
    expect(file.prices.some((r) => r.vendor === "anthropic")).toBe(true);
    expect(file.exchange_rates.days.length).toBe(1);
    t.done();
  });

  for (const vendor of VENDORS) {
    test(`${vendor}: a page that is not its price page leaves every other source written`, async () => {
      const t = setup();
      expect(await main([t.file], t.io({ [VENDOR_SOURCES[vendor].url]: "<html>moved</html>" }))).toBe(1);
      expect(t.err).toHaveLength(1);
      expect(t.err[0]).toStartWith(`${vendor}: `);
      const file = rowsOf(t.file);
      expect(new Set(file.prices.map((r) => r.vendor))).toEqual(new Set(VENDORS.filter((name) => name !== vendor)));
      expect(file.exchange_rates.days).toHaveLength(1);
      t.done();
    });
  }

  test("a page whose shape changed throws inside its parser, and its earlier rows and stamp stay", async () => {
    const t = setup();
    await main([t.file], t.io());
    const before = rowsOf(t.file);
    const broken = { "https://platform.claude.com/docs/en/about-claude/pricing.md": ANTHROPIC_PRICING.replace("Base input tokens", "Input") };
    expect(await main([t.file], t.io(broken, "2026-12-22T17:17:00.000Z"))).toBe(1);
    expect(t.err.join("\n")).toMatch(/^anthropic: .*unknown table shape/m);
    const after = rowsOf(t.file);
    expect(after.prices).toEqual(before.prices);
    expect(after.vendors.anthropic).toEqual(before.vendors.anthropic);
    expect(after.vendors.openai?.checked_at).toBe("2026-12-22T17:17:00.000Z");
    t.done();
  });

  test("nothing is written when every source fails, and a file that does not exist stays missing", async () => {
    const t = setup({});
    expect(await main([t.file], t.io())).toBe(1);
    expect(t.err.length).toBe(SOURCE_NAMES.length);
    expect(existsSync(t.file)).toBe(false);
    t.done();
  });

  test("a vendor that loses its models is refused until --accept names it; --accept names only that one", async () => {
    const t = setup();
    await main([t.file], t.io());
    const gutted = OPENAI_PRICING.split("\n").filter((l) => !l.startsWith("| gpt-6.2-sol") && !l.startsWith("| gpt-4.1 ") && !l.startsWith("| gpt-5.5 ")).join("\n");
    const thin = { "https://developers.openai.com/api/docs/pricing.md": gutted, "https://platform.claude.com/docs/en/about-claude/pricing.md": ANTHROPIC_PRICING.split("\n").filter((l) => !l.includes("Opus 5.6 |")).join("\n") };
    const before = rowsOf(t.file).prices.length;
    expect(await main([t.file], t.io(thin, "2026-12-22T17:17:00.000Z"))).toBe(1);
    expect(t.err.join("\n")).toMatch(/openai: refused: .* gone from the page.*--accept openai/);
    expect(t.err.join("\n")).toMatch(/anthropic: refused/);
    expect(rowsOf(t.file).prices.length).toBe(before);
    t.err.length = 0;
    expect(await main([t.file, "--accept", "openai", "--accept", "anthropic"], t.io(thin, "2026-12-22T17:17:00.000Z"))).toBe(0);
    const after = rowsOf(t.file).prices;
    expect(after.length).toBeGreaterThan(before);
    expect(after.slice(before).every((r) => r.amount === null)).toBe(true);
    t.done();
  });

  const GOOGLE_URL = "https://aistudio.google.com/docs/pricing.md";
  const carbonStandardBroken: [string, string][] = [
    ["a reworded caching cell", GOOGLE_PRICING.replace("$0.20   \nImplicit caching only (explicit caching is not supported).", "$0.20 per 1M tokens")],
    ["a renamed caching label", GOOGLE_PRICING.replace("Context caching price", "Cached input price")],
    ["an unknown paid header", GOOGLE_PRICING.replace("Paid Tier, per 1M tokens in USD", "Paid Tier, per million tokens")],
  ];

  for (const [name, page] of carbonStandardBroken) {
    test(`a priced Google model still on the page with ${name} refuses Google and changes nothing; --accept google lets it through`, async () => {
      const t = setup();
      await main([t.file], t.io());
      const before = rowsOf(t.file).prices;
      const rows = before.length;
      expect(await main([t.file], t.io({ [GOOGLE_URL]: page }, "2026-12-22T17:17:00.000Z"))).toBe(1);
      expect(t.err.join("\n")).toMatch(/google: refused: gemini-4-carbon .*\(standard\) is on the page but this read gives it no price.*--accept google/);
      expect(rowsOf(t.file).prices).toEqual(before);
      t.err.length = 0;
      expect(await main([t.file, "--accept", "google"], t.io({ [GOOGLE_URL]: page }, "2026-12-22T17:17:00.000Z"))).toBe(0);
      expect(rowsOf(t.file).prices.length).toBeGreaterThan(rows);
      t.done();
    });
  }

  test("a model whose section is gone from the page still ends its prices, without a refusal", async () => {
    const t = setup();
    await main([t.file], t.io());
    const rows = rowsOf(t.file).prices.length;
    const gone = GOOGLE_PRICING.replace(/## Gemini 3\.5 Flash Live[\s\S]*?(?=## Gemini 3\.5 Transcribe)/, "");
    expect(await main([t.file], t.io({ [GOOGLE_URL]: gone }, "2026-12-22T17:17:00.000Z"))).toBe(0);
    const ended = rowsOf(t.file).prices.slice(rows).filter((r) => r.model === "gemini-3.5-live");
    expect(ended.length).toBeGreaterThan(0);
    expect(ended.every((r) => r.amount === null)).toBe(true);
    t.done();
  });

  test("Alibaba's cached prices that its page no longer states end without --accept, at the share of its prices they had", async () => {
    const ALIBABA_URL = "https://www.alibabacloud.com/help/en/model-studio/model-pricing.md";
    const row = "<tr><td>glm-5.3</td>";
    expect(ALIBABA_PRICING).toContain(row);
    /** The saved page with 112 more models, of which the first ones state a price of cached input. */
    const page = (stating: number): string => {
      const models = Array.from({ length: 112 }, (_, i) => `<tr><td>filler-${i}</td><td>International</td><td>\\$1${i < stating ? " Cache hit input: \\$0.1" : ""}</td><td>\\$2</td></tr>`);
      return ALIBABA_PRICING.replace(row, () => models.join("") + row);
    };
    const t = setup();
    expect(await main([t.file], t.io({ [ALIBABA_URL]: page(35) }))).toBe(0);
    const before = rowsOf(t.file).prices;
    const priced = before.filter((r) => r.vendor === "alibaba");
    expect([priced.filter((r) => r.kind === "cache_read").length, priced.length]).toEqual([37, 287]);
    expect(await main([t.file], t.io({ [ALIBABA_URL]: page(0) }, "2026-12-22T17:17:00.000Z"))).toBe(0);
    expect(t.err).toEqual([]);
    const ended = rowsOf(t.file).prices.slice(before.length);
    expect(ended).toHaveLength(35);
    expect(ended.every((r) => r.vendor === "alibaba" && r.kind === "cache_read" && r.amount === null)).toBe(true);
    t.done();
  });

  test("a price dated later that is more than 10 times the one before it is refused", async () => {
    const t = setup();
    await main([t.file], t.io());
    const before = rowsOf(t.file).prices;
    const wild = GOOGLE_PRICING.replace("$1.50 starting January 1, 2027.", "$15.00 starting January 1, 2027.");
    expect(wild).not.toBe(GOOGLE_PRICING);
    expect(await main([t.file], t.io({ [GOOGLE_URL]: wild }, "2026-12-22T17:17:00.000Z"))).toBe(1);
    expect(t.err.join("\n")).toMatch(/google: refused: .*more than 10x.*gemini-3\.8-flash input 0\.75 -> 15 from 2027-01-01/);
    expect(rowsOf(t.file).prices).toEqual(before);
    t.done();
  });

  test("--accept does not let an unreadable page through", async () => {
    const t = setup();
    const moved = { "https://aistudio.google.com/docs/pricing.md": "<html>moved</html>" };
    expect(await main([t.file, "--accept", "google"], t.io(moved))).toBe(1);
    expect(t.err.join("\n")).toMatch(/^google: no model with a text input/m);
    expect(rowsOf(t.file).prices.some((r) => r.vendor === "google")).toBe(false);
    t.done();
  });
});

describe("OpenRouter prices that jump", () => {
  const MODELS_URL = "https://openrouter.ai/api/v1/models";
  const DAY_2 = "2026-12-22T17:17:00.000Z";
  type Model = { id: string; pricing: Record<string, unknown> };
  /** The saved model list after an edit to its models, by id. */
  const edited = (edit: (models: Map<string, Model>) => void): Record<string, string> => {
    const models = new Map((JSON.parse(OPENROUTER_MODELS) as { data: Model[] }).data.map((m) => [m.id, m]));
    edit(models);
    return { [MODELS_URL]: JSON.stringify({ data: [...models.values()] }) };
  };
  const price = (models: Map<string, Model>, id: string, pricing: Record<string, unknown>) => Object.assign(models.get(id)!.pricing, pricing);
  const openrouterOf = (file: string) => rowsOf(file).prices.filter((r) => r.vendor === "openrouter");

  /** One price of a model with prompt ranges jumps; its other prices change or go, another model changes and one is new. */
  const oneJump = edited((models) => {
    price(models, "openai/gpt-6.3-astra", { prompt: "0.0001", completion: "0.00005" });
    delete models.get("openai/gpt-6.3-astra")!.pricing.input_cache_read;
    price(models, "filler/m1", { prompt: "0.0000015" });
    models.set("vendor/new", { id: "vendor/new", pricing: { prompt: "0.000003" } });
  });

  test("only the model that jumped gets no row, the jump is named and the exit code is 1; --accept writes it", async () => {
    const t = setup();
    await main([t.file], t.io());
    const before = rowsOf(t.file).prices;
    expect(await main([t.file], t.io(oneJump, DAY_2))).toBe(1);
    expect(t.err).toEqual([
      "openrouter: held back openai/gpt-6.3-astra input (standard, prompt up to 272000) 8 -> 100, new on 2026-12-22; nothing is written for this model: check the page, then run with --accept openrouter",
    ]);
    const held = rowsOf(t.file);
    expect(held.prices.slice(before.length).map((r) => [r.vendor, r.model, r.kind, r.amount])).toEqual([
      ["openrouter", "filler/m1", "input", 1.5],
      ["openrouter", "vendor/new", "input", 3],
    ]);
    expect(held.vendors.openrouter?.checked_at).toBe(DAY_2);

    t.err.length = 0;
    expect(await main([t.file, "--accept", "openrouter"], t.io(oneJump, DAY_2))).toBe(0);
    expect(t.err).toEqual([]);
    expect(rowsOf(t.file).prices.slice(held.prices.length).map((r) => [r.model, r.kind, r.amount])).toEqual([
      ["openai/gpt-6.3-astra", "input", 100],
      ["openai/gpt-6.3-astra", "output", 50],
      ["openai/gpt-6.3-astra", "cache_read", null],
    ]);
    t.done();
  });

  test("the run names the jump while it lasts and is clean once the price moves back", async () => {
    const t = setup();
    await main([t.file], t.io());
    const toZero = edited((models) => price(models, "filler/m0", { prompt: "0" }));
    const before = openrouterOf(t.file);
    expect(await main([t.file], t.io(toZero, DAY_2))).toBe(1);
    expect(await main([t.file], t.io(toZero, "2026-12-23T17:17:00.000Z"))).toBe(0);
    expect(t.err.length).toBe(2);
    expect(t.err[1]).toMatch(/held back filler\/m0 input \(standard\) 1 -> 0, known since 2026-12-22;/);
    expect(await main([t.file], t.io({}, "2026-12-24T17:17:00.000Z"))).toBe(0);
    expect(openrouterOf(t.file)).toEqual(before);
    t.done();
  });

  const fillers = (n: number, edit: (models: Map<string, Model>, id: string) => void) =>
    edited((models) => {
      for (let i = 0; i < n; i++) edit(models, `filler/m${i}`);
    });
  const refused: [string, Record<string, string>, RegExp][] = [
    ["more than 1% jumped", fillers(3, (models, id) => price(models, id, { prompt: "0.00002" })), /openrouter: refused: 3 prices change by more than 10x/],
    ["more than 20% gone, a jump among the rest", edited((models) => {
      for (let i = 0; i < 100; i++) delete models.get(`filler/m${i}`)!.pricing.completion;
      price(models, "filler/m0", { prompt: "0.00002" });
    }), /openrouter: refused: 100 of \d+ listed prices are gone/],
    ["more than 50% changed, a jump among them", edited((models) => {
      for (let i = 0; i < 100; i++) price(models, `filler/m${i}`, { prompt: "0.0000015", completion: "0.000003" });
      price(models, "filler/m0", { prompt: "0.00002" });
    }), /openrouter: refused: 200 of \d+ listed prices change/],
  ];
  for (const [name, page, why] of refused) {
    test(`a page with ${name} is refused whole`, async () => {
      const t = setup();
      await main([t.file], t.io());
      const before = rowsOf(t.file);
      expect(await main([t.file], t.io(page, DAY_2))).toBe(1);
      expect(t.err.length).toBe(1);
      expect(t.err[0]).toMatch(why);
      expect(rowsOf(t.file).prices).toEqual(before.prices);
      expect(rowsOf(t.file).vendors.openrouter).toEqual(before.vendors.openrouter);
      t.done();
    });
  }
});

describe("one price that jumps on another vendor's page", () => {
  const jumps: [string, string, string, string][] = [
    ["anthropic", "https://platform.claude.com/docs/en/about-claude/pricing.md", ANTHROPIC_PRICING, ANTHROPIC_PRICING.replace("| Claude Opus 5.6 | $4 / MTok", "| Claude Opus 5.6 | $99 / MTok")],
    ["openai", "https://developers.openai.com/api/docs/pricing.md", OPENAI_PRICING, OPENAI_PRICING.replace("| gpt-4.1 | $2.00 |", "| gpt-4.1 | $25.00 |")],
    ["google", "https://aistudio.google.com/docs/pricing.md", GOOGLE_PRICING, GOOGLE_PRICING.replace("$1.50 starting January 1, 2027.", "$15.00 starting January 1, 2027.")],
    ["deepseek", "https://api-docs.deepseek.com/quick_start/pricing.md", DEEPSEEK_PRICING, DEEPSEEK_PRICING.replace("OFF-PEAK | $0.6 | $1.98", "OFF-PEAK | $0.6 | $19.98")],
    ["cerebras", "https://inference-docs.cerebras.ai/models/openai-oss.md", cerebrasModel("gpt-oss-120b", "0.35", "0.75"), cerebrasModel("gpt-oss-120b", "3.85", "0.75")],
    ["deepinfra", "https://api.deepinfra.com/models/list", DEEPINFRA_MODELS, DEEPINFRA_MODELS.replace("0.00018", "0.0018001")],
    ["fireworks", "https://docs.fireworks.ai/serverless/pricing.md", FIREWORKS_PRICING, FIREWORKS_PRICING.replace("\\$3.00 /", "\\$33.00 /")],
    ["groq", "https://console.groq.com/docs/models.md", GROQ_MODELS, GROQ_MODELS.replace("$0.33 input", "$3.63 input")],
    ["together", "https://docs.together.ai/docs/serverless/models.md", TOGETHER_MODELS, TOGETHER_MODELS.replace("\\$0.006", "\\$0.066")],
    ["minimax", "https://platform.minimax.io/docs/pricing/overview.md", MINIMAX_PRICING, MINIMAX_PRICING.replace("$0.80", "$8.80")],
    ["alibaba", "https://www.alibabacloud.com/help/en/model-studio/model-pricing.md", ALIBABA_PRICING, ALIBABA_PRICING.replace("\\$0.06<", "\\$6.06<")],
    ["mistral", MISTRAL_LARGE_URL, MISTRAL_LARGE, MISTRAL_LARGE.replace("| $0.7 |", "| $7.7 |")],
    ["moonshot", "https://platform.kimi.ai/docs/pricing/chat", MOONSHOT_PRICING, MOONSHOT_PRICING.replace("$15.00", "$155.00").replace("$15.00", "$155.00")],
    ["xai", "https://docs.x.ai/developers/pricing.md", XAI_PRICING, XAI_PRICING.replace("| 500k | $2.00 |", "| 500k | $22.00 |")],
    ["zai", "https://docs.z.ai/guides/overview/pricing.md", ZAI_PRICING, ZAI_PRICING.replace("$1.4 ", "$14.4 ")],
  ];
  for (const [vendor, url, page, jumped] of jumps) {
    test(`${vendor}: the source is refused and gets no row, and every other one is read`, async () => {
      const t = setup();
      await main([t.file], t.io());
      const before = rowsOf(t.file).prices;
      expect(jumped).not.toBe(page);
      expect(await main([t.file], t.io({ [url]: jumped }, "2026-12-22T17:17:00.000Z"))).toBe(1);
      const refusal = `${vendor}: refused: `;
      const err = t.err.join("\n");
      expect(err).toStartWith(refusal);
      expect(err.slice(refusal.length)).toMatch(/^\d+ prices change by more than 10x/);
      expect(rowsOf(t.file).prices).toEqual(before);
      const read = Object.entries(rowsOf(t.file).vendors).filter(([, stamp]) => stamp.checked_at === "2026-12-22T17:17:00.000Z");
      expect(read.map(([name]) => name).sort()).toEqual(VENDORS.filter((name) => name !== vendor).sort());
      t.done();
    });
  }
});

describe("--check", () => {
  test("a file this script wrote passes", async () => {
    const t = setup();
    await main([t.file], t.io());
    t.out.length = 0;
    expect(await main(["--check", t.file], t.io())).toBe(0);
    expect(t.out[0]).toMatch(/price rows, 1 exchange rate days/);
    t.done();
  });

  test("a broken file fails and says what is wrong", async () => {
    const t = setup();
    await main([t.file], t.io());
    const text = readFileSync(t.file, "utf8");
    for (const [bad, expected] of [
      [text.replace('"kind":"input"', '"kind":"inputs"'), /kind is "inputs"/],
      [text.replace('"valid_from":"2026-12-21T17:17:00.000Z"', '"valid_from":"yesterday"'), /valid_from/],
      [text.replace('"schema_version": 1', '"schema_version": 2'), /schema_version/],
      [text.replace("\n    {\"vendor\"", "  {\"vendor\""), /not in the form/],
      ["not json", /not JSON/],
    ] as const) {
      const f = path.join(t.dir, "bad.json");
      writeFileSync(f, bad);
      const t2 = setup();
      expect(await main(["--check", f], t2.io())).toBe(1);
      expect(t2.err.join("\n")).toMatch(expected);
      t2.done();
    }
    expect(await main(["--check", path.join(t.dir, "missing.json")], t.io())).toBe(1);
    t.done();
  });

  test("a file edited by hand is not updated over", async () => {
    const t = setup();
    await main([t.file], t.io());
    writeFileSync(t.file, readFileSync(t.file, "utf8").replace('"vendors": {', '"vendors":   {'));
    expect(await main([t.file], t.io())).toBe(1);
    expect(t.err.join("\n")).toMatch(/not in the form this script writes/);
    t.done();
  });
});
