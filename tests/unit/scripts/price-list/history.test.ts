// The by-hand mode that gives a price an earlier start from archived copies of the vendor's page (--history-since).
// The archive is a stand-in: no network.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { UnreadableCopy, fetchArchived } from "../../../../scripts/price-list/archive.ts";
import { parseFile } from "../../../../scripts/price-list/file.ts";
import { main, type Io } from "../../../../scripts/price-list/index.ts";
import type { Row } from "../../../../scripts/price-list/types.ts";
import { FIREWORKS_ORDER_TWO_TIERS, FIREWORKS_PRICING_AUGUST, GROQ_MODELS, TOGETHER_MODELS, groqHtml } from "./fixtures.ts";
import { MOONSHOT_PRICING, MOONSHOT_PRICING_SEPTEMBER } from "./fixtures.ts";
import { ANTHROPIC_DEPRECATIONS, ANTHROPIC_PRICING, ANTHROPIC_PRICING_HTML, ECB_FEED, GOOGLE_PRICING, GOOGLE_PRICING_OCTOBER, GOOGLE_PRICING_TEMPLATE, MINIMAX_PRICING, OPENAI_PRICING, OPENROUTER_MODELS, SAVED_PAGES, XAI_PRICING, XAI_PRICING_DATA, XAI_PRICING_HTML, ZAI_PRICING, DEEPSEEK_PRICING } from "./fixtures.ts";

setDefaultTimeout(30_000);

const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing.md";
const ANTHROPIC_HTML = "https://platform.claude.com/docs/en/about-claude/pricing";
const OPENROUTER = "https://openrouter.ai/api/v1/models";
const DEPRECATIONS = "https://platform.claude.com/docs/en/about-claude/model-deprecations.md";
const OPENAI = "https://developers.openai.com/api/docs/pricing.md";
const GOOGLE = "https://aistudio.google.com/docs/pricing.md";
const GOOGLE_FORMER = "https://ai.google.dev/gemini-api/docs/pricing.md.txt";
const FIRST_READ = "2026-12-21T17:17:00.000Z";
const LATER = "2026-12-22T09:00:00.000Z";
const HTML = "<!DOCTYPE html><title>Redirecting</title>";

type Archive = Record<string, Record<string, string | Error>>;
const link = (url: string, timestamp: string): string => `https://web.archive.org/web/${timestamp}id_/${url}`;

let dir: string;
let file: string;
let out: string[];
let err: string[];
let asked: string[];
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "price-list-history-"));
  file = path.join(dir, "prices.json");
  out = [];
  err = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function io(archive: Archive, time: string, current = SAVED_PAGES): Io {
  asked = [];
  return {
    fetchText: async (url) => {
      asked.push(url);
      return current[url]!;
    },
    fetchArchived: async (url) => {
      asked.push(url);
      const query = new URL(url).searchParams;
      if (url.includes("/cdx/")) {
        const copies = Object.keys(archive[`https://${query.get("url")}`] ?? {});
        return copies.filter((t) => t.slice(0, 8) >= query.get("from")! && t.slice(0, 8) <= query.get("to")!).map((t) => `${t} 200 DIGEST${t}\n`).join("");
      }
      for (const [page, copies] of Object.entries(archive)) {
        for (const [t, copy] of Object.entries(copies)) {
          if (url !== link(page, t)) continue;
          if (copy instanceof Error) throw copy;
          return copy;
        }
      }
      throw new Error(`no copy at ${url}`);
    },
    now: () => new Date(time),
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  };
}
const prices = (): Row[] => parseFile(readFileSync(file, "utf8"), file).prices;
const firstRead = (): Promise<number> => main([file], io({}, FIRST_READ));
/** The rows the mode adds to a file, and its exit code. */
async function backfill(archive: Archive, since = "2026-11-01", time = LATER): Promise<{ added: Row[]; code: number }> {
  const before = prices();
  const code = await main([file, "--history-since", since], io(archive, time));
  const after = prices();
  expect(after.slice(0, before.length)).toEqual(before);
  return { added: after.slice(before.length), code };
}
const inputOf = (rows: Row[], model: string): Row[] => rows.filter((r) => r.model === model && r.kind === "input" && r.tier === "standard");

describe("--history-since", () => {
  test("an unchanged price gets one row from the oldest copy, with that copy's link, past a copy that cannot be read", async () => {
    await firstRead();
    const { added, code } = await backfill({ [OPENAI]: { "20261201000556": OPENAI_PRICING, "20261205000000": HTML, "20261210120000": OPENAI_PRICING } });
    expect(code).toBe(0);
    expect(inputOf(added, "gpt-4.1")).toEqual([
      {
        vendor: "openai", model: "gpt-4.1", kind: "input", cache_ttl: null, tier: "standard", prompt_over: null, prompt_up_to: null, region: null,
        amount: 2, currency: "USD", valid_from: "2026-12-01T00:05:56.000Z", valid_from_basis: "first_seen", fetched_at: LATER, source: link(OPENAI, "20261201000556"),
      },
    ]);
    expect(added).toHaveLength(prices().filter((r) => r.vendor === "openai").length / 2);
    expect(out.filter((l) => l.startsWith("openai: skipped the copy "))).toEqual([expect.stringContaining(link(OPENAI, "20261205000000"))]);
  });

  test("a price that differs on a copy, or is missing from it, gets no row at or before that copy, even when an older one agrees", async () => {
    await firstRead();
    const changed = OPENAI_PRICING.replace("| gpt-4.1 | $2.00 |", "| gpt-4.1 | $3.00 |").split("\n").filter((l) => !l.startsWith("| gpt-6.2-sol")).join("\n");
    const { added } = await backfill({ [OPENAI]: { "20261201000000": OPENAI_PRICING, "20261205000000": changed, "20261210000000": OPENAI_PRICING } });
    expect(inputOf(added, "gpt-4.1").map((r) => r.valid_from)).toEqual(["2026-12-10T00:00:00.000Z"]);
    expect(new Set(inputOf(added, "gpt-6.2-sol").map((r) => r.valid_from))).toEqual(new Set(["2026-12-10T00:00:00.000Z"]));
    expect(inputOf(added, "gpt-5.2-pro").map((r) => r.valid_from)).toEqual(["2026-12-01T00:00:00.000Z"]);
  });

  test("a price the newest copy lists differently gets no row", async () => {
    await firstRead();
    const { added } = await backfill({ [OPENAI]: { "20261201000000": OPENAI_PRICING, "20261210000000": OPENAI_PRICING.replace("| gpt-4.1 | $2.00 |", "| gpt-4.1 | $3.00 |") } });
    expect(inputOf(added, "gpt-4.1")).toEqual([]);
  });

  test("a second run adds nothing, and one that reaches further back adds only the older rows", async () => {
    await firstRead();
    const archive = { [OPENAI]: { "20261101000000": OPENAI_PRICING, "20261201000000": OPENAI_PRICING } };
    const first = await backfill(archive, "2026-11-15");
    expect(first.added.length).toBeGreaterThan(0);
    const text = readFileSync(file, "utf8");
    expect(await backfill(archive, "2026-11-15", "2026-12-23T09:00:00.000Z")).toEqual({ added: [], code: 0 });
    expect(readFileSync(file, "utf8")).toBe(text);
    const further = await backfill(archive, "2026-10-01", "2026-12-23T09:00:00.000Z");
    expect(further.added).toHaveLength(first.added.length);
    expect(new Set(further.added.map((r) => r.valid_from))).toEqual(new Set(["2026-11-01T00:00:00.000Z"]));
  });

  test("a copy taken after the first read, a published start and a price that appeared after the first read add no row", async () => {
    await firstRead();
    const grown = OPENAI_PRICING.replace("| gpt-4.1 | $2.00 |", "| gpt-4.9 | $2.00 | $8.00 | $0.50 |\n| gpt-4.1 | $2.00 |");
    await main([file], io({}, "2026-12-22T08:00:00.000Z", { ...SAVED_PAGES, [OPENAI]: grown }));
    expect(inputOf(prices(), "gpt-4.9")).toHaveLength(1);
    const { added } = await backfill({ [OPENAI]: { "20261201000000": grown, "20261221180000": grown }, [GOOGLE]: { "20261201000000": GOOGLE_PRICING } });
    expect(inputOf(added, "gpt-4.9")).toEqual([]);
    expect(new Set(added.map((r) => r.valid_from))).toEqual(new Set(["2026-12-01T00:00:00.000Z"]));
    expect(added.some((r) => r.vendor === "google")).toBe(true);
    expect(added.every((r) => r.valid_from_basis === "first_seen")).toBe(true);
    expect(asked).not.toContain(link(OPENAI, "20261221180000"));
  });

  test("Anthropic's ids come from the nearest copy of the deprecations page, and from the current page when there is none", async () => {
    await firstRead();
    const pricing = { "20261201000000": ANTHROPIC_PRICING };
    const near = await backfill({ [ANTHROPIC]: pricing, [DEPRECATIONS]: { "20261110000000": HTML, "20261203000000": ANTHROPIC_DEPRECATIONS, "20261220000000": HTML } });
    expect(inputOf(near.added, "claude-opus-5-6").map((r) => [r.region, r.valid_from, r.source])).toEqual([
      [null, "2026-12-01T00:00:00.000Z", link(ANTHROPIC, "20261201000000")],
      ["us", "2026-12-01T00:00:00.000Z", link(ANTHROPIC, "20261201000000")],
    ]);
    expect(asked).not.toContain(DEPRECATIONS);

    rmSync(file);
    await firstRead();
    expect((await backfill({ [ANTHROPIC]: pricing })).added).toHaveLength(near.added.length);
    expect(asked).toContain(DEPRECATIONS);
  });

  test("a copy that cannot be fetched ends the search there and fails the run, and the other vendors still get their rows", async () => {
    await firstRead();
    const { added, code } = await backfill({
      [OPENAI]: { "20261201000000": OPENAI_PRICING, "20261205000000": new Error("answered 503 twice"), "20261210000000": OPENAI_PRICING },
      [GOOGLE]: { "20261201000000": GOOGLE_PRICING },
    });
    expect(code).toBe(1);
    expect(err).toEqual([expect.stringMatching(/^openai: stopped at the copy .*20261205000000id_.*answered 503 twice$/)]);
    expect(new Set(added.filter((r) => r.vendor === "openai").map((r) => r.valid_from))).toEqual(new Set(["2026-12-10T00:00:00.000Z"]));
    expect(added.some((r) => r.vendor === "google")).toBe(true);
  });

  test("it reads no current page, and leaves the stamps and the rates alone when no copy can be read", async () => {
    await firstRead();
    const text = readFileSync(file, "utf8");
    expect(await backfill({ [OPENAI]: { "20261201000000": HTML } })).toEqual({ added: [], code: 0 });
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(asked.every((url) => url.startsWith("https://web.archive.org/"))).toBe(true);
    expect(out).toContain("openai: 0 earlier rows added; 1 archived copies since 2026-11-01, 0 read");
  });

  describe("Anthropic's HTML page", () => {
    const WITHOUT_OPUS_56 = ANTHROPIC_PRICING.split("\n").filter((l) => !l.startsWith("| Claude Opus 5.6")).join("\n");
    const HTML_WITHOUT_OPUS_56 = ANTHROPIC_PRICING_HTML.replace("Claude Opus 5.6", "Claude Opus 5.7");
    const markdown = { [ANTHROPIC]: { "20261210000000": WITHOUT_OPUS_56, "20261221000000": ANTHROPIC_PRICING }, [DEPRECATIONS]: { "20261211000000": ANTHROPIC_DEPRECATIONS } };

    test("gives a standard price an earlier start, reads only copies that can, and one that does not list a price does not end it", async () => {
      await firstRead();
      const { added, code } = await backfill({
        ...markdown,
        [ANTHROPIC_HTML]: { "20261209000000": ANTHROPIC_PRICING_HTML, "20261215000000": ANTHROPIC_PRICING_HTML, "20261218000000": HTML_WITHOUT_OPUS_56, "20261219000000": HTML, "20261221080000": ANTHROPIC_PRICING_HTML },
      });
      expect(code).toBe(0);
      const opus = added.filter((r) => r.model === "claude-opus-5-6" && r.kind === "input");
      expect(opus.map((r) => [r.tier, r.region, r.valid_from])).toEqual([
        ["standard", null, "2026-12-15T00:00:00.000Z"],
        ["standard", "us", "2026-12-21T00:00:00.000Z"],
        ["fast", null, "2026-12-21T00:00:00.000Z"],
        ["fast", "us", "2026-12-21T00:00:00.000Z"],
        ["batch", null, "2026-12-21T00:00:00.000Z"],
        ["batch", "us", "2026-12-21T00:00:00.000Z"],
      ]);
      expect(opus[0]!.source).toBe(link(ANTHROPIC_HTML, "20261215000000"));
      expect(asked).not.toContain(link(ANTHROPIC_HTML, "20261221080000"));
      expect(out).toContainEqual(expect.stringMatching(/^anthropic: skipped the copy .*20261219000000id_.*first table is not the model prices/));
    });

    test("another amount ends the walk", async () => {
      await firstRead();
      const { added } = await backfill({
        ...markdown,
        [ANTHROPIC_HTML]: { "20261212000000": ANTHROPIC_PRICING_HTML, "20261215000000": ANTHROPIC_PRICING_HTML.replace("<div>$4<", "<div>$3<"), "20261218000000": ANTHROPIC_PRICING_HTML },
      });
      const start = (kind: string) => added.find((r) => r.model === "claude-opus-5-6" && r.tier === "standard" && r.region === null && r.kind === kind)!.valid_from;
      expect(start("input")).toBe("2026-12-18T00:00:00.000Z");
      expect(start("output")).toBe("2026-12-12T00:00:00.000Z");
    });

    test("a second run adds nothing", async () => {
      await firstRead();
      const archive = { ...markdown, [ANTHROPIC_HTML]: { "20261215000000": ANTHROPIC_PRICING_HTML } };
      expect((await backfill(archive)).added.length).toBeGreaterThan(0);
      expect(await backfill(archive, "2026-11-01", "2026-12-23T09:00:00.000Z")).toEqual({ added: [], code: 0 });
    });
  });

  test("OpenRouter's unchanged prices start earlier, and one that changed does not", async () => {
    await firstRead();
    const all = JSON.parse(OPENROUTER_MODELS) as { data: { id: string; pricing: Record<string, unknown> }[] };
    all.data.find((m) => m.id === "anthropic/claude-opus-5")!.pricing.prompt = "0.000123";
    const { added } = await backfill({ [OPENROUTER]: { "20261201000000": JSON.stringify(all) } });
    expect(inputOf(added, "filler/m0").map((r) => r.valid_from)).toEqual(["2026-12-01T00:00:00.000Z"]);
    expect(inputOf(added, "anthropic/claude-opus-5")).toEqual([]);
  });

  test("Moonshot's unchanged prices start at the oldest agreeing copy, in either form of its page, and one that changed at the newer form", async () => {
    await firstRead();
    const page = "https://platform.kimi.ai/docs/pricing/chat";
    const copies = { "20260901064026": HTML, "20260920103132": MOONSHOT_PRICING_SEPTEMBER, "20261106113611": MOONSHOT_PRICING };
    const { added, code } = await backfill({ [page]: copies }, "2026-01-01");
    expect(code).toBe(0);
    expect(inputOf(added, "kimi-k3")).toEqual([expect.objectContaining({ vendor: "moonshot", amount: 3, valid_from: "2026-09-20T10:31:32.000Z", source: link(page, "20260920103132") })]);
    expect(inputOf(added, "kimi-k2.6")).toEqual([expect.objectContaining({ amount: 0.95, valid_from: "2026-11-06T11:36:11.000Z", source: link(page, "20261106113611") })]);
    expect(out.some((line) => line.includes(`moonshot: skipped the copy ${link(page, "20260901064026")}`))).toBe(true);
  });

  test("a copy that announced a price step starts a price only when the step comes after the first read", async () => {
    await firstRead();
    const flash = (rows: Row[]) => rows.filter((r) => r.model === "gemini-3.8-flash" && r.kind === "input" && r.tier === "standard").map((r) => [r.amount, r.valid_from]);
    const early = GOOGLE_PRICING_OCTOBER.replaceAll("December 31, 2026", "October 31, 2026").replaceAll("January 1, 2027", "November 1, 2026");
    expect(flash((await backfill({ [GOOGLE]: { "20261004194537": early } }, "2026-10-01")).added)).toEqual([]);
    expect(flash((await backfill({ [GOOGLE]: { "20261004194537": GOOGLE_PRICING_OCTOBER } }, "2026-10-01")).added)).toEqual([[0.75, "2026-10-04T19:45:37.000Z"]]);
    expect(flash(prices())).toEqual([
      [0.75, FIRST_READ],
      [1.5, "2027-01-01T00:00:00.000Z"],
      [0.75, "2026-10-04T19:45:37.000Z"],
    ]);
  });

  describe("Google's page at both its addresses", () => {
    const flash = (rows: Row[]) => rows.filter((r) => r.model === "gemini-3.8-flash" && r.kind === "input" && r.tier === "standard").map((r) => [r.amount, r.valid_from, r.source]);
    const october = { "20261004194537": GOOGLE_PRICING_OCTOBER };

    test("the copies are walked as one series, and a row names the copy it comes from", async () => {
      await firstRead();
      const archive = { [GOOGLE_FORMER]: october, [GOOGLE]: { "20261205000000": GOOGLE_PRICING } };
      const { added, code } = await backfill(archive, "2026-10-01");
      expect(code).toBe(0);
      expect(flash(added)).toEqual([[0.75, "2026-10-04T19:45:37.000Z", link(GOOGLE_FORMER, "20261004194537")]]);
      expect(added.filter((r) => r.model === "gemini-4-carbon" && r.kind === "input").map((r) => r.source)).toEqual([link(GOOGLE, "20261205000000"), link(GOOGLE, "20261205000000")]);
      expect(await backfill(archive, "2026-10-01", "2026-12-23T09:00:00.000Z")).toEqual({ added: [], code: 0 });
    });

    test("a newer copy of one address with another amount ends the walk before an older copy of the other", async () => {
      await firstRead();
      const { added } = await backfill({ [GOOGLE_FORMER]: october, [GOOGLE]: { "20261027000000": GOOGLE_PRICING.replaceAll("$0.75 through", "$0.70 through"), "20261205000000": GOOGLE_PRICING } }, "2026-10-01");
      expect(flash(added)).toEqual([[0.75, "2026-12-05T00:00:00.000Z", link(GOOGLE, "20261205000000")]]);
    });

    test("a copy in the page's template gives a start", async () => {
      await main([file], io({}, FIRST_READ, { ...SAVED_PAGES, [GOOGLE]: GOOGLE_PRICING_TEMPLATE.replace("$2.00 through November 30, 2026.   \n  $4.00 starting December 1, 2026.", "$4.00") }));
      const { added } = await backfill({ [GOOGLE]: { "20261027000000": GOOGLE_PRICING_TEMPLATE, "20261205000000": GOOGLE_PRICING_TEMPLATE } }, "2026-10-01");
      const argon = (tier: string) => added.filter((r) => r.model === "gemini-4-argon" && r.kind === "input" && r.tier === tier).map((r) => [r.amount, r.valid_from]);
      expect(argon("standard")).toEqual([[4, "2026-12-05T00:00:00.000Z"]]);
      expect(argon("batch")).toEqual([[1, "2026-10-27T00:00:00.000Z"]]);
    });
  });

  describe("Fireworks, Groq and Together", () => {
    const FIREWORKS = "https://docs.fireworks.ai/serverless/pricing.md";
    const MODES = "https://docs.fireworks.ai/serverless/serverless-modes.md";
    const TOGETHER = "https://docs.together.ai/docs/serverless/models.md";
    const withOrder = (page: string) => page.replace("## Text and vision models\n", `## Text and vision models\n\n${FIREWORKS_ORDER_TWO_TIERS}\n`);
    const starts = (rows: Row[], model: string) => rows.filter((r) => r.model === model && r.kind === "input").map((r) => [r.tier, r.region, r.amount, r.valid_from]);

    test("Fireworks' prices start at an older copy that states their order, with today's ids for its Fast rows; the US price that changed does not", async () => {
      await firstRead();
      const { added, code } = await backfill({ [FIREWORKS]: { "20260718000000": FIREWORKS_PRICING_AUGUST, "20260819153344": withOrder(FIREWORKS_PRICING_AUGUST) } }, "2026-01-01");
      const august = "2026-08-19T15:33:44.000Z";
      expect(code).toBe(0);
      expect(starts(added, "accounts/fireworks/models/kimi-k3")).toEqual([["standard", null, 3, august], ["priority", null, 3.75, august]]);
      expect(starts(added, "accounts/fireworks/routers/kimi-k3-fast")).toEqual([["standard", null, 4.5, august]]);
      expect(starts(added, "accounts/fireworks/routers/kimi-k3-us")).toEqual([]);
      expect(new Set(added.map((r) => r.source))).toEqual(new Set([link(FIREWORKS, "20260819153344")]));
      expect(asked.filter((url) => url === MODES)).toHaveLength(1);
      expect(out).toContainEqual(expect.stringMatching(/^fireworks: skipped the copy .*20260718000000id_.*does not state/));
    });

    test("an id page that does not answer ends the walk and fails the run", async () => {
      await firstRead();
      const before = prices();
      const archive = io({ [FIREWORKS]: { "20260819153344": FIREWORKS_PRICING_AUGUST } }, LATER);
      const down = async (): Promise<string> => {
        throw new Error("answered 503");
      };
      expect(await main([file, "--history-since", "2026-01-01"], { ...archive, fetchText: down })).toBe(1);
      expect(err.join("\n")).toMatch(/^fireworks: stopped at the copy .*answered 503/m);
      expect(prices()).toEqual(before);
    });

    test("Groq's prices start at the oldest agreeing copy of its HTML page; cached input, which no copy gives, does not", async () => {
      const GROQ_HTML = "https://console.groq.com/docs/models";
      await firstRead();
      const { added, code } = await backfill({ [GROQ_HTML]: { "20260901000000": groqHtml("0.15", "0.60"), "20261101000000": groqHtml("0.33", "0.71"), "20261201000000": groqHtml("0.33", "0.71") } }, "2026-01-01");
      expect(code).toBe(0);
      const source = link(GROQ_HTML, "20261101000000");
      expect(added.map((r) => [r.vendor, r.model, r.kind, r.amount, r.valid_from, r.source])).toEqual([
        ["groq", "openai/gpt-oss-120b", "input", 0.33, "2026-11-01T00:00:00.000Z", source],
        ["groq", "openai/gpt-oss-120b", "output", 0.71, "2026-11-01T00:00:00.000Z", source],
      ]);
    });

    test("Groq's archived markdown gives input and output an earlier start, and cached input none", async () => {
      const GROQ = "https://console.groq.com/docs/models.md";
      await firstRead();
      expect(prices().find((r) => r.vendor === "groq" && r.kind === "cache_read")).toMatchObject({ model: "openai/gpt-oss-120b", amount: 0.165, valid_from: FIRST_READ });
      const { added, code } = await backfill({ [GROQ]: { "20260301000000": GROQ_MODELS } }, "2026-01-01");
      expect(code).toBe(0);
      expect(added.map((r) => [r.model, r.kind, r.valid_from])).toEqual([
        ["openai/gpt-oss-120b", "input", "2026-03-01T00:00:00.000Z"],
        ["openai/gpt-oss-120b", "output", "2026-03-01T00:00:00.000Z"],
        ["qwen/qwen3.8-27b", "input", "2026-03-01T00:00:00.000Z"],
        ["qwen/qwen3.8-27b", "output", "2026-03-01T00:00:00.000Z"],
      ]);
      expect(asked.every((url) => url.startsWith("https://web.archive.org/"))).toBe(true);
    });

    test("Together's prices start at the oldest copy that agrees", async () => {
      await firstRead();
      const { added } = await backfill({ [TOGETHER]: { "20260516020140": TOGETHER_MODELS.replaceAll("\\$0.17", "\\$0.10"), "20260608111817": TOGETHER_MODELS } }, "2026-01-01");
      expect(starts(added, "Qwen/Qwen3.5-9B")).toEqual([["standard", null, 0.17, "2026-06-08T11:18:17.000Z"]]);
      expect(starts(added, "stepfun-ai/Step-5")).toEqual([["standard", null, 1, "2026-05-16T02:01:40.000Z"]]);
    });
  });

  describe("DeepSeek, xAI, Z.ai and MiniMax", () => {
    const XAI = "https://docs.x.ai/developers/pricing";
    const standard = (rows: Row[], model: string) => inputOf(rows, model).filter((r) => r.region === null).map((r) => [r.valid_from, r.source]);

    test.each([
      ["deepseek", "https://api-docs.deepseek.com/quick_start/pricing.md", DEEPSEEK_PRICING, ["$1.98", "$1.99"]],
      ["minimax", "https://platform.minimax.io/docs/pricing/overview.md", MINIMAX_PRICING, ["$3.10", "$3.20"]],
      ["xai", `${XAI}.md`, XAI_PRICING, ["$2.50 | $0.40", "$2.60 | $0.40"]],
      ["zai", "https://docs.z.ai/guides/overview/pricing.md", ZAI_PRICING, ["$4.4", "$4.5"]],
    ] as const)("%s: a price starts at the oldest agreeing copy; another amount ends it, and an unreadable copy moves nothing", async (vendor, url, page, [from, to]) => {
      expect(page).toContain(from);
      await firstRead();
      const { added, code } = await backfill({ [url]: { "20260101000000": page, "20260201000000": page.replace(from, to), "20260301000000": page, "20260401000000": HTML } }, "2026-01-01");
      expect(code).toBe(0);
      expect(added.every((r) => r.vendor === vendor)).toBe(true);
      expect(added).toHaveLength(prices().filter((r) => r.vendor === vendor).length / 2);
      const starts = added.map((r) => r.valid_from);
      expect(new Set(starts)).toEqual(new Set(["2026-01-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z"]));
      expect(starts.filter((t) => t.startsWith("2026-03")).length).toBeLessThan(added.length / 2);
    });

    test("xAI's copies in markdown and as HTML are one series, and a copy that says nothing of a price neither moves nor ends it", async () => {
      await firstRead();
      const { added } = await backfill(
        { [`${XAI}.md`]: { "20261001000000": XAI_PRICING }, [XAI]: { "20260514000000": XAI_PRICING_DATA, "20260901000000": XAI_PRICING_HTML, "20261210000000": XAI_PRICING_HTML } },
        "2026-01-01",
      );
      expect(new Set(standard(added, "grok-4.20-0309-reasoning").map(([t]) => t))).toEqual(new Set(["2026-05-14T00:00:00.000Z"]));
      expect(standard(added, "grok-4.7")[0]).toEqual(["2026-09-01T00:00:00.000Z", link(XAI, "20260901000000")]);
      const priority = added.filter((r) => r.tier === "priority").map((r) => r.valid_from);
      expect(new Set(priority)).toEqual(new Set(["2026-10-01T00:00:00.000Z"]));
    });

    test.each([
      ["its long prices under other names", XAI_PRICING_DATA.replace(/PriceLongContext/g, "PriceLong"), "2026-03-01"],
      ["one kind of price under another name", XAI_PRICING_DATA.replaceAll("completionTextTokenPrice", "completionPrice"), "2026-03-01"],
      ["another model only", XAI_PRICING_DATA.replaceAll("grok-4.20-0309-reasoning", "grok-4.7"), "2026-01-01"],
    ])("a data copy that shows a model with %s", async (_, between, start) => {
      await firstRead();
      const { added } = await backfill({ [XAI]: { "20260101000000": XAI_PRICING_DATA, "20260201000000": between.replaceAll("$n12500", "$n190000"), "20260301000000": XAI_PRICING_DATA } }, "2026-01-01");
      const starts = added.filter((r) => r.model === "grok-4.20-0309-reasoning").map((r) => r.valid_from.slice(0, 10));
      expect(starts).toHaveLength(6);
      expect(new Set(starts)).toEqual(new Set([start]));
    });

    describe("a copy that words xAI's multipliers another way", () => {
      const DAYS = ["20260101000000", "20260201000000", "20260301000000"] as const;
      const reworded = XAI_PRICING.replace("The 2x multiplier applies", "A 2x multiplier applies").replace("**20% off standard rates**", "**20%-50% off standard rates**").replace("The 1.1x multiplier applies", "A 1.1x multiplier applies");
      /** The start of each input price of a model for short prompts, by its tier and region, with this page as the copy between two of today's page. */
      const startsWith = async (between: string, model: string) => {
        await firstRead();
        const { added } = await backfill({ [`${XAI}.md`]: { [DAYS[0]]: XAI_PRICING, [DAYS[1]]: between, [DAYS[2]]: XAI_PRICING } }, "2026-01-01");
        const rows = added.filter((r) => r.model === model && r.kind === "input" && r.prompt_up_to !== null);
        return Object.fromEntries(rows.map((r) => [`${r.tier}${r.region ? ` ${r.region}` : ""}`, r.valid_from.slice(0, 10)]));
      };
      const row = (model: string) => new RegExp(`^\\| \\[?${model.replaceAll(".", "\\.")}.*\\n`, "m");
      const priced = (page: string, model: string, amount: string) => page.replace(row(model), (line) => line.replace(/\$[\d.]+/, amount));

      test.each([
        ["grok-4.20-0309-reasoning", ["standard", "priority"]],
        ["grok-4.7", ["standard", "batch", "priority", "standard us"]],
      ])("ends each derived price of %s where it shows another standard price", async (model, conditions) => {
        const between = priced(reworded, model, "$9.00");
        expect(between).toContain("$9.00");
        expect(await startsWith(between, model)).toEqual(Object.fromEntries(conditions.map((condition) => [condition, "2026-03-01"])));
      });

      test("neither moves nor ends one where it shows today's standard price", async () => {
        expect(await startsWith(reworded, "grok-4.7")).toEqual({ standard: "2026-01-01", batch: "2026-01-01", priority: "2026-01-01", "standard us": "2026-01-01" });
      });

      test("ends a derived price with the standard one where its table leaves the model out", async () => {
        expect(await startsWith(reworded.replace(new RegExp(row("grok-4.20-0309-reasoning"), "gm"), ""), "grok-4.20-0309-reasoning")).toEqual({ standard: "2026-03-01", priority: "2026-03-01" });
      });

      test("ends a derived price where another multiplier makes the same product of another standard price", async () => {
        const between = priced(XAI_PRICING, "grok-4.20-0309-reasoning", "$0.625").replace("billed at a **2x**", "billed at a **4x**").replace("**2x** standard rates |", "**4x** standard rates |").replace("The 2x multiplier", "The 4x multiplier");
        expect(await startsWith(between, "grok-4.20-0309-reasoning")).toEqual({ standard: "2026-03-01", priority: "2026-03-01" });
      });
    });

    test("Z.ai's ids are today's, read once, and the vendor stops when they cannot be read", async () => {
      await firstRead();
      const archive = { "https://docs.z.ai/guides/overview/pricing.md": { "20260105000000": ZAI_PRICING, "20260205000000": ZAI_PRICING } };
      const failing = io(archive, LATER);
      failing.fetchText = async () => { throw new Error("answered 500"); };
      const before = prices().length;
      expect(await main([file, "--history-since", "2026-01-01"], failing)).toBe(1);
      expect(prices()).toHaveLength(before);
      expect(err).toEqual([expect.stringMatching(/^zai: stopped at the copy .*answered 500$/)]);
      const { added } = await backfill(archive, "2026-01-01");
      expect(standard(added, "glm-5.4").map(([t]) => t)).toEqual(["2026-01-05T00:00:00.000Z"]);
      expect(asked.filter((url) => !url.startsWith("https://web.archive.org/"))).toEqual(["https://docs.z.ai/api-reference/llm/chat-completion.md", "https://docs.z.ai/api-reference/tools/layout-parsing.md"]);
    });
  });

  test("a file that does not exist is an error", async () => {
    expect(await main([file, "--history-since", "2026-11-01"], io({}, LATER))).toBe(1);
    expect(err[0]).toContain("does not exist");
  });
});

describe("fetching from the archive", () => {
  const answers = (...responses: Response[]) => {
    let calls = 0;
    return { get: async () => responses[calls++]!, calls: () => calls };
  };

  test("a compressed body that is not declared as such is read as text", async () => {
    expect(await fetchArchived("u", answers(new Response(Bun.gzipSync("# Pricing"))).get)).toBe("# Pricing");
    expect(await fetchArchived("u", answers(new Response("# Pricing")).get)).toBe("# Pricing");
  });

  test("a busy or failing archive is asked once more", async () => {
    for (const status of [429, 503]) {
      const once = answers(new Response("", { status }), new Response("ok"));
      expect(await fetchArchived("u", once.get, 0)).toBe("ok");
      const twice = answers(new Response("", { status }), new Response("", { status }), new Response("ok"));
      await expect(fetchArchived("u", twice.get, 0)).rejects.toThrow(`answered ${status} twice`);
      expect(twice.calls()).toBe(2);
    }
  });

  test("a redirect to the same copy, under the address with a slash at its end, is that copy", async () => {
    const asked = link("https://x.test/pricing", "20261221220854");
    const redirectedTo = (url: string) => Object.defineProperties(new Response("# Pricing"), { redirected: { value: true }, url: { value: url } });
    expect(await fetchArchived(asked, answers(redirectedTo(`${asked}/`)).get)).toBe("# Pricing");
    await expect(fetchArchived(asked, answers(redirectedTo(link("https://x.test/pricing/", "20261221220855"))).get)).rejects.toThrow(UnreadableCopy);
  });

  test("a missing copy, a redirect to another copy and bytes that are not text are unreadable", async () => {
    const redirected = new Response("# Pricing");
    Object.defineProperty(redirected, "redirected", { value: true });
    for (const response of [new Response("", { status: 404 }), redirected, new Response(new Uint8Array([0xff, 0xfe, 0x00]))]) {
      const error = await fetchArchived("u", answers(response).get).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UnreadableCopy);
    }
  });
});
