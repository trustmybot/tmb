// Mistral's model pages (markdown): the list of models links a page per model, which names the ids its API takes and
// the model's prices. The "Aliases" line is not read: it also holds names of the documentation's own pages.
import { parseDollars } from "./amounts.ts";
import { columns, readTable } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";
import type { Fetch } from "./vendors.ts";

export const MODELS_URL = "https://docs.mistral.ai/models.md";

const PAGES_AT_ONCE = 5;
const KIND_OF_TYPE: Record<string, Key["kind"]> = { input: "input", "cached input": "cache_read", cached: "cache_read", output: "output" };
const PER_MILLION = "/M Tokens";
/** What a page says in place of a price table. */
const NO_PRICES = ["Free.", "Self-hosted."];

type Prices = Partial<Record<Key["kind"], number>>;
type Model = { name: string; ids: string[]; prices: Prices } | { name: string; skipped: string };

function pageUrls(list: string): string[] {
  const paths = [...list.matchAll(/\]\((\/models\/[a-z0-9.-]+\.md)\)/g)].map((m) => m[1]!);
  if (paths.length === 0) throw new Error("the list of models links no model page");
  return [...new Set(paths)].map((path) => new URL(path, MODELS_URL).href);
}

/** The value of a "- **Name:** value" line of the overview, or null. */
function fact(page: string, name: string): string | null {
  return new RegExp(`^- \\*\\*${name}:\\*\\* (.+)$`, "m").exec(page)?.[1]!.trim() ?? null;
}

function idsOf(line: string, name: string): string[] {
  return line.split(", ").map((quoted) => {
    const id = /^`([a-z0-9][a-z0-9._-]*)`$/.exec(quoted)?.[1];
    if (id === undefined) throw new Error(`${name}: cannot read a model id from "${quoted}"`);
    return id;
  });
}

function pricesOf(section: string, name: string): Prices {
  const lines = section.split("\n");
  const start = lines.findIndex((line) => line.trimStart().startsWith("|"));
  const table = readTable(lines, start);
  if (!table) throw new Error(`${name}: no price table under "Pricing"`);
  const at = columns(table.headers, ["type", "usd", "eur", "unit"], name);
  const prices: Prices = {};
  for (const row of table.rows) {
    const type = row[at.type!]!;
    const kind = KIND_OF_TYPE[type.toLowerCase()];
    if (!kind || kind in prices) throw new Error(`${name}: ${kind ? "second" : "unknown"} price type "${type}"`);
    if (row[at.unit!] !== PER_MILLION) throw new Error(`${name} ${type}: the unit is "${row[at.unit!]}", expected "${PER_MILLION}"`);
    prices[kind] = parseDollars(row[at.usd!]!, `${name} ${type}`);
  }
  if (prices.input === undefined || prices.output === undefined) throw new Error(`${name}: no input price or no output price`);
  return prices;
}

function readModel(page: string, url: string): Model {
  const name = /^# (.+)$/m.exec(page)?.[1]!.trim();
  if (!name || fact(page, "Status") === null) throw new Error(`${url} is not a model page we know`);
  const pricing = /^## Pricing\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(page)?.[1]!.trim();
  if (pricing === undefined) return { name, skipped: "its page has no price" };
  if (NO_PRICES.includes(pricing)) return { name, skipped: `its page says "${pricing}" in place of a price per token` };
  const ids = fact(page, "API model IDs");
  if (ids === null) return { name, skipped: "its page names no id of the API" };
  const [input, output] = ["Input", "Output"].map((side) => fact(page, `${side} modalities`)?.split(", "));
  if (!input || !output) throw new Error(`${name}: its page does not say what goes in and out`);
  if (!input.includes("Text") || !output.includes("Text") || input.includes("Audio")) return { name, skipped: `not a text model: ${input.join(", ")} in, ${output.join(", ")} out` };
  return { name, ids: idsOf(ids, name), prices: pricesOf(pricing, name) };
}

/** The prices of the models whose pages are given; an id two pages give different prices is skipped. */
export function parseMistral(pages: readonly { url: string; text: string }[]): ParsedVendor {
  const out = new Collector();
  const byId = new Map<string, { name: string; prices: Prices }[]>();
  for (const { url, text } of pages) {
    const model = readModel(text, url);
    if ("skipped" in model) out.skip(model.name, model.skipped);
    else for (const id of new Set(model.ids)) byId.set(id, [...(byId.get(id) ?? []), model]);
  }
  for (const [id, models] of byId) {
    if (new Set(models.map(({ prices }) => JSON.stringify(Object.entries(prices).sort()))).size > 1) {
      out.skip(id, `the pages of ${models.map(({ name }) => name).join(" and ")} give it different prices`);
      continue;
    }
    for (const [kind, amount] of Object.entries(models[0]!.prices)) out.add({ model: id, kind: kind as Key["kind"], tier: "standard" }, [{ from: null, amount }]);
  }
  const parsed = out.result();
  if (parsed.listed.length === 0) throw new Error("no model page has a price");
  return parsed;
}

/** Reads the list, then a few model pages at a time; one that cannot be read fails the whole read, so no model is lost silently. */
export async function readMistral(fetchText: Fetch): Promise<ParsedVendor> {
  const urls = pageUrls(await fetchText(MODELS_URL));
  const pages: { url: string; text: string }[] = [];
  for (let i = 0; i < urls.length; i += PAGES_AT_ONCE) {
    pages.push(...(await Promise.all(urls.slice(i, i + PAGES_AT_ONCE).map(async (url) => ({ url, text: await fetchText(url) })))));
  }
  return parseMistral(pages);
}
