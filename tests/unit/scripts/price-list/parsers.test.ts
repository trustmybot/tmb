import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { parseAnthropic } from "../../../../scripts/price-list/anthropic.ts";
import { parseAnthropicHtml } from "../../../../scripts/price-list/anthropic-html.ts";
import { parseEcb } from "../../../../scripts/price-list/ecb.ts";
import { decode, parseCell, parseGoogle } from "../../../../scripts/price-list/google.ts";
import { perMillion } from "../../../../scripts/price-list/amounts.ts";
import { parseOpenAI } from "../../../../scripts/price-list/openai.ts";
import { parseOpenRouter } from "../../../../scripts/price-list/openrouter.ts";
import type { Key, ParsedVendor, Step } from "../../../../scripts/price-list/types.ts";
import { ANTHROPIC_DEPRECATIONS, ANTHROPIC_DEPRECATIONS_NOVEMBER, ANTHROPIC_PRICING, ANTHROPIC_PRICING_HTML, ANTHROPIC_PRICING_NOVEMBER, ECB_FEED, GOOGLE_PRICING, GOOGLE_PRICING_OCTOBER, GOOGLE_PRICING_TEMPLATE, OPENAI_PRICING, OPENROUTER_MODELS, googleTable, googleTemplateTab, openRouterModels } from "./fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** The steps listed for one key; the missing conditions are null. */
function steps(parsed: ParsedVendor, key: Partial<Key> & Pick<Key, "model" | "kind" | "tier">): Step[] | undefined {
  const want = { cache_ttl: null, prompt_over: null, prompt_up_to: null, region: null, ...key };
  return parsed.listed.find((l) => (Object.keys(want) as (keyof Key)[]).every((k) => l.key[k] === want[k]))?.steps;
}
const amount = (parsed: ParsedVendor, key: Partial<Key> & Pick<Key, "model" | "kind" | "tier">): number | undefined => steps(parsed, key)?.[0]?.amount;

describe("anthropic", () => {
  const parsed = parseAnthropic(ANTHROPIC_PRICING, ANTHROPIC_DEPRECATIONS);

  test("a model's id is the one the deprecations page lists, with or without a date", () => {
    expect(amount(parsed, { model: "claude-opus-4-5-20251101", kind: "input", tier: "standard" })).toBe(5);
    expect(amount(parsed, { model: "claude-opus-4-20250514", kind: "output", tier: "standard" })).toBe(75);
    expect(amount(parsed, { model: "claude-opus-5-6", kind: "cache_read", tier: "standard" })).toBe(0.2);
  });

  test("links, notes and availability marks are stripped from names and cells", () => {
    expect(amount(parsed, { model: "claude-mythos-5-2", kind: "input", tier: "standard" })).toBe(8);
    expect(amount(parsed, { model: "claude-mythos-5-2", kind: "cache_read", tier: "standard" })).toBe(0.2);
  });

  test("a prompt-size note sets the limits", () => {
    expect(amount(parsed, { model: "claude-haiku-5-5", kind: "input", tier: "standard", prompt_up_to: 100000 })).toBe(0.1);
    expect(amount(parsed, { model: "claude-haiku-5-5", kind: "input", tier: "standard", prompt_over: 100000 })).toBe(0.5);
  });

  test("a cache price of a fast or batch tier is its input times standard cache over standard input", () => {
    expect(amount(parsed, { model: "claude-opus-5-6", kind: "cache_write", cache_ttl: "5m", tier: "fast" })).toBe(10);
    expect(amount(parsed, { model: "claude-opus-5-6", kind: "cache_read", tier: "fast" })).toBe(0.4);
    expect(amount(parsed, { model: "claude-opus-4-5-20251101", kind: "cache_write", cache_ttl: "1h", tier: "batch" })).toBe(5);
    expect(amount(parsed, { model: "claude-haiku-5-5", kind: "cache_read", tier: "batch", prompt_over: 100000 })).toBe(0.025);
  });

  test("the us region is x1.1 on every row of a model from 4.6 on, and only there", () => {
    expect(amount(parsed, { model: "claude-opus-5-6", kind: "input", tier: "standard", region: "us" })).toBe(4.4);
    expect(amount(parsed, { model: "claude-opus-5-6", kind: "cache_read", tier: "batch", region: "us" })).toBe(0.11);
    expect(amount(parsed, { model: "claude-haiku-5-5", kind: "output", tier: "standard", prompt_over: 100000, region: "us" })).toBe(2.75);
    expect(steps(parsed, { model: "claude-opus-4-5-20251101", kind: "input", tier: "standard", region: "us" })).toBeUndefined();
  });

  test("a model with no id on the deprecations page throws", () => {
    expect(() => parseAnthropic(ANTHROPIC_PRICING, ANTHROPIC_DEPRECATIONS.replace("claude-opus-5-6", "claude-opus-9"))).toThrow(/Claude Opus 5.6.*0 ids/);
  });

  test("a row that names several models gives each of them its prices", () => {
    const november = parseAnthropic(ANTHROPIC_PRICING_NOVEMBER, ANTHROPIC_DEPRECATIONS_NOVEMBER);
    for (const model of ["claude-opus-5", "claude-opus-4-8"]) {
      expect(amount(november, { model, kind: "input", tier: "fast" })).toBe(10);
      expect(amount(november, { model, kind: "output", tier: "fast" })).toBe(50);
      expect(amount(november, { model, kind: "cache_read", tier: "fast", region: "us" })).toBe(1.1);
    }
  });

  test("a row that names a model we cannot resolve beside a known one, or a prompt size for only some of them, throws", () => {
    const withRow = (names: string) => () => parseAnthropic(ANTHROPIC_PRICING_NOVEMBER.replace("Claude Opus 5 / Claude Opus 4.8", names), ANTHROPIC_DEPRECATIONS_NOVEMBER);
    expect(withRow("Claude Opus 5 / Claude Opus 4.9")).toThrow(/Claude Opus 4.9.*0 ids/);
    expect(withRow("Claude Opus 5 / 4.8")).toThrow(/is not "Claude <family> <version>"/);
    expect(withRow("Claude Opus 5 / Claude Opus 4.8 (for prompts over 100,000 tokens)")).toThrow(/cannot tell which models/);
  });

  test("a missing table, an unknown column and a lost residency sentence throw", () => {
    expect(() => parseAnthropic(ANTHROPIC_PRICING.replace("### Fast mode pricing", "### Quick mode"), ANTHROPIC_DEPRECATIONS)).toThrow(/Fast mode pricing/);
    expect(() => parseAnthropic(ANTHROPIC_PRICING.replace("| Output tokens |", "| Output tokens | Surprise |"), ANTHROPIC_DEPRECATIONS)).toThrow(/cells|unknown table shape/);
    expect(() => parseAnthropic(ANTHROPIC_PRICING.replace("Base input tokens", "Input"), ANTHROPIC_DEPRECATIONS)).toThrow(/unknown table shape/);
    expect(() => parseAnthropic(ANTHROPIC_PRICING.replace("incurs a 1.1x multiplier", "is priced the same"), ANTHROPIC_DEPRECATIONS)).toThrow(/data residency/);
    expect(() => parseAnthropic(ANTHROPIC_PRICING.replace("$5 / MTok | $6.25", "five dollars | $6.25"), ANTHROPIC_DEPRECATIONS)).toThrow(/cannot read a price/);
  });
});

describe("anthropic's HTML table", () => {
  const ids = ["claude-opus-5-6", "claude-opus-4-5-20251101", "claude-haiku-5-5"];

  test("a model's name at the start of its cell gives its id, and its row the five standard prices", () => {
    const parsed = parseAnthropicHtml(ANTHROPIC_PRICING_HTML, ids);
    expect(parsed.listed.filter((l) => l.key.model === "claude-opus-5-6").map((l) => [l.key.kind, l.key.cache_ttl, l.steps[0]!.amount])).toEqual([
      ["input", null, 4], ["output", null, 20], ["cache_write", "5m", 5], ["cache_write", "1h", 8], ["cache_read", null, 0.2],
    ]);
    expect(amount(parsed, { model: "claude-opus-4-5-20251101", kind: "output", tier: "standard" })).toBe(25);
    expect(new Set(parsed.listed.map((l) => l.key.tier))).toEqual(new Set(["standard"]));
  });

  test("prices per prompt size are not read, and a model without a known id is left out", () => {
    const parsed = parseAnthropicHtml(ANTHROPIC_PRICING_HTML, ["claude-opus-5-6", "claude-haiku-5-5"]);
    expect(new Set(parsed.listed.map((l) => l.key.model))).toEqual(new Set(["claude-opus-5-6"]));
    expect(parsed.skipped).toEqual([{ model: "Claude Haiku 5.5", reason: "a price for some prompt sizes only" }]);
  });

  test("a comment joins the text around it, and an unclosed tag is no text", () => {
    const parsed = parseAnthropicHtml(ANTHROPIC_PRICING_HTML.replace("<div>$4<", "<div>$<!-- a > b -->4<").replace("$20<!-- -->", "$20<!-- --><b $99"), ids);
    expect(amount(parsed, { model: "claude-opus-5-6", kind: "input", tier: "standard" })).toBe(4);
    expect(amount(parsed, { model: "claude-opus-5-6", kind: "output", tier: "standard" })).toBe(20);
  });

  test("another table first, an unknown name and an unknown price form throw", () => {
    expect(() => parseAnthropicHtml("<html><title>Redirecting</title></html>", ids)).toThrow(/first table is not the model prices/);
    expect(() => parseAnthropicHtml(ANTHROPIC_PRICING_HTML.replace(">5m writes<", ">Writes<"), ids)).toThrow(/first table is not the model prices/);
    expect(() => parseAnthropicHtml(ANTHROPIC_PRICING_HTML.replace(">Claude Opus 5.6<", ">New: Claude Opus 5.6<"), ids)).toThrow(/cannot read the row/);
    expect(() => parseAnthropicHtml(ANTHROPIC_PRICING_HTML.replace("<div>$4<", "<div>$4 until May<"), ids)).toThrow(/cannot read a price/);
  });
});

describe("openai", () => {
  const parsed = parseOpenAI(OPENAI_PRICING);

  test("short and long context columns set prompt_up_to and prompt_over from the sentence's limit", () => {
    expect(amount(parsed, { model: "gpt-6.2-sol", kind: "input", tier: "standard", prompt_up_to: 272000 })).toBe(2);
    expect(amount(parsed, { model: "gpt-6.2-sol", kind: "output", tier: "standard", prompt_over: 272000 })).toBe(15);
    expect(amount(parsed, { model: "gpt-6.2-sol", kind: "cache_write", cache_ttl: "12h", tier: "standard", prompt_over: 272000 })).toBe(10);
  });

  test("the context suffix is stripped from the id and a dash is no row", () => {
    expect(amount(parsed, { model: "gpt-5.5", kind: "cache_read", tier: "standard", prompt_up_to: 272000 })).toBe(0.5);
    expect(steps(parsed, { model: "gpt-5.5", kind: "cache_write", cache_ttl: "30m", tier: "standard", prompt_up_to: 272000 })).toBeUndefined();
    expect(steps(parsed, { model: "gpt-5.5-pro", kind: "input", tier: "standard", prompt_over: 272000 })).toBeUndefined();
    expect(steps(parsed, { model: "gpt-5.2-pro", kind: "cache_read", tier: "standard" })).toBeUndefined();
  });

  test("the plain tables have no limits, in every tier", () => {
    expect(amount(parsed, { model: "gpt-4.1", kind: "input", tier: "standard" })).toBe(2);
    expect(amount(parsed, { model: "gpt-4.1", kind: "cache_read", tier: "fast" })).toBe(0.875);
    expect(amount(parsed, { model: "gpt-4.1", kind: "output", tier: "batch" })).toBe(4);
    expect(amount(parsed, { model: "gpt-5.4-mini", kind: "cache_read", tier: "flex" })).toBe(0.0375);
    expect(amount(parsed, { model: "gpt-6.2-sol", kind: "input", tier: "ultrafast", prompt_up_to: 272000 })).toBe(6);
  });

  test("specialized models read the limits from their names, and embedding and moderation are skipped by name", () => {
    expect(amount(parsed, { model: "gpt-6.2-cyber", kind: "input", tier: "standard", prompt_up_to: 272000 })).toBe(40);
    expect(amount(parsed, { model: "gpt-6.2-cyber", kind: "input", tier: "standard", prompt_over: 272000 })).toBe(80);
    expect(amount(parsed, { model: "gpt-5.3-codex", kind: "output", tier: "fast" })).toBe(28);
    expect(parsed.skipped.map((s) => s.model)).toEqual(["text-embedding-3-small", "omni-moderation-latest"]);
  });

  test("tables after the specialized ones, and the multimodal table, are not read", () => {
    expect(parsed.listed.some((l) => l.key.model === "gpt-image-2" || l.key.model === "Web")).toBe(false);
  });

  const SENTENCE = "use **Short** for requests with up to 272,000 input tokens";
  const OLDER = "Short context: ≤272K input tokens. Long context: >272K input tokens.";

  test("the limit sentence of older copies gives the same keys and prices", () => {
    expect(parseOpenAI(OPENAI_PRICING.replace(SENTENCE, OLDER))).toEqual(parsed);
    expect(parseOpenAI(OPENAI_PRICING.replace(SENTENCE, `${SENTENCE}. ${OLDER}`))).toEqual(parsed);
  });

  test("limits that differ throw", () => {
    expect(() => parseOpenAI(OPENAI_PRICING.replace(SENTENCE, `${SENTENCE}. ${OLDER.replaceAll("272", "200")}`))).toThrow(/different short and long context limits: 272000, 200000/);
    expect(() => parseOpenAI(OPENAI_PRICING.replace(SENTENCE, OLDER.replace(">272K", ">200K")))).toThrow(/different/);
  });

  const table = (model: string, input: string): string => `| Model | Input | Output |\n| --- | --- | --- |\n| ${model} | ${input} | $9.00 |\n`;

  test("a promotion's own table is the price in force, and the list price after it is not read", () => {
    const older = OPENAI_PRICING.replace(/^(#### )?Batch$/m, (label) => `### Ultrafast promotion pricing data\n\n${table("gpt-promoted", "$24.00")}\n### Ultrafast list pricing data\n\n${table("gpt-promoted", "$48.00")}\n${label}`);
    expect(amount(parseOpenAI(older), { model: "gpt-promoted", kind: "input", tier: "ultrafast" })).toBe(24);
  });

  test("the sections older copies have after the flagship tiers are not read as one of those tiers", () => {
    for (const heading of ["Cyber models", "Life sciences models", "Legal model configurations"]) {
      const older = OPENAI_PRICING.replace("Multimodal models", `${heading}\n\n### Standard pricing data\n\n${table("gpt-other", "$5.00")}\nMultimodal models`);
      expect(older).not.toBe(OPENAI_PRICING);
      expect(parseOpenAI(older)).toEqual(parsed);
    }
  });

  test("a missing tier table, an unknown column and the lost limit sentence throw", () => {
    expect(() => parseOpenAI(OPENAI_PRICING.replace("\nFlex\n", "\nSomething\n").replace("#### Flex", "#### Else"))).toThrow(/no flex table/);
    expect(() => parseOpenAI(OPENAI_PRICING.replace("| Model | Input | Output | Cached input |\n| --- | --- | --- | --- |\n| gpt-4.1 | $3.50", "| Model | Input | Output | Cached input | Extra |\n| --- | --- | --- | --- | --- |\n| gpt-4.1 | $3.50"))).toThrow();
    expect(() => parseOpenAI(OPENAI_PRICING.replace("up to 272,000 input tokens", "for short requests"))).toThrow(/272|input tokens/);
    expect(() => parseOpenAI(OPENAI_PRICING.replace("$2.00 | $8.00 | $0.50", "$2.00 | lots | $0.50"))).toThrow(/cannot read a price/);
  });
});

describe("google", () => {
  const parsed = parseGoogle(GOOGLE_PRICING);

  test("the paid column of the standard table, and the tier from the label before a table", () => {
    expect(amount(parsed, { model: "gemini-4-carbon", kind: "input", tier: "standard" })).toBe(4);
    expect(amount(parsed, { model: "gemini-4-carbon", kind: "cache_read", tier: "standard" })).toBe(0.2);
    expect(amount(parsed, { model: "gemini-4-carbon", kind: "input", tier: "batch" })).toBe(2);
    expect(amount(parsed, { model: "gemini-3.1-pro-preview", kind: "input", tier: "flex", prompt_up_to: 200000 })).toBe(1);
  });

  test("the pipe tables of older copies give the same prices and dates as the HTML ones", () => {
    const october = parseGoogle(GOOGLE_PRICING_OCTOBER);
    expect(steps(october, { model: "gemini-3.8-flash", kind: "input", tier: "standard" })).toEqual([{ from: null, amount: 0.75 }, { from: "2027-01-01", amount: 1.5 }]);
    expect(steps(october, { model: "gemini-3.8-flash", kind: "cache_read", tier: "standard" })).toEqual([{ from: null, amount: 0.075 }, { from: "2027-01-01", amount: 0.15 }]);
    expect(steps(october, { model: "gemini-3.8-flash", kind: "output", tier: "batch" })).toEqual([{ from: null, amount: 1.875 }, { from: "2027-01-01", amount: 3.75 }]);
    expect(october.listed.some((l) => l.key.model.startsWith("veo"))).toBe(false);
  });

  describe("the page's template, as archived", () => {
    const template = parseGoogle(GOOGLE_PRICING_TEMPLATE);

    test("dated steps, and the tier from the tab", () => {
      expect(steps(template, { model: "gemini-4-argon", kind: "input", tier: "standard" })).toEqual([{ from: null, amount: 2 }, { from: "2026-12-01", amount: 4 }]);
      expect(steps(template, { model: "gemini-4-argon", kind: "input", tier: "batch" })).toEqual([{ from: null, amount: 1 }]);
      expect(steps(template, { model: "gemini-4-argon", kind: "output", tier: "batch" })).toEqual([{ from: null, amount: 5 }]);
    });

    test("prompt sizes, for every id under the heading", () => {
      for (const model of ["gemini-3.1-pro-preview", "gemini-3.1-pro-preview-customtools"]) {
        expect(amount(template, { model, kind: "input", tier: "priority", prompt_up_to: 200000 })).toBe(2);
        expect(amount(template, { model, kind: "output", tier: "priority", prompt_over: 200000 })).toBe(18);
      }
    });

    test("a table in no tab is standard, and a footnote mark is no part of a price", () => {
      expect(amount(template, { model: "gemini-3.5-live", kind: "input", tier: "standard" })).toBe(3);
      expect(amount(template, { model: "gemini-3.5-live", kind: "output", tier: "standard" })).toBe(12);
    });

    test("nothing else is listed, and a table priced per request is no token price", () => {
      expect(template.listed).toHaveLength(14);
      expect(template.present).toEqual(["gemini-4-argon", "gemini-3.1-pro-preview", "gemini-3.1-pro-preview-customtools", "gemini-3.5-live"]);
      expect(template.skipped).toEqual([]);
    });

    test("a paid table in a form we do not know throws", () => {
      const pipe = "{% table %}\n|   | Paid Tier, per 1M tokens in USD |\n|---|---|\n| Input price | $1.00 |\n{% /table %}";
      const changed: [string, string, RegExp][] = [
        ["  * Not available\n  * *Same", "  * *Same", /form we do not know/],
        ["Paid Tier, per 1M tokens in USD", "Paid Tier (per 1M tokens)", /form we do not know/],
        ["{% tabs %}", `{% tabs %}\n${pipe}`, /form we do not know/],
        ['title="Batch"', 'title="Turbo"', /tab "Turbo"/],
        ["{% /table %}", "", /not closed/],
      ];
      for (const [from, to, error] of changed) {
        expect(GOOGLE_PRICING_TEMPLATE).toContain(from);
        expect(() => parseGoogle(GOOGLE_PRICING_TEMPLATE.replace(from, to))).toThrow(error);
      }
    });

    test("a section with a paid text price but no model id throws", () => {
      const noId = `${GOOGLE_PRICING_TEMPLATE}\n## Gemini Mystery  {% id="mystery" %}\n\n${googleTemplateTab("Standard", [["Input price", "$1.00"], ["Output price", "$1.00"]])}\n`;
      expect(() => parseGoogle(noId)).toThrow('the section "Gemini Mystery" has a paid text price but no model id');
    });
  });

  test("several ids under a heading share its prices", () => {
    expect(amount(parsed, { model: "gemini-3.8-flash-preview", kind: "output", tier: "standard" })).toBe(3.75);
    expect(amount(parsed, { model: "gemini-3.8-flash", kind: "output", tier: "standard" })).toBe(3.75);
  });

  test("a price through a date and another starting on a date is a timeline, and storage prices are ignored", () => {
    expect(steps(parsed, { model: "gemini-3.8-flash", kind: "input", tier: "standard" })).toEqual([{ from: null, amount: 0.75 }, { from: "2027-01-01", amount: 1.5 }]);
    expect(steps(parsed, { model: "gemini-3.8-flash", kind: "cache_read", tier: "standard" })).toEqual([{ from: null, amount: 0.075 }, { from: "2027-01-01", amount: 0.15 }]);
  });

  test("prompts <= and > a size give prompt_up_to and prompt_over; a < in a cell is literal", () => {
    expect(amount(parsed, { model: "gemini-3.1-pro-preview", kind: "input", tier: "standard", prompt_up_to: 200000 })).toBe(2);
    expect(amount(parsed, { model: "gemini-3.1-pro-preview", kind: "output", tier: "standard", prompt_over: 200000 })).toBe(18);
    expect(parseCell("$2.00, prompts &lt;= 200k tokens $4.00, prompts &gt; 200k")?.map((v) => [v.upTo, v.over])).toEqual([[200000, null], [null, 200000]]);
  });

  test("a cell with several kinds of token gives the text price", () => {
    expect(amount(parsed, { model: "gemini-3.5-live", kind: "input", tier: "standard" })).toBe(0.5);
    expect(amount(parsed, { model: "gemini-3.5-live", kind: "output", tier: "standard" })).toBe(2);
    expect(parseCell("$0.25 (text / image / video) $0.50 (audio)")?.[0]?.steps).toEqual([{ from: null, amount: 0.25 }]);
    expect(parseCell("*Same as Standard* $0.20")?.[0]?.steps).toEqual([{ from: null, amount: 0.2 }]);
    expect(parseCell("$0.50 or $0.003/min (audio)")).toBeNull();
    expect(parseCell("Not available")).toBeNull();
  });

  test("a model without a text input and a text output price is skipped and named", () => {
    expect(steps(parsed, { model: "gemini-3.5-transcribe", kind: "output", tier: "standard" })).toBeUndefined();
    expect(parsed.skipped).toEqual([{ model: "gemini-3.5-transcribe (standard)", reason: "no text input price and text output price" }]);
  });

  test("a gemini-4 id with a caching price gets a 5m cache write from the stated date, in every tier but batch", () => {
    expect(steps(parsed, { model: "gemini-4-carbon", kind: "cache_write", cache_ttl: "5m", tier: "standard" })).toEqual([{ from: "2027-01-12", amount: 5 }]);
    expect(steps(parsed, { model: "gemini-4-carbon", kind: "cache_write", cache_ttl: "5m", tier: "batch" })).toBeUndefined();
    expect(steps(parsed, { model: "gemini-3.8-flash", kind: "cache_write", cache_ttl: "5m", tier: "standard" })).toBeUndefined();
  });

  test("present has the id of every model with a section, read or not", () => {
    expect(parsed.present).toEqual(["gemini-4-carbon", "gemini-3.8-flash", "gemini-3.8-flash-preview", "gemini-3.1-pro-preview", "gemini-3.5-live", "gemini-3.5-transcribe"]);
  });

  test("a gemini-4 cache write steps with the input price that steps after its start", () => {
    const stepped = parseGoogle(GOOGLE_PRICING.replace("\n$4.00\n", "\n$4.00 through January 19, 2027.   \n$6.00 starting January 20, 2027.\n"));
    expect(steps(stepped, { model: "gemini-4-carbon", kind: "cache_write", cache_ttl: "5m", tier: "standard" })).toEqual([{ from: "2027-01-12", amount: 5 }, { from: "2027-01-20", amount: 7.5 }]);
  });

  test("a reworded cache-write sentence throws, and a page with no cache-write mention keeps today's behaviour", () => {
    expect(() => parseGoogle(GOOGLE_PRICING.replace("cache writes on all Gemini 4 models cost 1.25x", "writing to the cache on Gemini 4 costs 1.25x, cache writes are priced above"))).toThrow(/cache writes/);
    expect(() => parseGoogle(GOOGLE_PRICING.replace("cost 1.25x your service tier's base input rate", "cost more"))).toThrow(/cache writes/);
    const none = parseGoogle(GOOGLE_PRICING.replace(/^> Starting January 12.*$/m, ""));
    expect(steps(none, { model: "gemini-4-carbon", kind: "cache_write", cache_ttl: "5m", tier: "standard" })).toBeUndefined();
  });

  test("a section with a paid text price but no model id throws; one with no paid price stays a named skip", () => {
    const noId = (price: string) => GOOGLE_PRICING.replace("## Pricing for tools", `## Gemini Mystery {#mystery}\n\n${googleTable([["Input price", price], ["Output price", price]])}\n\n## Pricing for tools`);
    expect(() => parseGoogle(noId("$1.00"))).toThrow(/Gemini Mystery.*no model id/);
    const gemma = parseGoogle(noId("Not available"));
    expect(gemma.skipped).toContainEqual({ model: "Gemini Mystery", reason: "no model id under its heading" });
  });

  test("tables of prices per request, and a cell in an unknown form, do not become token prices", () => {
    expect(parsed.listed.some((l) => l.key.model === "Search")).toBe(false);
    expect(() => parseCell("$2.00, prompts <= 200k tokens")).toThrow(/prompt-size/);
    expect(() => parseCell("$1.00 (text) $2.00 (text)")).toThrow(/which price/);
  });
});

describe("openrouter", () => {
  const parsed = parseOpenRouter(OPENROUTER_MODELS);

  test("USD per token becomes per million, without float noise", () => {
    expect(amount(parsed, { model: "anthropic/claude-opus-5", kind: "input", tier: "standard" })).toBe(5);
    expect(amount(parsed, { model: "anthropic/claude-opus-5", kind: "cache_write", tier: "standard" })).toBe(6.25);
    expect(amount(parsed, { model: "anthropic/claude-opus-5", kind: "cache_write", cache_ttl: "1h", tier: "standard" })).toBe(10);
    expect(amount(parsed, { model: "openai/gpt-6.3-astra", kind: "cache_read", tier: "standard", prompt_up_to: 272000 })).toBe(0.4);
    expect(perMillion("0.0000001", "x")).toBe(0.1);
    expect(perMillion("2.5e-7", "x")).toBe(0.25);
    expect(perMillion("0", "x")).toBe(0);
  });

  test("min_prompt_tokens in an override sets prompt_over, and prompt_up_to on the tier below", () => {
    expect(amount(parsed, { model: "openai/gpt-6.3-astra", kind: "input", tier: "standard", prompt_up_to: 272000 })).toBe(8);
    expect(amount(parsed, { model: "openai/gpt-6.3-astra", kind: "input", tier: "standard", prompt_over: 272000 })).toBe(16);
    expect(amount(parsed, { model: "openai/gpt-6.3-astra", kind: "output", tier: "standard", prompt_over: 272000 })).toBe(60);
  });

  test(":batch gives tier batch and the id is kept exactly", () => {
    expect(amount(parsed, { model: "google/gemini-helium:batch", kind: "input", tier: "batch" })).toBe(0.75);
  });

  test("a model with another override key or a negative price is skipped and named", () => {
    expect(parsed.skipped).toEqual([
      { model: "openrouter/auto", reason: "a negative price" },
      { model: "vendor/timed", reason: "an override sets utc_start" },
    ]);
    expect(parsed.listed.some((l) => l.key.model === "vendor/timed")).toBe(false);
  });

  test("fewer than 100 models, a list that is not JSON and a price that is not a decimal throw", () => {
    expect(() => parseOpenRouter(JSON.stringify({ data: [{ id: "a/b", pricing: { prompt: "1", completion: "1" } }] }))).toThrow(/fewer than the 100/);
    expect(() => parseOpenRouter("<html>")).toThrow(/not JSON/);
    expect(() => parseOpenRouter(openRouterModels([{ id: "a/b", pricing: { prompt: "cheap", completion: "1" } }]))).toThrow(/not a decimal/);
  });
});

describe("ecb", () => {
  test("the date and one rate per currency", () => {
    expect(parseEcb(ECB_FEED("2026-12-19"))).toEqual({ date: "2026-12-19", rates: { USD: 1.05, JPY: 160.5, GBP: 0.84 } });
  });

  test("a feed without a date, without rates or with an unreadable rate throws", () => {
    expect(() => parseEcb("<Cube></Cube>")).toThrow(/no dated/);
    expect(() => parseEcb("<Cube><Cube time='2026-12-19'></Cube></Cube>")).toThrow(/no rates/);
    expect(() => parseEcb(ECB_FEED("2026-12-19", "n/a"))).toThrow(/USD/);
  });
});

describe("a cell with a price through a date", () => {
  test("and no readable price starting a date throws, so it is not half read", () => {
    expect(() => parseCell("$0.75 through December 31, 2026. $1.50 per 1M tokens starting January 1, 2027.")).toThrow(/through/);
    expect(() => parseCell("$0.75 through December 31, 2026.")).toThrow(/through/);
    expect(parseCell("$0.75 through December 31, 2026. $1.50 starting January 1, 2027.")?.[0]?.steps).toEqual([
      { from: null, amount: 0.75 },
      { from: "2027-01-01", amount: 1.5 },
    ]);
  });
});

describe("decoding a cell's HTML entities", () => {
  test("decodes each entity once, so an escaped ampersand before quot; or #39; stays entity text", () => {
    expect(decode("&amp;quot;")).toBe("&quot;");
    expect(decode("&amp;#39;")).toBe("&#39;");
    expect(decode("&amp;lt; &amp;gt; &amp;amp;")).toBe("&lt; &gt; &amp;");
  });

  test("decodes the five entities it knows and leaves other text alone", () => {
    expect(decode("&lt;=200k &gt; &amp; &quot;text&quot; &#39;s")).toBe("<=200k > & \"text\" 's");
    expect(decode("")).toBe("");
    expect(decode("$1.25 & up")).toBe("$1.25 & up");
  });
});
