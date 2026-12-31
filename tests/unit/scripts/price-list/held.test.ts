// The run is red on the day an OpenRouter price is first held back, and names it without being red after that.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { main, type Io } from "../../../../scripts/price-list/index.ts";
import { parseFile } from "../../../../scripts/price-list/file.ts";
import { OPENAI_PRICING, OPENROUTER_MODELS, SAVED_PAGES } from "./fixtures.ts";

setDefaultTimeout(30_000);

const MODELS_URL = "https://openrouter.ai/api/v1/models";
const OPENAI_URL = "https://developers.openai.com/api/docs/pricing.md";
const day = (n: number) => `2026-12-${n}T17:17:00.000Z`;
type Pages = Record<string, string | Error>;

/** OpenRouter's saved model list with these prices set, by model id. */
function openrouter(prices: Record<string, Record<string, string>>): Pages {
  const data = (JSON.parse(OPENROUTER_MODELS) as { data: { id: string; pricing: Record<string, unknown> }[] }).data;
  for (const [id, pricing] of Object.entries(prices)) Object.assign(data.find((m) => m.id === id)!.pricing, pricing);
  return { [MODELS_URL]: JSON.stringify({ data }) };
}
const m0 = (prompt: string) => openrouter({ "filler/m0": { prompt } });
const JUMP = m0("0.00002");
/** The saved model list without filler/m0. */
const WITHOUT_M0: Pages = {
  [MODELS_URL]: JSON.stringify({ data: (JSON.parse(OPENROUTER_MODELS) as { data: { id: string }[] }).data.filter((m) => m.id !== "filler/m0") }),
};
const UNREAD: Pages = { [MODELS_URL]: new Error("answered 503") };

/** A price file as the read of December 21 leaves it, and a run on it. */
async function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "price-list-held-"));
  const file = path.join(dir, "prices.json");
  const heldFile = path.join(dir, "held.json");
  /** Runs the script and gives its exit code and what it printed on stderr. */
  const run = async (n: number, pages: Pages = {}, ...args: string[]) => {
    const err: string[] = [];
    const io: Io = {
      fetchText: async (url) => {
        const page = pages[url] ?? SAVED_PAGES[url]!;
        if (page instanceof Error) throw page;
        return page;
      },
      fetchArchived: async (url) => {
        throw new Error(`no copy of ${url}`);
      },
      now: () => new Date(day(n)),
      out: () => {},
      err: (l) => err.push(l),
    };
    return { code: await main([file, ...args], io), err };
  };
  await run(21);
  const rows = () => parseFile(readFileSync(file, "utf8"), file).prices.filter((r) => r.vendor === "openrouter");
  const known = () => JSON.parse(readFileSync(heldFile, "utf8")) as Record<string, unknown>[];
  return { heldFile, run, rows, known, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const line = (amounts: string, since: string) =>
  `openrouter: held back filler/m0 input (standard) ${amounts}, ${since}; nothing is written for this model: check the page, then run with --accept openrouter`;

describe("a held-back price", () => {
  test("is red on the first day, and named without being red on the second", async () => {
    const t = await setup();
    const before = t.rows();
    expect(await t.run(22, JUMP)).toEqual({ code: 1, err: [line("1 -> 20", "new on 2026-12-22")] });
    expect(await t.run(23, JUMP)).toEqual({ code: 0, err: [line("1 -> 20", "known since 2026-12-22")] });
    expect(t.rows()).toEqual(before);
    expect(t.known()).toEqual([
      { model: "filler/m0", kind: "input", cache_ttl: null, tier: "standard", prompt_over: null, prompt_up_to: null, region: null, was: 1, is: 20, since: day(22) },
    ]);
    t.done();
  });

  test("stays the known one when its amount moves again, and the line shows the current amount", async () => {
    const t = await setup();
    await t.run(22, JUMP);
    expect(await t.run(23, m0("0.00003"))).toEqual({ code: 0, err: [line("1 -> 30", "known since 2026-12-22")] });
    expect(t.known()).toMatchObject([{ is: 30, since: day(22) }]);
    t.done();
  });

  test("is new again when it jumps after it moved back", async () => {
    const t = await setup();
    await t.run(22, JUMP);
    expect(await t.run(23)).toEqual({ code: 0, err: [] });
    expect(t.known()).toEqual([]);
    expect(await t.run(24, JUMP)).toEqual({ code: 1, err: [line("1 -> 20", "new on 2026-12-24")] });
    t.done();
  });

  test("is held back again, as new, when its model was missing and returns at a jump from its last known amount", async () => {
    const t = await setup();
    expect((await t.run(22, JUMP)).code).toBe(1);
    expect(await t.run(23, WITHOUT_M0)).toEqual({ code: 0, err: [] });
    expect(t.known()).toEqual([]);
    const ended = t.rows();
    expect(ended.filter((r) => r.model === "filler/m0" && r.valid_from === day(23)).map((r) => r.amount)).toEqual([null, null]);
    expect(await t.run(24, JUMP)).toEqual({ code: 1, err: [line("1 -> 20", "new on 2026-12-24")] });
    expect(t.rows()).toEqual(ended);
    expect(await t.run(25, JUMP)).toEqual({ code: 0, err: [line("1 -> 20", "known since 2026-12-24")] });
    expect(t.rows()).toEqual(ended);
    t.done();
  });

  test("gets its row without --accept when its model was missing and returns at a plausible amount", async () => {
    const t = await setup();
    await t.run(22, JUMP);
    await t.run(23, WITHOUT_M0);
    expect(await t.run(24, m0("0.000002"))).toEqual({ code: 0, err: [] });
    expect(t.rows().filter((r) => r.model === "filler/m0" && r.kind === "input").at(-1)).toMatchObject({ amount: 2, valid_from: day(24) });
    t.done();
  });

  test("does not hide another price of the same model that jumps later", async () => {
    const t = await setup();
    await t.run(22, JUMP);
    const both = await t.run(23, openrouter({ "filler/m0": { prompt: "0.00002", completion: "0.0005" } }));
    expect(both.code).toBe(1);
    expect(both.err).toHaveLength(2);
    expect(both.err).toContain(line("1 -> 20", "known since 2026-12-22"));
    expect(both.err.find((l) => l.includes("m0 output"))).toContain("new on 2026-12-23");
    t.done();
  });

  test("does not hide another source that fails", async () => {
    const t = await setup();
    await t.run(22, JUMP);
    const run = await t.run(23, { ...JUMP, [OPENAI_URL]: OPENAI_PRICING.replace("| gpt-4.1 | $2.00 |", "| gpt-4.1 | $25.00 |") });
    expect(run.code).toBe(1);
    expect(run.err.some((l) => l.startsWith("openai: refused"))).toBe(true);
    expect(run.err).toContain(line("1 -> 20", "known since 2026-12-22"));
    t.done();
  });

  const unread: [string, Pages][] = [
    ["cannot be read", UNREAD],
    ["is refused whole", openrouter({ "filler/m0": { prompt: "0.00002" }, "filler/m1": { prompt: "0.00002" }, "filler/m2": { prompt: "0.00002" } })],
  ];
  for (const [name, pages] of unread) {
    test(`stays known, and is named, on a day OpenRouter ${name}`, async () => {
      const t = await setup();
      await t.run(22, JUMP);
      const before = readFileSync(t.heldFile, "utf8");
      const run = await t.run(23, pages);
      expect(run.code).toBe(1);
      expect(run.err).toHaveLength(2);
      expect(run.err[1]).toBe(line("1 -> 20", "known since 2026-12-22, not read today"));
      expect(readFileSync(t.heldFile, "utf8")).toBe(before);
      expect((await t.run(24, JUMP)).code).toBe(0);
      t.done();
    });
  }

  test("gets its row and leaves held.json only with --accept openrouter", async () => {
    const t = await setup();
    const before = t.rows().length;
    await t.run(22, JUMP);
    await t.run(23, JUMP, "--accept", "openai");
    expect(t.rows()).toHaveLength(before);
    expect(t.known()).toHaveLength(1);
    expect(await t.run(24, JUMP, "--accept", "openrouter")).toEqual({ code: 0, err: [] });
    expect(t.rows().slice(before)).toMatchObject([{ model: "filler/m0", kind: "input", amount: 20 }]);
    expect(t.known()).toEqual([]);
    expect(await t.run(25, JUMP)).toEqual({ code: 0, err: [] });
    t.done();
  });
});

describe("held.json", () => {
  const damage: [string, (text: string) => string][] = [
    ["not JSON", () => "{"],
    ["not a list", () => "{}\n"],
    ["an entry with an unknown kind", (text) => text.replace('"kind":"input"', '"kind":"inputs"')],
    ["an entry without a time", (text) => text.replace(/,"since":"[^"]*"/, "")],
    ["an entry whose amount is text", (text) => text.replace('"is":20', '"is":"20"')],
  ];
  for (const [name, edit] of damage) {
    test(`${name}: is named, makes the run red once and is written anew`, async () => {
      const t = await setup();
      await t.run(22, JUMP);
      writeFileSync(t.heldFile, edit(readFileSync(t.heldFile, "utf8")));
      const run = await t.run(23, JUMP);
      expect(run.code).toBe(1);
      expect(run.err[0]).toContain(t.heldFile);
      expect(run.err.slice(1)).toEqual([line("1 -> 20", "new on 2026-12-23")]);
      expect((await t.run(24, JUMP)).code).toBe(0);
      t.done();
    });
  }

  test("a damaged one is red once even when no price is held back", async () => {
    const t = await setup();
    writeFileSync(t.heldFile, "{");
    expect((await t.run(22)).code).toBe(1);
    expect(t.known()).toEqual([]);
    expect(await t.run(23)).toEqual({ code: 0, err: [] });
    t.done();
  });

  test("is not made before a price is held back, nor touched by --history-since", async () => {
    const t = await setup();
    expect(existsSync(t.heldFile)).toBe(false);
    writeFileSync(t.heldFile, "{");
    await t.run(22, {}, "--history-since", "2026-12-20");
    expect(readFileSync(t.heldFile, "utf8")).toBe("{");
    t.done();
  });
});
