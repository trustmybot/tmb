// xAI's pricing page (markdown): the "Text API Pricing" table, and the batch, priority and US prices the page gives
// as a multiplier of it. The page says of no two multipliers that they hold together, so none are combined. Its image,
// video, voice and tool prices are not read.
import { parseDollars, round } from "./amounts.ts";
import { asMarkdown, isHtml } from "./html.ts";
import { cellText, columns, tableUnder } from "./markdown.ts";
import { Collector, type Key, keyId, type ParsedVendor } from "./types.ts";

/** Redirects to docs.grok.com. */
export const PRICING_URL = "https://docs.x.ai/developers/pricing.md";

const HEADING = "Text API Pricing";
const PRICE_COLUMNS: Record<string, Key["kind"]> = { "input / 1m tokens": "input", "cached input / 1m tokens": "cache_read", "output / 1m tokens": "output" };

type Price = Pick<Key, "model" | "kind" | "prompt_over" | "prompt_up_to"> & { amount: number };
/** Percent, so the products are exact: 80 for 20% off. `models`: null for every model of the table. */
type Multiplier = { percent: number; models: readonly string[] | null };

/** The id and the prompt sizes of "grok-4.7 (< 200k prompt tokens)" or "grok-5-beta (Beta) (< 256k prompt tokens)". A range leaves out its lower bound and holds its upper one, so 200k itself is over 199,999. */
function readModel(text: string): Pick<Key, "model" | "prompt_over" | "prompt_up_to"> {
  const m = /^([a-z0-9][a-z0-9._-]*)(?: \(Beta\))?(?: \(([<≥]) (\d+)k prompt tokens\))?$/.exec(text);
  if (!m) throw new Error(`cannot read a model id from "${text}"`);
  const below = m[3] === undefined ? null : Number(m[3]) * 1000 - 1;
  return { model: m[1]!, prompt_over: m[2] === "≥" ? below : null, prompt_up_to: m[2] === "<" ? below : null };
}

/** A price cell. A promotional price is left out: the page gives the list price beside it, "$1.00 (list price $2.00)". */
function readPrice(text: string, what: string): number {
  const promotion = /^(\$\S+) \(list price (\$\S+)\)$/.exec(text);
  if (!promotion) return parseDollars(text, what);
  parseDollars(promotion[1]!, what);
  return parseDollars(promotion[2]!, what);
}

function textPrices(text: string): Price[] {
  const table = tableUnder(text, HEADING);
  const at = columns(table.headers, ["model", "context", ...Object.keys(PRICE_COLUMNS)], HEADING);
  if (table.rows.length === 0) throw new Error(`no model under "${HEADING}"`);
  return table.rows.flatMap((row) => {
    const key = readModel(cellText(row[at.model!]!));
    return Object.entries(PRICE_COLUMNS).map(([column, kind]) => ({ ...key, kind, amount: readPrice(cellText(row[at[column]!]!), `${key.model} ${column}`) }));
  });
}

/** The lines under a heading of the second level, without marks; its case has changed before. */
function section(text: string, heading: string): string[] {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l.startsWith("## ") && l.slice(3).trim().toLowerCase() === heading.toLowerCase());
  if (at < 0) throw new Error(`the heading "${heading}" is gone`);
  const length = lines.slice(at + 1).findIndex((l) => l.startsWith("## "));
  return lines.slice(at + 1, length < 0 ? undefined : at + 1 + length).map(cellText);
}

function mustSay(lines: readonly string[], sentence: string, heading: string): void {
  if (!lines.some((l) => l.includes(sentence))) throw new Error(`${heading}: the page no longer says "${sentence}"`);
}

/** The factor in the row "Token pricing | Standard rates | 2x standard rates", as written. */
function statedFactor(lines: readonly string[], heading: string): string {
  const factor = lines.map((l) => /^\|\s*Token pricing\s*\|\s*Standard rates\s*\|\s*(\d+(?:\.\d+)?)x standard rates\s*\|$/.exec(l)?.[1]).find((f) => f !== undefined);
  if (factor === undefined) throw new Error(`${heading}: cannot read the multiplier of the token prices`);
  return factor;
}

/** What stands between the last two bars of a table row; "" in any other line. */
const lastCell = (line: string): string => (line.endsWith("|") ? line.slice(line.lastIndexOf("|", line.length - 2) + 1, -1) : "");

const MODEL_ID = /^grok-[a-z0-9._-]+$/;

/** The models under each "20% off standard rates", or in a row of the page's HTML, "grok-4.7 grok-4.6 | 20%". */
function batch(text: string): Multiplier[] {
  const heading = "Batch API pricing";
  const lines = section(text, heading);
  mustSay(lines, "The batch discount applies to all token types — input tokens, output tokens, cached tokens, and reasoning tokens.", heading);
  const found: { percent: number; models: string[] }[] = [];
  let list: string[] | null = null;
  for (const line of lines) {
    const off = /^(\d+)% off standard rates$/.exec(line);
    const row = /^\| ((?:grok-\S+ )+)\| (\d+)% \|$/.exec(line);
    if (off) found.push({ percent: 100 - Number(off[1]), models: (list = []) });
    else if (row) found.push({ percent: 100 - Number(row[2]), models: row[1]!.trim().split(" ") });
    else if (line.startsWith("- ") && list) list.push(line.slice(2).trim());
    else if (line !== "") list = null;
  }
  const models = found.flatMap((f) => f.models);
  const bad = models.find((id) => !MODEL_ID.test(id));
  if (bad !== undefined) throw new Error(`${heading}: cannot read a model id from "${bad}"`);
  if (models.length === 0 || found.some((f) => f.models.length === 0)) throw new Error(`${heading}: cannot read which models have a discount`);
  return found;
}

function priority(text: string): Multiplier[] {
  const heading = "Priority processing pricing";
  const lines = section(text, heading);
  const factor = statedFactor(lines, heading);
  mustSay(lines, "gives text requests higher scheduling priority", heading);
  mustSay(lines, `The ${factor}x multiplier applies to all token types — input, output, cached, and reasoning.`, heading);
  return [{ percent: round(Number(factor) * 100), models: null }];
}

function usRegion(text: string): Multiplier[] {
  const heading = "US regional endpoint pricing";
  const lines = section(text, heading);
  const factor = statedFactor(lines, heading);
  mustSay(lines, `The ${factor}x multiplier applies to input, output, and cached input tokens, including long-context rates.`, heading);
  const named = lines.map((l) => /^ Currently (.+) only $/.exec(lastCell(l))?.[1]).find((n) => n !== undefined);
  const models = named?.split(/, and |, | and /) ?? [];
  if (models.length === 0 || !models.every((id) => MODEL_ID.test(id))) throw new Error(`${heading}: cannot read which models it serves`);
  return [{ percent: round(Number(factor) * 100), models }];
}

/** The conditions the page prices by a multiplier. */
const MULTIPLIED: { tier: Key["tier"]; region: Key["region"]; read: (text: string) => Multiplier[] }[] = [
  { tier: "batch", region: null, read: batch },
  { tier: "priority", region: null, read: priority },
  { tier: "standard", region: "us", read: usRegion },
];

function addMultiplied(out: Collector, prices: readonly Price[], { tier, region, read }: (typeof MULTIPLIED)[number], text: string): void {
  for (const { percent, models } of read(text)) {
    for (const { amount, ...key } of prices) {
      if (models === null || models.includes(key.model)) out.add({ ...key, tier, region }, [{ from: null, amount: round((amount * percent) / 100) }]);
    }
  }
}

function standard(prices: readonly Price[]): Collector {
  const out = new Collector();
  for (const { amount, ...key } of prices) out.add({ ...key, tier: "standard" }, [{ from: null, amount }]);
  return out;
}

export function parseXai(text: string): ParsedVendor {
  const prices = textPrices(text);
  const out = standard(prices);
  for (const condition of MULTIPLIED) addMultiplied(out, prices, condition, text);
  return out.result();
}

/** The data the page's HTML held until July 2026: a price is in hundredths of a cent per million tokens, "$n12500" for $1.25. */
const MODEL_DATA = '"$typeName":"auth_mgmt.LanguageModel"';
const DATA_FIELDS: [kind: Key["kind"], short: string, long: string][] = [
  ["input", "promptTextTokenPrice", "promptTextTokenPriceLongContext"],
  ["cache_read", "cachedPromptTokenPrice", "cachedPromptTokenPriceLongContext"],
  ["output", "completionTextTokenPrice", "completionTokenPriceLongContext"],
];

/** `unreadable`: the models the copy shows without a price for each kind and prompt size that can be read. */
type CopyPrices = { prices: Price[]; unreadable: ReadonlySet<string> };

/**
 * The prices in the page's data, which lists a model once per place that serves it. A model without a price for long
 * prompts has no limit. One that is only partly readable gives no price at all.
 */
function dataPrices(html: string): CopyPrices {
  const unreadable = new Set<string>();
  const prices = html.replaceAll('\\"', '"').split(MODEL_DATA).slice(1).flatMap((data) => {
    const model = /^,"name":"([a-z0-9][a-z0-9._-]*)"/.exec(data)?.[1];
    if (model === undefined) throw new Error("cannot read a model id in the page's data");
    const number = (field: string): number | null => {
      const value = new RegExp(`"${field}":"\\$n(\\d+)"`).exec(data)?.[1];
      return value === undefined ? null : Number(value);
    };
    const threshold = number("longContextThreshold") || null;
    return DATA_FIELDS.flatMap(([kind, shortField, longField]): Price[] => {
      const [short, long] = [number(shortField), number(longField)];
      if (short === null || (long !== null) !== (threshold !== null)) {
        unreadable.add(model);
        return [];
      }
      const below = threshold === null ? null : threshold - 1;
      const price: Price = { model, kind, prompt_over: null, prompt_up_to: below, amount: short / 10_000 };
      return long === null ? [price] : [price, { ...price, prompt_over: below, prompt_up_to: null, amount: long / 10_000 }];
    });
  });
  return { prices: prices.filter(({ model }) => !unreadable.has(model)), unreadable };
}

/** The table of the page's HTML since then: a model per row, with its prices for short prompts, then those for long ones. */
function htmlPrices(text: string): Price[] {
  const heading = "Text API";
  const table = tableUnder(text, heading);
  const names = table.rows[0]?.map((cell, i) => `${table.headers[i]} ${cell}`.toLowerCase());
  const expected = ["model model", "context context", ...["short", "long"].flatMap((size) => ["input", "cached", "output"].map((kind) => `${size} context ${kind}`))];
  if (names?.join("|") !== expected.join("|")) throw new Error(`${heading}: unknown table shape, headers are [${names?.join(" | ")}]`);
  return table.rows.slice(1).flatMap(([name, , ...cells]) => {
    const m = /^([a-z0-9][a-z0-9._-]*) ?Long context ≥ (\d+)k tokens$/.exec(cellText(name!));
    if (!m) throw new Error(`cannot read a model id from "${name}"`);
    const below = Number(m[2]) * 1000 - 1;
    return cells.map((cell, i): Price => ({
      model: m[1]!,
      kind: DATA_FIELDS[i % 3]![0],
      prompt_over: i < 3 ? null : below,
      prompt_up_to: i < 3 ? below : null,
      amount: parseDollars(cellText(cell), `${m[1]} ${expected[i + 2]}`),
    }));
  });
}

/**
 * Reads an archived copy: the page in markdown or as HTML. Where it does not state a multiplier in today's words, it
 * says nothing of those prices, as long as it shows the standard price they are worked out from. Nor does the HTML of a
 * model it leaves out: since December 2026 it shows the newest only. A model it shows but that cannot be read in full
 * is not left out: the copy may show another price.
 */
export function parseArchivedXai(page: string): ParsedVendor {
  const text = asMarkdown(page);
  const inData = isHtml(page) && page.includes(MODEL_DATA.replaceAll('"', '\\"'));
  const { prices, unreadable }: CopyPrices = inData ? dataPrices(page) : { prices: isHtml(page) ? htmlPrices(text) : textPrices(text), unreadable: new Set() };
  const out = standard(prices);
  const shown = new Set(out.result().listed.map(({ key }) => keyId(key)));
  const unread = MULTIPLIED.filter((condition) => {
    try {
      addMultiplied(out, prices, condition, text);
      return false;
    } catch {
      return true;
    }
  });
  const models = new Set([...prices.map((price) => price.model), ...unreadable]);
  const isUnread = (key: Key): boolean => unread.some(({ tier, region }) => key.tier === tier && key.region === region);
  const baseOf = (key: Key): Key | null => (key.tier === "standard" && key.region === null ? null : { ...key, tier: "standard", region: null });
  const showsBase = (key: Key): boolean => shown.has(keyId(baseOf(key) ?? key));
  return { ...out.result(), baseOf, isSilentOn: (key) => (isHtml(page) && !models.has(key.model)) || (isUnread(key) && showsBase(key)) };
}
