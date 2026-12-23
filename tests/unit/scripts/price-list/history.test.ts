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
import { ANTHROPIC_DEPRECATIONS, ANTHROPIC_PRICING, ECB_FEED, GOOGLE_PRICING, OPENAI_PRICING, OPENROUTER_MODELS } from "./fixtures.ts";

setDefaultTimeout(30_000);

const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing.md";
const DEPRECATIONS = "https://platform.claude.com/docs/en/about-claude/model-deprecations.md";
const OPENAI = "https://developers.openai.com/api/docs/pricing.md";
const GOOGLE = "https://ai.google.dev/gemini-api/docs/pricing.md.txt";
const CURRENT: Record<string, string> = {
  [ANTHROPIC]: ANTHROPIC_PRICING,
  [DEPRECATIONS]: ANTHROPIC_DEPRECATIONS,
  [OPENAI]: OPENAI_PRICING,
  [GOOGLE]: GOOGLE_PRICING,
  "https://openrouter.ai/api/v1/models": OPENROUTER_MODELS,
  "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml": ECB_FEED("2026-12-19"),
};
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

function io(archive: Archive, time: string, current = CURRENT): Io {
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
    expect(out.filter((l) => l.startsWith("openai: skipped the copy of"))).toEqual([expect.stringContaining("2026-12-05T00:00:00.000Z")]);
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
    await main([file], io({}, "2026-12-22T08:00:00.000Z", { ...CURRENT, [OPENAI]: grown }));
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
    expect(err).toEqual([expect.stringMatching(/^openai: stopped at the copy of 2026-12-05T00:00:00.000Z.*answered 503 twice$/)]);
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

  test("a missing copy, a redirect to another copy and bytes that are not text are unreadable", async () => {
    const redirected = new Response("# Pricing");
    Object.defineProperty(redirected, "redirected", { value: true });
    for (const response of [new Response("", { status: 404 }), redirected, new Response(new Uint8Array([0xff, 0xfe, 0x00]))]) {
      const error = await fetchArchived("u", answers(response).get).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UnreadableCopy);
    }
  });
});
