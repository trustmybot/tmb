import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { parseAnthropic } from "../../../../scripts/price-list/anthropic.ts";
import { parseAnthropicHtml } from "../../../../scripts/price-list/anthropic-html.ts";
import { parseEcb } from "../../../../scripts/price-list/ecb.ts";
import { decode, parseCell, parseGoogle } from "../../../../scripts/price-list/google.ts";
import { perMillion } from "../../../../scripts/price-list/amounts.ts";
import { parseOpenAI } from "../../../../scripts/price-list/openai.ts";
import { parseOpenRouter } from "../../../../scripts/price-list/openrouter.ts";
import { readCerebras } from "../../../../scripts/price-list/cerebras.ts";
import { parseDeepInfra } from "../../../../scripts/price-list/deepinfra.ts";
import { parseFireworks } from "../../../../scripts/price-list/fireworks.ts";
import { parseArchivedGroq, parseGroq, parseGroqHtml } from "../../../../scripts/price-list/groq.ts";
import { parseTogether } from "../../../../scripts/price-list/together.ts";
import { parseDeepSeek } from "../../../../scripts/price-list/deepseek.ts";
import { parseContextCache } from "../../../../scripts/price-list/alibaba-cache.ts";
import { parseAlibaba } from "../../../../scripts/price-list/alibaba.ts";
import { parseMistral, readMistral } from "../../../../scripts/price-list/mistral.ts";
import { parseMoonshot } from "../../../../scripts/price-list/moonshot.ts";
import { type PriceRow, amountOf } from "../../../../src/engine/record/amounts.ts";
import { CEREBRAS_CATALOG, DEEPINFRA_MODELS, FIREWORKS_MODES, FIREWORKS_ORDER_TWO_TIERS, FIREWORKS_PRICING, FIREWORKS_PRICING_AUGUST, FIREWORKS_SPOT, FIREWORKS_US, GROQ_CACHING, GROQ_MODELS, SAVED_PAGES, TOGETHER_MODELS, cerebrasModel, deepInfraModel, groqHtml } from "./fixtures.ts";
import { ALIBABA_CACHE, ALIBABA_PRICING, MISTRAL_LARGE_URL, MISTRAL_PAGES, MISTRAL_SMALL_URL, MOONSHOT_PRICING, MOONSHOT_PRICING_SEPTEMBER, MOONSHOT_SOURCE, mistralPage, mistralPrices, moonshotPage } from "./fixtures.ts";
import { asMarkdown, elementsOf, htmlToMarkdown, isHtml } from "../../../../scripts/price-list/html.ts";
import { plainCell } from "../../../../scripts/price-list/markdown.ts";
import { parseArchivedMiniMax, parseMiniMax } from "../../../../scripts/price-list/minimax.ts";
import { parseArchivedXai, parseXai } from "../../../../scripts/price-list/xai.ts";
import { parseArchivedZai, parseZai } from "../../../../scripts/price-list/zai.ts";
import type { Key, ParsedVendor, Step } from "../../../../scripts/price-list/types.ts";
import { ANTHROPIC_DEPRECATIONS, ANTHROPIC_DEPRECATIONS_NOVEMBER, ANTHROPIC_PRICING, ANTHROPIC_PRICING_HTML, ANTHROPIC_PRICING_NOVEMBER, ECB_FEED, GOOGLE_PRICING, GOOGLE_PRICING_OCTOBER, GOOGLE_PRICING_TEMPLATE, OPENAI_PRICING, OPENROUTER_MODELS, googleTable, googleTemplateTab, openRouterModels, DEEPSEEK_PRICING, MINIMAX_PRICING, XAI_PRICING, XAI_PRICING_DATA, XAI_PRICING_HTML, ZAI_LAYOUT_REFERENCE, ZAI_PRICING, ZAI_REFERENCE, zaiReference } from "./fixtures.ts";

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

  test("a comment joins the text around it, and an unclosed tag throws", () => {
    const parsed = parseAnthropicHtml(ANTHROPIC_PRICING_HTML.replace("<div>$4<", "<div>$<!-- a > b -->4<"), ids);
    expect(() => parseAnthropicHtml(ANTHROPIC_PRICING_HTML.replace("$20<!-- -->", "$20<!-- --><b $99"), ids)).toThrow(/cannot tell where a tag ends/);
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

const modelsOf = (parsed: ParsedVendor): string[] => [...new Set(parsed.listed.map((l) => l.key.model))];

describe("deepseek", () => {
  const parsed = parseDeepSeek(DEEPSEEK_PRICING);

  test("each price is a row for off-peak and one for peak, under the id without its footnote mark", () => {
    expect(amount(parsed, { model: "deepseek-flash", kind: "input", tier: "off_peak" })).toBe(0.15);
    expect(amount(parsed, { model: "deepseek-flash", kind: "input", tier: "peak" })).toBe(0.3);
    expect(amount(parsed, { model: "deepseek-v4-pro", kind: "cache_read", tier: "off_peak" })).toBe(0.022);
    expect(amount(parsed, { model: "deepseek-v4-pro", kind: "output", tier: "peak" })).toBe(3.96);
    expect(new Set(parsed.listed.map((l) => l.key.tier))).toEqual(new Set(["off_peak", "peak"]));
  });

  test("the old names have the prices of the model the footnote says they are billed as", () => {
    expect(modelsOf(parsed)).toEqual(["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "deepseek-v4-pro"]);
    expect(amount(parsed, { model: "deepseek-v4-flash", kind: "output", tier: "peak" })).toBe(1.2);
    expect(parsed.listed).toHaveLength(4 * 6);
    const reworded = parseDeepSeek(DEEPSEEK_PRICING.replace("retired, their requests are served by the DeepSeek-V4.1-Flash-1214 model and", "retired; their requests are served by DeepSeek-V4.1-Flash-1214 and"));
    expect(reworded.listed).toEqual(parsed.listed);
  });

  test("the page's HTML gives the same prices, with a cell that spans rows or columns in each of them", () => {
    const rows = [["CACHE HIT", 0.003, 0.022, 0.006, 0.044], ["CACHE MISS", 0.15, 0.66, 0.3, 1.32]].map(
      ([kind, flash, pro, peakFlash, peakPro], i) =>
        `<tr>${i === 0 ? '<td rowspan="6">PRICING<sup>(2)</sup></td>' : ""}<td rowspan="2">1M INPUT TOKENS<br>(${kind})</td><td>OFF-PEAK</td><td>$${flash}</td><td>$${pro}</td></tr><tr><td>PEAK</td><td>$${peakFlash}</td><td>$${peakPro}</td></tr>`,
    );
    const html = `<!doctype html><html><nav><h2>On this page</h2></nav><h2 id="d">Model Details<a href="#d">\u200b</a></h2><b><table><tr><td colspan="3">MODEL</td><td>deepseek-flash<sup>(1)</sup></td><td>deepseek-v4-pro</td></tr><tr><td colspan="3">MODEL VERSION</td><td>DeepSeek-V4.1-Flash-1214</td><td>DeepSeek-V4-Pro-0813</td></tr>${rows.join("")}<tr><td rowspan="2">1M OUTPUT TOKENS</td><td>OFF-PEAK</td><td>$0.6</td><td>$1.98</td></tr><tr><td>PEAK</td><td>$1.2</td><td>$3.96</td></tr></table></b><p>(1) The legacy names <code>deepseek-v4-flash</code> and <code>deepseek-v4-flash-vision-exp</code> are still accepted, but the corresponding models have been retired, their requests are served by the DeepSeek-V4.1-Flash-1214 model and billed at the Flash price.</p></html>`;
    expect(parseDeepSeek(asMarkdown(html)).listed).toEqual(parsed.listed);
  });

  test("the old names are left out when the footnote is worded another way, or names a version or a price of no one model", () => {
    for (const [from, to] of [["billed at the Flash price", "billed as before"], ["served by the DeepSeek-V4.1-Flash-1214 model", "served by the DeepSeek-V9 model"], ["the Flash price", "the Pro price"]] as const) {
      const other = parseDeepSeek(DEEPSEEK_PRICING.replace(from, to));
      expect(modelsOf(other)).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
      expect(other.skipped.map((s) => s.model)).toEqual(["legacy names"]);
    }
  });

  test("a changed table throws", () => {
    for (const [from, to, why] of [
      ["## Model Details", "## Models", /"Model Details" is gone/],
      ["| MODEL | MODEL | MODEL |", "| MODEL | MODEL | UNIT |", /unknown table shape/],
      ["deepseek-v4-pro |", "DeepSeek V4 Pro |", /cannot read a model id/],
      ["TOKENS | OFF-PEAK", "TOKENS | NIGHT", /unknown price "1M OUTPUT TOKENS \| NIGHT"/],
      ["(CACHE HIT) | PEAK", "(CACHE WRITE) | PEAK", /unknown price/],
      ["$0.022", "from $0.022", /cannot read a price/],
    ] as const) expect(() => parseDeepSeek(DEEPSEEK_PRICING.replace(from, to))).toThrow(why);
    expect(() => parseDeepSeek(DEEPSEEK_PRICING.replaceAll("PRICING(2)", "COST"))).toThrow(/no cache_read price for off_peak/);
  });
});

describe("xai", () => {
  const parsed = parseXai(XAI_PRICING);

  test("a prompt of exactly 200k tokens has the higher price: up to 199,999 and over 199,999", () => {
    expect(amount(parsed, { model: "grok-4.7", kind: "input", tier: "standard", prompt_up_to: 199_999 })).toBe(2);
    expect(amount(parsed, { model: "grok-4.7", kind: "input", tier: "standard", prompt_over: 199_999 })).toBe(4);
    expect(amount(parsed, { model: "grok-4.20-0309-reasoning", kind: "cache_read", tier: "standard", prompt_over: 199_999 })).toBe(0.4);
    expect(modelsOf(parsed)).toEqual(["grok-4.7", "grok-4.20-0309-reasoning"]);
    expect(parsed.listed.filter((l) => l.key.tier === "standard" && l.key.region === null)).toHaveLength(12);
  });

  const under = { prompt_up_to: 199_999 };
  const over = { prompt_over: 199_999 };

  test("batch, priority and US prices are the product of the stated multiplier, for each kind and prompt size", () => {
    expect(amount(parsed, { model: "grok-4.7", kind: "input", tier: "batch", ...under })).toBe(1.6);
    expect(amount(parsed, { model: "grok-4.7", kind: "cache_read", tier: "batch", ...over })).toBe(0.8);
    expect(amount(parsed, { model: "grok-4.7", kind: "output", tier: "priority", ...over })).toBe(24);
    expect(amount(parsed, { model: "grok-4.20-0309-reasoning", kind: "cache_read", tier: "priority", ...under })).toBe(0.4);
    expect(amount(parsed, { model: "grok-4.7", kind: "cache_read", tier: "standard", region: "us", ...under })).toBe(0.55);
    expect(amount(parsed, { model: "grok-4.7", kind: "output", tier: "standard", region: "us", ...over })).toBe(13.2);
  });

  test("only the models named have a batch or US price, and no two multipliers are combined", () => {
    const having = (tier: Key["tier"], region: Key["region"]) => [...new Set(parsed.listed.filter((l) => l.key.tier === tier && l.key.region === region).map((l) => l.key.model))];
    expect(having("batch", null)).toEqual(["grok-4.7"]);
    expect(having("standard", "us")).toEqual(["grok-4.7"]);
    expect(having("priority", null)).toEqual(["grok-4.7", "grok-4.20-0309-reasoning"]);
    expect([...having("batch", "us"), ...having("priority", "us")]).toEqual([]);
  });

  test("a multiplier stated another way throws", () => {
    for (const [from, to, why] of [
      ["## Batch API pricing", "## Batch", /"Batch API pricing" is gone/],
      ["**20% off standard rates**", "**20%-50% off standard rates**", /which models have a discount/],
      ["- grok-4.6", "- Grok 4.6", /cannot read a model id/],
      ["output tokens, cached tokens", "output tokens", /no longer says/],
      ["**2x** standard rates |", "from 2x |", /cannot read the multiplier/],
      ["The 2x multiplier", "The 3x multiplier", /no longer says/],
      ["Currently `grok-4.7` and `grok-4.6` only", "Selected models", /which models it serves/],
      ["output, and cached input tokens, including", "and output tokens, including", /no longer says/],
    ] as const) expect(() => parseXai(XAI_PRICING.replace(from, to))).toThrow(why);
  });

  test("an archived copy that states a multiplier another way says nothing of those prices, and still gives the others", () => {
    const old = parseArchivedXai(XAI_PRICING.replace("**20% off standard rates**", "**20%-50% off standard rates**"));
    expect(old.listed).toEqual(parsed.listed.filter((l) => l.key.tier !== "batch"));
    const silentOn = (tier: Key["tier"], region: Key["region"]) => old.isSilentOn!({ model: "grok-4.7", kind: "input", cache_ttl: null, tier, prompt_over: null, prompt_up_to: 199_999, region });
    expect([silentOn("batch", null), silentOn("standard", null), silentOn("priority", null), silentOn("standard", "us")]).toEqual([true, false, false, false]);
    expect(() => parseArchivedXai(XAI_PRICING.replace("$0.50", "half"))).toThrow(/cannot read a price/);
  });

  test("the page's HTML gives the same prices from its table, and says nothing of a model it leaves out", () => {
    const html = parseArchivedXai(XAI_PRICING_HTML);
    expect(html.listed).toEqual(parsed.listed.filter((l) => l.key.model === "grok-4.7" && (l.key.tier === "standard" || l.key.tier === "batch") && l.key.region === null).sort((a, b) => Number(b.key.tier === "standard") - Number(a.key.tier === "standard")));
    expect(html.isSilentOn!({ ...html.listed[0]!.key, model: "grok-4.20-0309-reasoning" })).toBe(true);
    expect(html.isSilentOn!(html.listed[0]!.key)).toBe(false);
    expect(() => parseArchivedXai(XAI_PRICING_HTML.replace("<th>Cached</th>", "<th>Cache write</th>"))).toThrow(/unknown table shape/);
  });

  test("the older HTML gives them from the page's data, once per model", () => {
    const old = parseArchivedXai(XAI_PRICING_DATA);
    const sorted = (listed: ParsedVendor["listed"]) => listed.map((l) => JSON.stringify(l)).sort();
    expect(sorted(old.listed)).toEqual(sorted(parsed.listed.filter((l) => l.key.model === "grok-4.20-0309-reasoning" && l.key.tier === "standard" && l.key.region === null)));
    expect(() => parseArchivedXai(XAI_PRICING_DATA.replace("$n12500", "$n12600"))).toThrow(/listed twice with different prices/);
  });

  test("a model without a prompt size has no limit", () => {
    const flat = parseXai(XAI_PRICING.replace(" (< 200k prompt tokens)", "").replace(/\| grok-4\.7 \(≥.*\n/, ""));
    expect(amount(flat, { model: "grok-4.7", kind: "output", tier: "standard" })).toBe(6);
  });

  test("a changed table throws", () => {
    for (const [from, to, why] of [
      ["### Text API Pricing", "### Text", /"Text API Pricing" is gone/],
      ["| Context |", "| Window |", /unknown table shape/],
      ["(< 200k prompt tokens)", "(short prompts)", /cannot read a model id/],
      ["$0.50", "half", /cannot read a price/],
    ] as const) expect(() => parseXai(XAI_PRICING.replace(from, to))).toThrow(why);
  });
});

describe("zai", () => {
  test("an id on a last line without its end may be cut short, so it is not read", () => {
    const cut = ZAI_REFERENCE.slice(0, ZAI_REFERENCE.indexOf("- glm-5.4") + "- glm-5".length);
    expect(() => parseZai(ZAI_PRICING, cut)).toThrow(/lists no model ids/);
  });

  test("a model has the lower-case id the API reference lists; others are skipped with a reason", () => {
    const parsed = parseZai(ZAI_PRICING, ZAI_REFERENCE);
    expect(modelsOf(parsed)).toEqual(["glm-5.4", "glm-5.3-flashx-legal"]);
    expect(amount(parsed, { model: "glm-5.4", kind: "cache_read", tier: "standard" })).toBe(0.26);
    expect(amount(parsed, { model: "glm-5.3-flashx-legal", kind: "output", tier: "standard" })).toBe(1.25);
    expect(parsed.skipped).toContainEqual({ model: "GLM-4.6V", reason: "glm-4.6v is not an id in the API reference" });
    expect(parsed.skipped).toContainEqual({ model: "Web Search", reason: "Built-in Tools are not priced per text token" });
    expect(parsed.skipped.map((s) => s.model)).toContain("GLM-ASR-2512");
  });

  test("the text and vision tables of Other Pricing are read: Free is 0, a dash or a backslash is no price, storage is not read", () => {
    const parsed = parseZai(ZAI_PRICING, zaiReference("glm-4-32b-0414-128k", "glm-4.7-flash", "glm-4.6v", "glm-ocr"));
    const prices = (model: string) => parsed.listed.filter((l) => l.key.model === model).map((l) => [l.key.kind, l.steps[0]!.amount]);
    expect(prices("glm-4-32b-0414-128k")).toEqual([["input", 0.1], ["output", 0.1]]);
    expect(prices("glm-4.7-flash")).toEqual([["input", 0], ["cache_read", 0], ["output", 0]]);
    expect(prices("glm-4.6v")).toEqual([["input", 0.3], ["cache_read", 0.05], ["output", 0.9]]);
    expect(prices("glm-ocr")).toEqual([["input", 0.03], ["output", 0.03]]);
  });

  test("the ids of each page of the reference count, and a struck-through price is not the one in force", () => {
    expect(modelsOf(parseZai(ZAI_PRICING, ZAI_REFERENCE, ZAI_LAYOUT_REFERENCE))).toEqual(["glm-5.4", "glm-5.3-flashx-legal", "glm-ocr"]);
    const promotion = parseZai(ZAI_PRICING.replace("\\$1.4 |", "~~\\$1.4~~ \\$0.7 |"), ZAI_REFERENCE);
    expect(amount(promotion, { model: "glm-5.4", kind: "input", tier: "standard" })).toBe(0.7);
  });

  test("an archived copy is read as HTML, and in the layouts before Other Pricing was folded", () => {
    const table = (rows: string) => `<table><thead><tr><th>Model</th><th>Input</th><th>Cached Input</th><th>Cached Input Storage</th><th>Output</th></tr></thead><tbody>${rows}</tbody></table>`;
    const html = `<!DOCTYPE html><html><h3><span>Text Models</span></h3>${table("<tr><td>GLM-5.4</td><td>$1.4</td><td>$0.26</td><td>Limited-time Free</td><td>$4.4</td></tr>")}<h3>Vision Models</h3>${table("<tr><td>GLM-OCR</td><td>$0.03</td><td>\\</td><td>\\</td><td>$0.03</td></tr>")}</html>`;
    const old = parseArchivedZai(html, ZAI_REFERENCE, ZAI_LAYOUT_REFERENCE);
    expect(old.listed).toEqual(parseZai(ZAI_PRICING, ZAI_REFERENCE, ZAI_LAYOUT_REFERENCE).listed.filter((l) => l.key.model !== "glm-5.3-flashx-legal"));
    expect(() => parseZai(asMarkdown(html), ZAI_REFERENCE)).toThrow(/unknown table under "Vision Models"/);
    const tags = ZAI_PRICING.replace("> [accordion] Other Pricing", '<Accordion title="Other Pricing">').replace(/^> ?/gm, "    ");
    expect(parseArchivedZai(tags, ZAI_LAYOUT_REFERENCE).listed).toHaveLength(2);
  });

  test("a changed page or reference throws", () => {
    for (const [from, to, why] of [
      ["### Latest Models", "### New Models", /unknown table under "New Models"/],
      ["Cached Input Storage", "Storage", /unknown table shape/],
      ["GLM-5.4", "GLM 5.4", /cannot read a model name/],
      ["$1.4 ", "$1.4 / day ", /cannot read a price/],
      ["> ### Vision Models", "> ### Audio Models", /no table under "Other Pricing: Vision Models"/],
    ] as const) expect(() => parseZai(ZAI_PRICING.replace(from, to), ZAI_REFERENCE)).toThrow(why);
    expect(() => parseZai(ZAI_PRICING, "<html>moved</html>")).toThrow(/lists no model ids/);
  });
});

describe("minimax", () => {
  const parsed = parseMiniMax(MINIMAX_PRICING);

  test("official models are standard, and the ones hosted in the US are region us", () => {
    expect(amount(parsed, { model: "MiniMax-M4", kind: "input", tier: "standard" })).toBe(0.8);
    expect(amount(parsed, { model: "MiniMax-M4", kind: "cache_read", tier: "standard", region: "us" })).toBe(0.075);
  });

  test("older models have the price in force, not the struck-through one, per tier and prompt size", () => {
    expect(amount(parsed, { model: "MiniMax-M3", kind: "input", tier: "standard", prompt_up_to: 512_000 })).toBe(0.3);
    expect(amount(parsed, { model: "MiniMax-M3", kind: "output", tier: "standard", prompt_over: 512_000 })).toBe(2.4);
    expect(amount(parsed, { model: "MiniMax-M3", kind: "cache_read", tier: "priority", prompt_up_to: 512_000 })).toBe(0.09);
    expect(parsed.listed).toHaveLength(5 * 3);
  });

  test("a model of another maker is skipped with a reason, and the other sections are not read", () => {
    expect(modelsOf(parsed)).toEqual(["MiniMax-M4", "MiniMax-M3"]);
    expect(parsed.skipped).toEqual([{ model: "DeepSeek-Flash (Peak)", reason: "another maker's model, and the page does not say the id MiniMax's API takes for it" }]);
  });

  test("a changed page throws", () => {
    for (const [from, to, why] of [
      ["## LLM", "## Text", /"LLM" is gone/],
      ["### Official Models", "### Our Models", /unknown table under "Our Models"/],
      ["**Prompt caching Read**", "**Prompt caching Write**", /unknown table shape/],
      ["US Hosting (by partners)", "EU Hosting", /cannot read a model id/],
      ["Permanent 50% off", "50% off until May", /cannot read a model id/],
      ["~~\\$0.60~~ \\$0.30", "~~\\$0.60~~", /cannot read a price/],
      ["[tab] Priority", "[tab] Fast", /unknown table under "Legacy Models: Fast"/],
    ] as const) expect(() => parseMiniMax(MINIMAX_PRICING.replace(from, to))).toThrow(why);
    expect(() => parseMiniMax(MINIMAX_PRICING.replace(/> \[accordion\][\s\S]*?(?=## Video)/, ""))).toThrow(/no table under "Legacy Models: Standard"/);
  });

  describe("an archived copy", () => {
    const table = (...rows: string[]) => ["| Model | Input | Output | Prompt caching Read |", "| :- | :- | :- | :- |", ...rows].join("\n");
    const m3 = (input: string) => `| **MiniMax-M3**<br />≤ 512k input tokens <span className="red">Permanent 50% off</span> | ~~\\$9~~ \\$${input} / M tokens | \\$1.20 / M tokens | \\$0.06 / M tokens |`;
    const flash = "| **MiniMax-M3.1-Flash** | \\$0.15 / M tokens | \\$0.60 / M tokens | \\$0.015 / M tokens |";
    const input = (old: ParsedVendor, tier: Key["tier"]) => amount(old, { model: "MiniMax-M3", kind: "input", tier, prompt_up_to: 512_000 });

    test("in today's layout gives today's prices", () => {
      expect(parseArchivedMiniMax(MINIMAX_PRICING).listed).toEqual(parsed.listed);
    });

    test("a tab sets the tier of its own table only, written as a tag, as a quote or in HTML", () => {
      const asTags = `## LLM\n<Tabs>\n<Tab title="Standard">\n${table(m3("0.30"))}\n</Tab>\n<Tab title="Priority*">\n${table(m3("0.45"))}\n</Tab>\n</Tabs>\n\n${table(flash)}\n`;
      const quoted = `## LLM\n${["Standard|0.30", "Priority\\*|0.45"].map((t) => `[tab] ${t.split("|")[0]}\n\n${table(m3(t.split("|")[1]!))}`.replace(/^/gm, "> ")).join("\n\n")}\n\n${table(flash)}\n`;
      const htmlTable = (row: string) => `<table><tr><th>Model</th><th>Input</th><th>Output</th><th>Prompt caching Read</th></tr><tr>${row}</tr></table>`;
      const cells = (model: string, ...prices: number[]) => `<td>${model}</td>${prices.map((p) => `<td><s>$9</s> $${p} / M tokens</td>`).join("")}`;
      const old = "<strong>MiniMax-M3</strong><br/><span>≤ 512k input tokens</span>";
      const html = `<!DOCTYPE html><html><h2>LLM</h2><div><ul role="tablist"><li id="a" role="tab"><div>Standard</div></li><li id="b" role="tab"><div>Priority*</div></li></ul><div><div role="tabpanel" aria-labelledby="a"><div>${htmlTable(cells(old, 0.3, 1.2, 0.06))}</div></div><div role="tabpanel" aria-labelledby="b">${htmlTable(cells(old, 0.45, 1.2, 0.06))}</div></div></div>${htmlTable(cells("MiniMax-M3.1-Flash", 0.15, 0.6, 0.015))}</html>`;
      for (const page of [asTags, quoted, html]) {
        const copy = parseArchivedMiniMax(page);
        expect([input(copy, "standard"), input(copy, "priority"), amount(copy, { model: "MiniMax-M3.1-Flash", kind: "output", tier: "standard" })]).toEqual([0.3, 0.45, 0.6]);
        expect(copy.listed).toHaveLength(9);
      }
    });

    test("a tab, a unit or a page that is not known throws", () => {
      expect(() => parseArchivedMiniMax(`## LLM\n<Tab title="Turbo">\n${table(m3("0.30"))}\n</Tab>\n`)).toThrow(/unknown tab "Turbo"/);
      expect(() => parseArchivedMiniMax(`## LLM\n${table(flash.replace("0.15 / M tokens", "0.15"))}\n`)).toThrow(/cannot read the unit/);
      expect(() => parseArchivedMiniMax("## LLM\nSee Pay as You Go\n")).toThrow(/no table under "LLM"/);
    });
  });
});

/** A model's prices at one tier and region, by kind and cache lifetime. */
const pricesAt = (parsed: ParsedVendor, model: string, tier: Key["tier"] = "standard", region: Key["region"] = null): Record<string, number> =>
  Object.fromEntries(parsed.listed.filter(({ key }) => key.model === model && key.tier === tier && key.region === region).map(({ key, steps }) => [key.kind + (key.cache_ttl ?? ""), steps[0]!.amount]));

describe("fireworks", () => {
  const read = (pricing = FIREWORKS_PRICING, modes = FIREWORKS_MODES, us = FIREWORKS_US, spot = FIREWORKS_SPOT): ParsedVendor => parseFireworks(pricing, modes, us, spot);
  const parsed = read();
  const KIMI = "accounts/fireworks/models/kimi-k3";
  const US = "accounts/fireworks/routers/kimi-k3-us";

  test("a cell is input, cached input and output, of the id an API call sends, per tier column", () => {
    expect(pricesAt(parsed, KIMI)).toEqual({ input: 3, cache_read: 0.3, output: 15 });
    expect(pricesAt(parsed, KIMI, "priority")).toEqual({ input: 3.75, cache_read: 0.375, output: 18.75 });
    expect(pricesAt(parsed, KIMI, "spot")).toEqual({ input: 1.5, cache_read: 0.15, output: 7.5 });
  });

  test("a Fast, Ultra-fast, Flex or US row is the standard price of the id its own page lists", () => {
    expect(pricesAt(parsed, "accounts/fireworks/routers/kimi-k3-fast")).toEqual({ input: 4.5, cache_read: 0.45, output: 22.5 });
    expect(pricesAt(parsed, "accounts/fireworks/routers/glm-5p3-flash-ultrafast").input).toBe(0.375);
    expect(pricesAt(parsed, "accounts/fireworks/routers/glm-5p3-flash-flex").output).toBe(0.25);
    expect(pricesAt(parsed, US)).toEqual({ input: 4.5, cache_read: 0.45, output: 22.5 });
    expect(pricesAt(parsed, US, "priority").input).toBe(5.625);
    expect(pricesAt(parsed, US, "spot").input).toBe(2.25);
  });

  test("an id that asks for Spot by itself has the Spot price as its standard one", () => {
    expect(pricesAt(parsed, "accounts/fireworks/routers/kimi-k3-spot")).toEqual({ input: 1.5, cache_read: 0.15, output: 7.5 });
    expect(pricesAt(parsed, "accounts/fireworks/models/glm-5p3-flash-spot").input).toBe(0.075);
    expect(pricesAt(parsed, "accounts/fireworks/routers/kimi-k3-us-spot").input).toBe(2.25);
    expect(pricesAt(parsed, "accounts/fireworks/routers/glm-5p3-flash-flex-spot").input).toBe(0.0375);
    expect(pricesAt(parsed, "accounts/fireworks/routers/glm-5p3-flash-flex", "spot")).toEqual({});
  });

  test("a base id has one standard price: the US price of the same id is not listed, and no row has a region", () => {
    expect(parsed.listed.filter(({ key }) => key.model === KIMI && key.kind === "input" && key.tier === "standard")).toHaveLength(1);
    expect(parsed.listed.filter(({ key }) => key.region !== null)).toEqual([]);
  });

  test("a row whose id no page lists is skipped with a reason; other tables are not read", () => {
    expect(parsed.skipped).toEqual([{ model: "DeepSeek V4.1 Flash 1214 Ultra-fast (Preview) (standard)", reason: "Fireworks' pages list no id that ends in deepseek-v4p1-flash-1214-ultrafast" }]);
    expect(modelsOf(parsed).filter((model) => /rune|1214/.test(model))).toEqual([]);
  });

  test("the layout of older copies gives the same keys", () => {
    const august = read(FIREWORKS_PRICING_AUGUST.replace("## Text and vision models\n", `## Text and vision models\n\n${FIREWORKS_ORDER_TWO_TIERS}\n`));
    expect(pricesAt(august, KIMI)).toEqual(pricesAt(parsed, KIMI));
    expect(pricesAt(august, US).input).toBe(3.3);
  });

  test("a page that does not state the order of a cell's prices for each column throws, also when another section states it", () => {
    const elsewhere = `\n## LoRA adapters\n\n${FIREWORKS_ORDER_TWO_TIERS}\n`;
    expect(() => read(FIREWORKS_PRICING_AUGUST + elsewhere)).toThrow(/does not state/);
    for (const [from, to] of [
      ["**input / cached input / output**", "**input / output / cached input**"],
      [", in that order.", "."],
      ["**Standard**, **Priority**, or **Spot** cell", "**Standard** or **Priority** cell"],
    ] as const) {
      expect(FIREWORKS_PRICING).toContain(from);
      expect(() => read(FIREWORKS_PRICING.replace(from, to))).toThrow(/does not state/);
    }
  });

  test("a section that states the order of a cell's prices a second time throws, in the known words or in others", () => {
    const stated = FIREWORKS_ORDER_TWO_TIERS;
    const first = "In each **Standard**, **Priority**, or **Spot** cell, prices are **input / cached input / output** (USD per 1M tokens), in that order.";
    const reversed = "In each **Spot** cell, prices are **output / cached input / input** (USD per 1M tokens), in that order.";
    expect(FIREWORKS_PRICING).toContain(first);
    for (const text of [`${first} ${reversed}`, `${first}\n\n${reversed}`, `${first} ${stated}`, `${first} For Spot, read a cell from right to left.`, `${first} Spot is given in the reverse order.`]) {
      expect(() => read(FIREWORKS_PRICING.replace(first, text))).toThrow(/order of a cell's prices more than once/);
    }
    // One sentence that names some of the columns only, before the one that names the others.
    const twoOrders = `In each **Standard** cell, prices are **output / input**. In each **Priority** or **Spot** cell, prices are **input / cached input / output** (USD per 1M tokens), in that order.`;
    expect(() => read(FIREWORKS_PRICING.replace(first, twoOrders))).toThrow(/does not state/);
  });

  test("a changed page throws", () => {
    for (const [from, to, why] of [
      ["## Text and vision models", "## Models", /"Text and vision models" is gone/],
      ["| Priority |", "| Batch |", /unknown table shape/],
      ["app.fireworks.ai/models/fireworks/kimi-k3", "app.fireworks.ai/kimi-k3", /cannot read a model id/],
      ["\\$3.00 / \\$0.30 / \\$15.00", "\\$3.00 / \\$15.00", /cannot read input, cached input and output/],
      ["\\$3.00 /", "from \\$3.00 /", /cannot read a price/],
      ["Kimi K3 (US)", "Kimi K3 (EU)", /listed twice with different prices/],
    ] as const) expect(() => read(FIREWORKS_PRICING.replace(from, to))).toThrow(why);
    expect(() => read(FIREWORKS_PRICING, "<html>moved</html>")).toThrow(/serverless modes lists no model ids/);
    expect(() => read(FIREWORKS_PRICING, FIREWORKS_MODES, "<html>moved</html>")).toThrow(/US-only models lists no model ids/);
    expect(() => read(FIREWORKS_PRICING, FIREWORKS_MODES, FIREWORKS_US, "<html>moved</html>")).toThrow(/Spot models lists no model ids/);
  });
});

describe("together", () => {
  const parsed = parseTogether(TOGETHER_MODELS);

  test("the chat and vision tables, by API model string; -fast is a model of its own at the standard tier", () => {
    expect(modelsOf(parsed)).toEqual(["deepseek-ai/DeepSeek-V4.1-Flash-1017", "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast", "Prism-ML/Ternary-Bonsai-27B", "Qwen/Qwen3.5-9B", "stepfun-ai/Step-5"]);
    expect(pricesAt(parsed, "deepseek-ai/DeepSeek-V4.1-Flash-1017")).toEqual({ input: 0.3, cache_read: 0.006, output: 1.2 });
    expect(pricesAt(parsed, "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast")).toEqual({ input: 0.6, cache_read: 0.012, output: 2.4 });
    expect(pricesAt(parsed, "stepfun-ai/Step-5")).toEqual({ input: 1, output: 2.7 });
    expect(parsed.listed.every(({ key }) => key.tier === "standard" && key.region === null)).toBe(true);
  });

  test("Free is 0 and a dash is no price", () => {
    expect(pricesAt(parsed, "Prism-ML/Ternary-Bonsai-27B")).toEqual({ input: 0, output: 0 });
    expect(pricesAt(parsed, "Qwen/Qwen3.5-9B")).toEqual({ input: 0.17, output: 0.25 });
  });

  test("a changed page throws", () => {
    for (const [from, to, why] of [
      ["## Chat models", "## Text models", /"Chat models" is gone/],
      ["## Vision models", "## Image models", /"Vision models" is gone/],
      ["Cached input pricing (per 1M tokens)", "Cache pricing", /unknown table shape/],
      ["| stepfun-ai/Step-5 |", "| Step 5 |", /cannot read a model id/],
      ["\\$0.006", "\\$0.006 / hour", /cannot read a price/],
      ["262144 | \\$0.17 | \\$0.25", "262144 | \\$0.18 | \\$0.25", /listed twice with different prices/],
    ] as const) expect(() => parseTogether(TOGETHER_MODELS.replace(from, to))).toThrow(why);
  });
});

describe("groq", () => {
  const parsed = parseGroq(GROQ_MODELS, GROQ_CACHING);

  test("production and preview models under the id of their link", () => {
    expect(modelsOf(parsed)).toEqual(["openai/gpt-oss-120b", "qwen/qwen3.8-27b"]);
    expect(pricesAt(parsed, "openai/gpt-oss-120b")).toEqual({ input: 0.33, cache_read: 0.165, output: 0.71 });
    expect(pricesAt(parsed, "qwen/qwen3.8-27b")).toEqual({ input: 0.8, output: 4 });
  });

  test("a price on request, per hour or per character is skipped with a reason", () => {
    expect(parsed.skipped).toEqual([
      { model: "llama-3.1-8b-instant", reason: "its price is on request" },
      { model: "whisper-large-v3", reason: "priced per hour" },
      { model: "canopylabs/orpheus-v1-english", reason: "priced per character" },
    ]);
  });

  test("a changed page throws, also when the cell's id is not the link's", () => {
    for (const [from, to, why] of [
      ["## [Preview Models](#preview-models)", "## Preview", /is gone/],
      ["PRICE PER 1M TOKENS", "PRICE", /unknown table shape/],
      [")openai/gpt-oss-120b |", ")openai/gpt-oss-120b-v2 |", /cannot read a model id/],
      ["$0.33 input$0.71 output", "$0.33 input", /openai\/gpt-oss-120b: cannot read a price/],
    ] as const) expect(() => parseGroq(GROQ_MODELS.replace(from, to), GROQ_CACHING)).toThrow(why);
  });

  test("cached input is the discounted input price of the models the caching page names, and no other's", () => {
    expect(parsed.listed.filter(({ key }) => key.kind === "cache_read").map(({ key }) => key.model)).toEqual(["openai/gpt-oss-120b"]);
    expect(pricesAt(parseGroq(GROQ_MODELS, GROQ_CACHING.replace("50%", "25%")), "openai/gpt-oss-120b").cache_read).toBe(0.2475);
  });

  test("a caching page in other words throws", () => {
    for (const [from, to, why] of [
      ["There is a 50% discount for cached input tokens.", "Cached input tokens are discounted by up to 50%.", /does not state the discount/],
      ["currently only supported for the following models", "supported for models such as", /which models it covers/],
      ["| Model ID | Model |", "| Model | Name |", /unknown table shape/],
    ] as const) expect(() => parseGroq(GROQ_MODELS, GROQ_CACHING.replace(from, to))).toThrow(why);
  });

  test("an archived copy in either form gives the prices without cached input", () => {
    expect(parseArchivedGroq(GROQ_MODELS)).toEqual({ ...parsed, listed: parsed.listed.filter(({ key }) => key.kind !== "cache_read") });
    expect(parseArchivedGroq(groqHtml("0.15", "0.60"))).toEqual(parseGroqHtml(groqHtml("0.15", "0.60")));
  });

  test("the archived HTML page gives input and output, and no cached price", () => {
    const html = groqHtml("0.15", "0.60");
    const old = parseGroqHtml(html);
    expect(modelsOf(old)).toEqual(["openai/gpt-oss-120b"]);
    expect(pricesAt(old, "openai/gpt-oss-120b")).toEqual({ input: 0.15, output: 0.6 });
    expect(old.skipped.map((s) => s.model)).toEqual(["whisper-large-v3", "llama-3.1-8b-instant", "groq/compound"]);
    for (const [from, to, why] of [
      ["1M TOKENS", "1K TOKENS", /unknown table shape/],
      ['font-mono">openai/gpt-oss-120b', 'font-mono">openai/gpt-oss-20b', /cannot read a model id/],
      ["$0.15", "from $0.15", /cannot read a price/],
      ["<table>", "<div>", /no price per text token/],
    ] as const) expect(() => parseGroqHtml(html.replace(from, to))).toThrow(why);
  });
});

describe("cerebras", () => {
  const CATALOG = "https://inference-docs.cerebras.ai/models/overview.md";
  const CACHING = "https://inference-docs.cerebras.ai/capabilities/prompt-caching.md";
  const OSS = "https://inference-docs.cerebras.ai/models/openai-oss.md";
  const read = (over: Record<string, string> = {}): Promise<ParsedVendor> => readCerebras(async (url) => over[url] ?? SAVED_PAGES[url]!);

  test("each id of the catalog has the price of its own page", async () => {
    const parsed = await read();
    expect(modelsOf(parsed)).toEqual(["inkling-2-small", "gpt-oss-120b"]);
    expect(pricesAt(parsed, "inkling-2-small")).toEqual({ input: 0.19, cache_read: 0.19, output: 1.5 });
    expect(pricesAt(parsed, "gpt-oss-120b")).toEqual({ input: 0.35, cache_read: 0.35, output: 0.75 });
  });

  test("a changed catalog, a page of another id or one without a readable price refuses the whole read", async () => {
    const page = cerebrasModel("gpt-oss-120b", "0.35", "0.75");
    const cases: [Record<string, string>, RegExp][] = [
      [{ [CATALOG]: CEREBRAS_CATALOG.replace("| Model ID |", "| ID |") }, /unknown table shape/],
      [{ [CATALOG]: CEREBRAS_CATALOG.replace("`gpt-oss-120b`", "GPT OSS") }, /cannot read a model id/],
      [{ [CATALOG]: CEREBRAS_CATALOG.replace("https://inference-docs.cerebras.ai/models/openai-oss.md", "https://example.test/models/openai-oss.md") }, /no link to its page/],
      [{ [OSS]: cerebrasModel("gpt-oss-20b", "0.35", "0.75") }, /gpt-oss-120b: its page does not give this id/],
      [{ [OSS]: page.replace("per million tokens", "per thousand tokens") }, /no price in the form we know/],
      [{ [OSS]: page.replace("\\$0.75", "Contact us") }, /cannot read a price/],
      [{ [CACHING]: SAVED_PAGES[CACHING]!.replace("at the standard input token rate", "at a reduced rate") }, /does not state the price of cached input/],
    ];
    for (const [over, why] of cases) await expect(read(over)).rejects.toThrow(why);
  });
});

describe("deepinfra", () => {
  const NOW = new Date("2026-12-25T00:00:00Z");
  const parsed = parseDeepInfra(DEEPINFRA_MODELS, NOW);
  const one = (pricing: Record<string, unknown>, over: Record<string, unknown> = {}): ParsedVendor =>
    parseDeepInfra(JSON.stringify([deepInfraModel("a/kept", { cents_per_input_token: 1e-5, cents_per_output_token: 1e-5 }), deepInfraModel("a/b", { cents_per_input_token: 1e-5, cents_per_output_token: 2e-5, ...pricing }, over)]), NOW);

  test("cents per token become dollars per million; cached input and cache writes are rates of the input price", () => {
    expect(pricesAt(parsed, "zai-org/GLM-5.2")).toEqual({ input: 0.5625, output: 1.8, cache_read: 0.105, cache_write5m: 0.703125, cache_write1h: 1.125 });
  });

  test("a tier multiplies every price", () => {
    expect(pricesAt(parsed, "zai-org/GLM-5.2", "priority")).toEqual({ input: 0.84375, output: 2.7, cache_read: 0.1575, cache_write5m: 1.0546875, cache_write1h: 1.6875 });
    expect(pricesAt(parsed, "zai-org/GLM-5.2", "flex")).toEqual({ input: 0.45, output: 1.44, cache_read: 0.084, cache_write5m: 0.5625, cache_write1h: 0.9 });
    expect(pricesAt(one({}), "a/b", "flex")).toEqual({});
  });

  test("a discount is taken off every price, as the vendor's page shows it", () => {
    expect(pricesAt(parsed, "moonshotai/Kimi-K3.1-Pro")).toEqual({ input: 1.9, output: 9.5, cache_read: 0.19 });
    expect(pricesAt(parsed, "moonshotai/Kimi-K3.1-Pro", "priority")).toEqual({ input: 2.85, output: 14.25, cache_read: 0.285 });
  });

  test("a rate rounded to eight decimals gives the price it was made from", () => {
    const cached = (cents: number, rate: number) => pricesAt(one({ cents_per_input_token: cents, rate_per_input_token_cached: rate }), "a/b").cache_read;
    expect(cached(1.5e-5, 0.13333333)).toBe(0.02);
    expect(cached(0.0001413, 0.0502477)).toBe(0.071);
    expect(cached(3.87e-5, 0.00837209)).toBe(0.00324);
    expect(cached(1e-5, 0)).toBe(0);
  });

  test("a model past its deprecation date, or whose price cannot be read exactly, is skipped; one to be deprecated later is read", () => {
    expect(modelsOf(parsed)).toEqual(["zai-org/GLM-5.2", "moonshotai/Kimi-K3.1-Pro", "microsoft/phi-4"]);
    expect(parsed.skipped).toEqual([
      { model: "Qwen/Qwen3.7-Max", reason: "its prices by prompt size are given in prose only" },
      { model: "Qwen/Qwen3-Max", reason: "deprecated" },
    ]);
    expect(one({ discount_ends_at: "2027-01-01" }).skipped).toEqual([{ model: "a/b", reason: "its pricing sets discount_ends_at, which this reader does not know" }]);
    expect(one({ type: "time" }).skipped).toEqual([{ model: "a/b", reason: "priced by time" }]);
  });

  test("a changed list throws", () => {
    for (const [text, why] of [["<html>", /not JSON/], ["{}", /not a list/], ["[]", /no price per text token/], ["[{}]", /no name or no type/]] as const) expect(() => parseDeepInfra(text, NOW)).toThrow(why);
    expect(() => one({ cents_per_input_token: "1e-5" })).toThrow(/a\/b cents_per_input_token is not a price/);
    expect(() => one({ cents_per_output_token: null })).toThrow(/a\/b cents_per_output_token is missing/);
    expect(() => one({ discount: 20 })).toThrow(/not a fraction/);
    expect(() => one({ rate_per_explicit_cache_write_token: { "2h": 2 } })).toThrow(/unknown cache lifetime "2h"/);
    expect(() => one({}, { deprecated: "soon" })).toThrow(/a\/b deprecated is not/);
  });
});

describe("mistral", () => {
  const readPages = (over: Record<string, string> = {}): Promise<ParsedVendor> => {
    const pages = { ...MISTRAL_PAGES, ...over };
    return readMistral(async (url) => {
      const page = pages[url];
      if (page === undefined) throw new Error(`${url} answered 404`);
      return page;
    });
  };

  test("every id a model's page names gets its dollar prices", async () => {
    const parsed = await readPages();
    expect(modelsOf(parsed)).toEqual(["mistral-large-4", "mistral-large-latest", "mistral-small-2603", "zai-glm-5-4"]);
    for (const model of ["mistral-large-4", "mistral-large-latest"]) {
      expect(amount(parsed, { model, kind: "input", tier: "standard" })).toBe(0.7);
      expect(amount(parsed, { model, kind: "cache_read", tier: "standard" })).toBe(0.07);
      expect(amount(parsed, { model, kind: "output", tier: "standard" })).toBe(2.1);
    }
    expect(amount(parsed, { model: "zai-glm-5-4", kind: "cache_read", tier: "standard" })).toBe(0.18);
    expect(steps(parsed, { model: "mistral-small-2603", kind: "cache_read", tier: "standard" })).toBeUndefined();
  });

  test("a model with no price, no id of the API or no text in and out is skipped with the reason", async () => {
    expect((await readPages()).skipped).toEqual([
      { model: "Mistral 7B", reason: "its page names no id of the API" },
      { model: "Codestral Embed", reason: "not a text model: Text in, Embeddings out" },
      { model: "Mistral Saba", reason: "its page has no price" },
    ]);
  });

  test("an id two pages give different prices is skipped, and one they agree on is kept", () => {
    const page = (name: string, ids: string, input: string) => ({ url: name, text: mistralPage(name, ids, mistralPrices(`| Input | ${input} | 1€ | /M Tokens |`, "| Output | $2 | 2€ | /M Tokens |")) });
    const parsed = parseMistral([page("One", "`one`, `a-latest`, `same`", "$1"), page("Two", "`two`, `a-latest`", "$1.5"), page("Three", "`same`", "$1")]);
    expect(modelsOf(parsed)).toEqual(["one", "same", "two"]);
    expect(parsed.skipped).toEqual([{ model: "a-latest", reason: "the pages of One and Two give it different prices" }]);
  });

  test("a model page that cannot be read fails the whole read", async () => {
    const large = MISTRAL_PAGES[MISTRAL_LARGE_URL]!;
    await expect(readMistral(async (url) => { if (url === MISTRAL_SMALL_URL) throw new Error(`${url} answered 503`); return MISTRAL_PAGES[url]!; })).rejects.toThrow(/mistral-small.* answered 503/);
    for (const [from, to, why] of [
      [large, "<html>moved</html>", /is not a model page we know/],
      ["| Type | USD |", "| Type | Dollars |", /unknown table shape/],
      ["| Cached input |", "| Cached write |", /unknown price type "Cached write"/],
      ["| Cached input |", "| Output |", /second price type "Output"/],
      ["0.595€ | /M Tokens", "0.595€ | /K Tokens", /the unit is "\/K Tokens"/],
      ["| $0.7 |", "| from $0.7 |", /cannot read a price from "from \$0.7"/],
      ["`mistral-large-4`,", "Mistral Large 4,", /cannot read a model id from "Mistral Large 4"/],
      ["- **Input modalities:** Text, Image\n", "", /does not say what goes in and out/],
      [/\| Type[\s\S]*Tokens \|/, "Ask us.", /no price table/],
    ] as const) await expect(readPages({ [MISTRAL_LARGE_URL]: large.replace(from, to) })).rejects.toThrow(why);
    await expect(readPages({ "https://docs.mistral.ai/models.md": "# Models\n" })).rejects.toThrow(/links no model page/);
  });

  test("a few pages are read at a time", async () => {
    let open = 0;
    let most = 0;
    const list = Array.from({ length: 23 }, (_, i) => `- [M](/models/m-${i}.md)`).join("\n");
    const parsed = await readMistral(async (url) => {
      if (url.endsWith("/models.md")) return list;
      most = Math.max(most, ++open);
      await Bun.sleep(1);
      open--;
      return mistralPage("M", `\`${/m-\d+/.exec(url)![0]}\``, mistralPrices("| Input | $1 | 1€ | /M Tokens |", "| Output | $2 | 2€ | /M Tokens |"));
    });
    expect(modelsOf(parsed)).toHaveLength(23);
    expect(most).toBe(5);
  });
});

describe("alibaba", () => {
  const parsed = parseAlibaba(ALIBABA_PRICING, ALIBABA_CACHE);

  test("the International scope of the Singapore tab is the default region, with the prompt sizes of spanning rows as limits", () => {
    expect(amount(parsed, { model: "qwen3.7-plus", kind: "input", tier: "standard", prompt_up_to: 256_000 })).toBe(0.4);
    expect(amount(parsed, { model: "qwen3.7-plus", kind: "output", tier: "standard", prompt_over: 256_000, prompt_up_to: 1_000_000 })).toBe(4.8);
    expect(amount(parsed, { model: "qwen-plus-2025-01-25", kind: "output", tier: "standard" })).toBe(1.2);
    expect(amount(parsed, { model: "qwen4-35b-a3b", kind: "input", tier: "standard" })).toBe(0.06);
  });

  test("the scope the Virginia tab calls United States or Virginia is the us region, and every other region and scope is skipped", () => {
    expect(amount(parsed, { model: "qwen3.8-max", kind: "input", tier: "standard", prompt_up_to: 1_000_000, region: "us" })).toBe(2);
    expect(parsed.listed.filter((l) => l.key.region === "us").map((l) => l.key.model)).toEqual(["qwen3.8-max", "qwen3.8-max", "qwen4-max", "qwen4-max"]);
    expect(amount(parsed, { model: "qwen4-max", kind: "output", tier: "standard", prompt_up_to: 1_000_000, region: "us" })).toBe(4.5);
    for (const skipped of [
      { model: "qwen3.7-plus (Singapore, Global)", reason: "a row has no value for this scope" },
      { model: "China (Beijing)", reason: "a row has no value for this region" },
    ]) expect(parsed.skipped).toContainEqual(skipped);
  });

  test("another scope of the Virginia tab, however close its name, is skipped", () => {
    const other = parseAlibaba(ALIBABA_PRICING.replace("<td>Virginia</td>", "<td>Virginia Global</td>"), ALIBABA_CACHE);
    expect(modelsOf(other)).not.toContain("qwen4-max");
    expect(other.skipped).toContainEqual({ model: "qwen4-max (United States (Virginia), Virginia Global)", reason: "a row has no value for this scope" });
  });

  test("a batch price, and a cache price of the pricing page, are read only where it states them for the model", () => {
    expect(amount(parsed, { model: "qwen3.7-flash", kind: "output", tier: "batch", prompt_up_to: 32_000 })).toBe(0.065);
    expect([...new Set(parsed.listed.filter((l) => l.key.tier === "batch").map((l) => l.key.model))]).toEqual(["qwen3.7-flash"]);
    expect(amount(parsed, { model: "qwen3.8-omni-flash", kind: "cache_read", tier: "standard" })).toBe(0.016);
    expect(amount(parsed, { model: "kimi-k3.1-pro", kind: "cache_read", tier: "standard" })).toBe(0.2);
  });

  test("other cached input has the price the context cache page states, once for each input price but a batch one", () => {
    expect(amount(parsed, { model: "glm-5.3", kind: "cache_read", tier: "standard" })).toBe(0.28);
    expect(amount(parsed, { model: "deepseek-v4.1-flash", kind: "cache_read", tier: "off_peak" })).toBe(0.003);
    expect(amount(parsed, { model: "deepseek-v4.1-flash", kind: "cache_read", tier: "peak" })).toBe(0.006);
    expect([...new Set(parsed.listed.filter((l) => l.key.kind === "cache_read").map((l) => l.key.model))].sort()).toEqual(["deepseek-v4.1-flash", "glm-5.3", "kimi-k3.1-pro", "qwen3.8-omni-flash"]);
    expect(parsed.skipped).toContainEqual({ model: "qwen4-max (cached input, us)", reason: "the context cache page does not state the model's exact price" });
    expect(parsed.skipped).toContainEqual({ model: "qwen-plus-2025-01-25 (cached input)", reason: "the context cache page does not list the model" });
    const inTiers = parseAlibaba(ALIBABA_PRICING, ALIBABA_CACHE.replace("Qwen Plus: qwen3.7-plus, qwen3.6-plus", "Qwen Plus: qwen3.6-plus"));
    expect(amount(inTiers, { model: "qwen3.7-plus", kind: "cache_read", tier: "standard", prompt_up_to: 256_000 })).toBe(0.08);
    expect(amount(inTiers, { model: "qwen3.7-plus", kind: "cache_read", tier: "standard", prompt_over: 256_000, prompt_up_to: 1_000_000 })).toBe(0.24);
  });

  test("peak and off-peak prices are tiers of their own", () => {
    expect(amount(parsed, { model: "deepseek-v4.1-flash", kind: "input", tier: "peak" })).toBe(0.3);
    expect(amount(parsed, { model: "deepseek-v4.1-flash", kind: "output", tier: "off_peak" })).toBe(0.6);
    expect(steps(parsed, { model: "deepseek-v4.1-flash", kind: "input", tier: "standard" })).toBeUndefined();
  });

  test("a model priced by its mode at any prompt size, or by the kind of its input, gets no row", () => {
    for (const model of ["qwen-plus", "qwen3.5-omni-plus"]) expect(modelsOf(parsed)).not.toContain(model);
    expect(parsed.skipped).toContainEqual({ model: "qwen-plus", reason: "its output price depends on the thinking mode, which a row cannot say" });
    expect(parsed.skipped).toContainEqual({ model: "qwen3.5-omni-plus", reason: "priced by the kind of its input and output, such as audio" });
  });

  test("a changed shape throws", () => {
    for (const [from, to, why] of [
      ["<td rowSpan={2} style", "<td rowSpan={3} style", /fills \d of 7 columns|overlap/],
      ["<td>\\$4.8</td>\n        </tr>", "</tr>", /fills 5 of 7 columns/],
      ["<tr><td><p>qwen4-35b-a3b", '<tr><td rowSpan={2}><p>qwen4-35b-a3b', /reaches below the last row/],
      ["<th rowSpan={2}><strong>Input token range per request", "<th rowSpan={2}><strong>Input tokens", /unknown table shape/],
      ["Service Deployment Scope</strong></th>", "Free quota</strong></th>", /unknown table shape/],
      ["0\\<Token≤32K", "up to 32K", /cannot read prompt sizes/],
      ["(limited-time 20% discount)", "(20% off)", /cannot read a price/],
      ["at half price", "at 40% of the price", /unknown note/],
      ["<p>qwen4-35b-a3b</p>", "<p>Qwen4 35B</p>", /cannot read a model id/],
      ["## Text Generation-Third-Party Models", "## Text Generation-Partners", /unknown section/],
      ["## Text Generation-Third-Party Models", "## Partners", /no International price under "Text Generation-Third-Party Models"/],
      ['<Tab title="Singapore">\n    <table style', "<table style", /in no region's tab/],
    ] as const) {
      const changed = ALIBABA_PRICING.replace(from, () => to);
      expect(changed).not.toBe(ALIBABA_PRICING);
      expect(() => parseAlibaba(changed, ALIBABA_CACHE)).toThrow(why);
    }
  });
});

describe("a cell with text that is no whole tag", () => {
  /** What stands beside a price: a condition, or the start of a tag or a comment that does not end in the cell. */
  const BESIDE = [" <128K: \\$1.2; else \\$2.4", "<Token≤128K, \\$9 above", " <b", " <", " </", " <!-- \\$9 above", " <b <i>\\$9 above</i>", " <128K <b>half price</b> >"];

  test("throws in Alibaba's tables, whatever the text", () => {
    const cell = "<td>\\$1.2</td>";
    expect(ALIBABA_PRICING).toContain(cell);
    for (const text of BESIDE) {
      expect(() => parseAlibaba(ALIBABA_PRICING.replace(cell, () => `<td>\\$1.2${text}</td>`), ALIBABA_CACHE)).toThrow(/cannot read a price from "\$1\.2 ?</);
    }
  });

  test("throws in an HTML page's table, also when only the next tag cuts it short", () => {
    const cell = /<td[^>]*>(?:<[^>]*>)*\$[\d.]+(?=<)/.exec(XAI_PRICING_HTML)![0];
    for (const text of [" <", " </", " <!", " <!-", " <!-- $9 above", " <128K, $9 above", " <b, $9 above <i>each</i> >"]) {
      expect(() => parseArchivedXai(XAI_PRICING_HTML.replace(cell, () => cell + text))).toThrow();
    }
  });

  test("stays in the text when a comment or a tag cuts it short, also in a batch discount", () => {
    expect(htmlToMarkdown("<p>2<b 0<!-- -->%</p><p>$1 <b, $9 above</p>")).toBe("2< b 0%\n$1 < b, $9 above\n");
    expect(() => parseGroqHtml(groqHtml("0.15", "0.60").replace("<td ", "<td $9</td> "))).toThrow(/cannot tell where a tag ends/);
  });

  test("a hidden element with an opening tag that never closes hides no more than up to its first end", () => {
    expect(htmlToMarkdown("<p>$1 <svg </svg>, $9 above</p><svg></svg>")).toBe("$1 , $9 above\n");
  });
});

describe("alibaba's context cache page", () => {
  const priceOf = parseContextCache(ALIBABA_CACHE);

  test("one mode, or two that agree, gives a price; two that differ give none", () => {
    expect(priceOf("qwen3.6-plus", null)).toEqual({ price: { share: 0.1 } });
    expect(priceOf("kimi-k2.7-code", null)).toEqual({ price: { share: 0.2 } });
    expect(priceOf("deepseek-v4-flash-0731", null)).toEqual({ price: { share: 0.1 } });
    expect(priceOf("deepseek-v4.1-flash", null)).toEqual({ price: { off_peak: 0.003, peak: 0.006 } });
    expect(priceOf("qwen3.7-plus", null)).toEqual({ reason: "it costs 20% of the input price with the implicit cache and 10% of the input price with the explicit one, and a run does not say which it used" });
    const agreeing = parseContextCache(ALIBABA_CACHE.replace("- <strong>Cache hit</strong>: Billed at 10%", "- <strong>Cache hit</strong>: Billed at 20%"));
    expect(agreeing("qwen3.7-plus", null)).toEqual({ price: { share: 0.2 } });
  });

  test("a price holds in its own scope", () => {
    expect(priceOf("kimi-k3", "us")).toEqual({ price: { share: 0.1 } });
    expect(priceOf("kimi-k3", null)).toHaveProperty("reason");
    expect(priceOf("glm-5.4", null)).toEqual({ price: { share: 0.2 } });
    expect(priceOf("glm-5.4", "us")).toEqual({ price: { share: 0.25 } });
    for (const model of ["glm-5.1", "kimi-k2.5", "qwen3.6-plus"]) expect(priceOf(model, "us")).toEqual({ reason: "the context cache page does not list the model" });
    expect(priceOf("qwen-doc-turbo", null)).toEqual({ reason: "the context cache page does not list the model" });
  });

  test("a price the page only calls different, or gives as a rounded share, is not known", () => {
    const reason = "the context cache page does not state the model's exact price";
    for (const model of ["qwen4-35b-a3b", "glm-5.1", "qwen3.8-omni-flash"]) expect(priceOf(model, null)).toEqual({ reason });
    expect(priceOf("qwen3.8-max", "us")).toEqual({ reason });
  });

  test("a changed wording throws", () => {
    for (const [from, to, why] of [
      ["### Billing <", "### Prices <", /the heading "Billing" is gone/],
      ["## Explicit Cache <", "## Manual Cache <", /the heading "Explicit Cache" is gone/],
      ["Billed at 10% of", "Billed at a tenth of", /no general explicit price/],
      ["Models other than deepseek-v4.1-flash, ", "Every model but deepseek-v4.1-flash, ", /cannot read a model id/],
      ["and the US deployment scope in US (Virginia)", "and elsewhere", /unknown clause on GLM's prices/],
      ["is billed at a fixed unit price, which is", "costs", /unknown implicit price/],
      ["but the cache hit price is not 10%", "and the cache hit price is about 10%", /unknown explicit price/],
      ["United States service deployment scope:", "American service deployment scope:", /lists no model for the scope United States/],
      ["Kimi: kimi-k2.5", "Kimi kimi-k2.5", /unknown line in the models/],
    ] as const) {
      const changed = ALIBABA_CACHE.replace(from, () => to);
      expect(changed).not.toBe(ALIBABA_CACHE);
      expect(() => parseContextCache(changed)).toThrow(why);
    }
  });
});

describe("moonshot", () => {
  test("the tables in the page's compiled source are read as data, with both cache write lifetimes", () => {
    const parsed = parseMoonshot(MOONSHOT_PRICING);
    expect(modelsOf(parsed)).toEqual(["kimi-k3", "kimi-k2.6"]);
    expect(amount(parsed, { model: "kimi-k3", kind: "input", tier: "standard" })).toBe(3);
    expect(amount(parsed, { model: "kimi-k3", kind: "cache_write", cache_ttl: "5m", tier: "standard" })).toBe(3);
    expect(amount(parsed, { model: "kimi-k3", kind: "cache_write", cache_ttl: "1h", tier: "standard" })).toBe(6);
    expect(amount(parsed, { model: "kimi-k2.6", kind: "cache_read", tier: "standard" })).toBe(0.16);
    expect(parsed.listed.filter((l) => l.key.tier === "standard")).toHaveLength(8);
  });

  test("the models the page names have batch prices at the stated share of every standard one", () => {
    const parsed = parseMoonshot(MOONSHOT_PRICING);
    const batch = parsed.listed.filter((l) => l.key.tier === "batch");
    expect(batch.map((l) => [l.key.model, l.key.kind, l.key.cache_ttl, l.steps[0]!.amount])).toEqual([
      ["kimi-k3", "input", null, 1.8],
      ["kimi-k3", "output", null, 9],
      ["kimi-k3", "cache_read", null, 0.18],
      ["kimi-k3", "cache_write", "5m", 1.8],
      ["kimi-k3", "cache_write", "1h", 3.6],
    ]);
    expect(parsed.skipped).toEqual([]);
  });

  test("a batch sentence in another form, or none, gives no batch price and says so", () => {
    for (const [from, to] of [
      ["billed at 60% of the standard price", "billed at up to 60% of the standard price"],
      ["_jsx(_components.code,{children:`kimi-k3`})", "_jsx(_components.code,{children:name})"],
      ["children:`Batch API Inference`", "children:`Batch`"],
    ] as const) {
      const changed = MOONSHOT_SOURCE.replace(from, () => to);
      expect(changed).not.toBe(MOONSHOT_SOURCE);
      const parsed = parseMoonshot(moonshotPage(changed));
      expect(parsed.listed).toHaveLength(8);
      expect(parsed.skipped).toEqual([{ model: "the batch prices", reason: "the page does not state them in the form we know" }]);
    }
  });

  test("a changed shape, or a value that is code, throws", () => {
    for (const [from, to, why] of [
      ["`$3.00 / MTok`", "price(3)", /more than plain data, at "price\(3\)/],
      ["`$3.00 / MTok`", "`${price} / MTok`", /more than plain data/],
      ["`$3.00 / MTok`", "`$3.00`", /cannot read a price from "\$3.00"/],
      ["`$3.00 / MTok`,", "", /does not fit the 6 columns/],
      ["`5m writes`", "`30m writes`", /unknown table shape/],
      ["{title:`Output`},{title:`Cached Input`}", "{title:`Output`},{title:`Unit`}", /lacks a column/],
      ["quickstart`,children:`kimi-k3`", "quickstart`,children:`Kimi K3`", /cannot read a model id/],
      ["rows:[[`kimi-k2.6`", "data:[[`kimi-k2.6`", /no columns or no rows/],
    ] as const) expect(() => parseMoonshot(moonshotPage(MOONSHOT_SOURCE.replace(from, () => to)))).toThrow(why);
    expect(() => parseMoonshot("<html>moved</html>")).toThrow(/no price table/);
  });

  test("the older form of the page gives the same prices, and another unit throws", () => {
    const parsed = parseMoonshot(MOONSHOT_PRICING_SEPTEMBER);
    const k3 = (from: ParsedVendor) => from.listed.filter((l) => l.key.model === "kimi-k3" && l.key.tier === "standard");
    expect(k3(parsed)).toEqual(k3(parseMoonshot(MOONSHOT_PRICING)));
    expect(amount(parsed, { model: "kimi-k2.6", kind: "input", tier: "standard" })).toBe(0.8);
    expect(amount(parsed, { model: "kimi-k2.6", kind: "cache_read", tier: "standard" })).toBe(0.16);
    expect(() => parseMoonshot(MOONSHOT_PRICING_SEPTEMBER.replace("1M tokens", "1K tokens"))).toThrow(/the unit is "1K tokens"/);
  });
});

describe("a hostile page", () => {
  const READERS = path.join(import.meta.dir, "../../../../scripts/price-list");
  /** A pattern that backtracks cannot be interrupted, so each input is read in a process of its own, which is killed. */
  const KILLED_AFTER_MS = 5000;
  const LIMIT_MS = 1000;
  /** The milliseconds a call takes, whether it throws or not. `call` and `input` are source text: `input` is made before the clock starts. */
  function millisecondsOf(module: string, call: string, input: string): number {
    const script = `
      const reader = await import(${JSON.stringify(path.join(READERS, module))});
      const fixtures = await import(${JSON.stringify(path.join(import.meta.dir, "fixtures.ts"))});
      const input = ${input};
      if (input.length < 100_000) throw new Error("the input is too short: " + input.length);
      const start = performance.now();
      try { ${call}; } catch {}
      console.log(performance.now() - start);`;
    const child = Bun.spawnSync([process.execPath, "-e", script], { timeout: KILLED_AFTER_MS, stdout: "pipe", stderr: "pipe" });
    if (child.exitedDueToTimeout) return Infinity;
    expect(child.stderr.toString()).toBe("");
    return Number(child.stdout.toString());
  }

  test.each([
    ["comments that never end before the page's first tag", "html.ts", "reader.isHtml(input)", '"<!--" + "--><!--".repeat(15_000)'],
    ["tags that never close", "html.ts", "reader.htmlToMarkdown(input)", '"<a ".repeat(35_000)'],
    ["quotes in tags that never close", "html.ts", "reader.htmlToMarkdown(input)", '`<a "\'" `.repeat(15_000)'],
    ["the name of a tag that never closes", "html.ts", "reader.htmlToMarkdown(input)", '"<html><" + "a".repeat(100_000)'],
    ["comments that never close", "html.ts", "reader.htmlToMarkdown(input)", '"<!-- a ".repeat(15_000)'],
    ["scripts that never close", "html.ts", "reader.htmlToMarkdown(input)", '"<script>".repeat(15_000)'],
    ["end tags of a script that never close", "html.ts", "reader.htmlToMarkdown(input)", '"<script>".repeat(5_000) + "</script ".repeat(10_000)'],
    ["end tags of cells that never close", "html.ts", 'reader.elementsOf(input, ["td"])', '"<td>".repeat(10_000) + "</td ".repeat(20_000)'],
    ["a list of models that breaks off", "xai.ts", "reader.parseXai(input)", 'fixtures.XAI_PRICING.replace("Currently `grok-4.7` and `grok-4.6` only", "Currently " + "grok-a, and ".repeat(9_000) + "grok-a")'],
    ["a model field with no list of ids", "zai.ts", "reader.parseZai(fixtures.ZAI_PRICING, input)", '"model:\\n" + "        a: b\\n".repeat(9_000)'],
    ["table rows that never close", "alibaba.ts", "reader.parseAlibaba(input, fixtures.ALIBABA_CACHE)", 'fixtures.ALIBABA_PRICING.replace("<table>", "<table>" + "<tr>".repeat(30_000) + "</table>\\n<table>")'],
    ["cells that never close", "groq.ts", "reader.parseGroqHtml(input)", 'fixtures.groqHtml("0.15", "0.60").replace("</tr></thead>", "<td>".repeat(30_000) + "</tr></thead>")'],
    ["footnotes and tags that never close in a cell", "markdown.ts", "reader.cellText(input)", '"<sup>".repeat(10_000) + "<".repeat(60_000)'],
  ])("%s take well under a second to read", (_, module, call, input) => {
    expect(millisecondsOf(module, call, input)).toBeLessThan(LIMIT_MS);
  });

  test("a tag put together from the pieces around another one is no tag in the text", () => {
    const nested = "a<scr<script></script>ipt>b<!<!-- -->-- c -->d<<b>script>e";
    for (const text of [htmlToMarkdown(`<p>${nested}</p>`), plainCell(nested)]) expect(text).not.toMatch(/<(?:!--|\/?[a-z])/i);
    const batch = "[Batch calls](/help/en/model-studio/batch) at half price";
    const note = (html: string) => () => parseAlibaba(ALIBABA_PRICING.replace(batch, html), ALIBABA_CACHE);
    expect(ALIBABA_PRICING).toContain(batch);
    expect(note("<scr<script></script>ipt>")).toThrow(/unknown note "> <script>"/);
  });

  test("comments, and the content of a script, a style, an svg, a template and a noscript, are not in the text", () => {
    const hidden = ["script", "style", "svg", "template", "noscript"].map((name) => `<${name} a="b">1 < 2 <!-- <p>hidden</p></${name.toUpperCase()} >`).join("");
    expect(htmlToMarkdown(`<p>$4<!-- a > b <script> -->.00${hidden} each</p><svg><p>seen</p>`)).toBe("$4.00 each\nseen\n");
    // A comment or a tag that never closes is text, so a reader sees it; the space keeps it from forming a tag.
    expect(htmlToMarkdown("<p>one</p><!-- <p>two</p>")).toBe("one\n< !--\ntwo\n");
    expect(htmlToMarkdown('<p>one</p><script src="two<p>')).toBe('one\n< script src="two\n');
  });

  test("a comment ends at --!> too, and an element at an end tag with a space or attributes, as in a browser", () => {
    expect(htmlToMarkdown("<p>$4<!-- a --!> or $9<!-- b --> each</p>")).toBe("$4 or $9 each\n");
    expect(htmlToMarkdown("<p>$4<!-- a --> or $9<!-- b --!> each</p>")).toBe("$4 or $9 each\n");
    for (const name of ["script", "style", "svg", "template", "noscript"]) {
      for (const end of [`</${name} >`, `</${name}\t\n a="b">`, `</${name}/>`, `</${name.toUpperCase()} a>`]) {
        expect(htmlToMarkdown(`<p>$4<${name}>x</${name}s>y${end} or $9<${name}></${name}> each</p>`)).toBe("$4 or $9 each\n");
      }
    }
    for (const end of ["</td >", "</td\n a>", "</td/>", "</TD>"]) expect(elementsOf(`<td>$4${end}<td>$9</td>`, ["td"]).map(({ content }) => content)).toEqual(["$4", "$9"]);
    expect(() => elementsOf("<td>$4</td $9 <td>$5</td>", ["td"])).toThrow(/cannot tell where a tag ends/);
  });

  test("a page is HTML when its first tag is, after any number of whole comments", () => {
    for (const page of ["<html>", " \n<!DOCTYPE html>", "<!-- a --> <!----><!-- b --><html lang='en'>", "<!-- a --!><html>", "<!-- a --!> <!-- b --> <html>"]) expect(isHtml(page)).toBe(true);
    for (const page of ["", "# Pricing <html>", "<!-- a <html>", "<htmlx>", "<!-- a --> text <html>", "<!-- a --!> text <!-- b --><html>"]) expect(isHtml(page)).toBe(false);
  });
});

describe("a run on a host of open models, with no tier or region reported", () => {
  const M = 1_000_000;
  /** What 1M input, 1M cached input and 1M output tokens come to, or why they have no amount. */
  function amountAt(vendor: string, parsed: ParsedVendor, model: string, cacheReadTokens = M): number | string {
    const rows = parsed.listed.map(({ key, steps }, i): PriceRow => ({
      id: i, vendor, model: key.model, kind: key.kind, cacheTtl: key.cache_ttl, tier: key.tier, promptOver: key.prompt_over, promptUpTo: key.prompt_up_to, region: key.region, amount: steps[0]!.amount, currency: "USD", validFrom: "2026-12-01T00:00:00Z",
    }));
    const used = { inputTokens: M, outputTokens: M, cacheReadTokens, cacheWriteTokens: 0 };
    const amount = amountOf([{ model, ...used, parts: [{ firstUsedAt: "2026-12-21T10:00:00Z", tier: null, region: null, promptOver: null, promptUpTo: null, ...used }] }], rows, vendor)!;
    const [line] = amount.lines;
    return line ? (line.low === line.high ? line.low : `${line.low} to ${line.high}`) : amount.missing[0]!.why;
  }

  test("Fireworks: a variant's id and a base id each have one price", () => {
    const parsed = parseFireworks(FIREWORKS_PRICING, FIREWORKS_MODES, FIREWORKS_US, FIREWORKS_SPOT);
    expect(amountAt("fireworks", parsed, "accounts/fireworks/models/kimi-k3")).toBeCloseTo(18.3);
    expect(amountAt("fireworks", parsed, "accounts/fireworks/routers/kimi-k3-fast")).toBeCloseTo(27.45);
    expect(amountAt("fireworks", parsed, "accounts/fireworks/routers/kimi-k3-us")).toBeCloseTo(27.45);
    expect(amountAt("fireworks", parsed, "accounts/fireworks/routers/kimi-k3-spot")).toBeCloseTo(9.15);
    expect(amountAt("fireworks", parsed, "accounts/fireworks/routers/glm-5p3-flash-flex")).toBeCloseTo(0.34);
  });

  test("Groq and Cerebras: cached input is priced where the documentation states it, and nowhere else", async () => {
    const groq = parseGroq(GROQ_MODELS, GROQ_CACHING);
    expect(amountAt("groq", groq, "openai/gpt-oss-120b")).toBeCloseTo(1.205);
    expect(amountAt("groq", groq, "qwen/qwen3.8-27b")).toBe("no_price");
    expect(amountAt("groq", groq, "qwen/qwen3.8-27b", 0)).toBeCloseTo(4.8);
    expect(amountAt("cerebras", await readCerebras(async (url) => SAVED_PAGES[url]!), "gpt-oss-120b")).toBeCloseTo(1.45);
  });
});
