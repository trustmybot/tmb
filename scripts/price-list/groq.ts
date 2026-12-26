// Groq's model page (markdown): the production and preview tables, and the discount on cached input that the prompt
// caching page gives for the models it names. An archived copy of the model page, in markdown or as HTML, is read without
// cached input: the page does not state it, and today's caching page does not say what it cost then.
import { parseDollars, round } from "./amounts.ts";
import { textsIn } from "./anthropic-html.ts";
import { isHtml } from "./html.ts";
import { cellText, columns, tableUnder } from "./markdown.ts";
import { Collector, type ParsedVendor } from "./types.ts";

export const MODELS_URL = "https://console.groq.com/docs/models.md";
export const HTML_URL = "https://console.groq.com/docs/models";
export const CACHING_URL = "https://console.groq.com/docs/prompt-caching.md";

const CACHED_MODELS = "[Supported Models](#supported-models)";
const HEADINGS = ["[Production Models](#production-models)", "[Preview Models](#preview-models)"];
const PRICE = "price per 1m tokens";
const COLUMNS = ["model id", "speed (t/sec)", PRICE, "rate limits (developer plan)", "context window (tokens)", "max completion tokens", "max file size"];
const NO_TOKEN_PRICE: [RegExp, string][] = [
  [/^Contact ?Sales$/, "its price is on request"],
  [/^\$[\d.]+ per hour$/, "priced per hour"],
  [/^\$[\d.]+ per 1M characters$/, "priced per character"],
];

/** The id in the link of "[![maker](logo)name](/docs/model/id)id", which the text after the link must repeat. */
function readId(cell: string): string {
  const m = /\]\(\/docs\/model\/([a-z0-9][a-z0-9._/-]*)\)(?:Enterprise)?(.+)$/.exec(cell);
  if (!m || m[1] !== m[2]) throw new Error(`cannot read a model id from "${cell.slice(-120)}"`);
  return m[1]!;
}

/** Adds the input and output price of "$0.33 input $0.71 output", or skips a model that has none; returns the input price. */
function addPrices(out: Collector, model: string, cell: string): number | null {
  const other = NO_TOKEN_PRICE.find(([form]) => form.test(cell));
  if (other) {
    out.skip(model, other[1]);
    return null;
  }
  const prices = /^(\$[\d.]+) input ?(\$[\d.]+) output$/.exec(cell);
  if (!prices) throw new Error(`${model}: cannot read a price from "${cell}"`);
  const input = parseDollars(prices[1]!, `${model} input`);
  out.add({ model, kind: "input", tier: "standard" }, [{ from: null, amount: input }]);
  out.add({ model, kind: "output", tier: "standard" }, [{ from: null, amount: parseDollars(prices[2]!, `${model} output`) }]);
  return input;
}

/** `rate`: the share of the input price that cached input costs; `models`: those it holds for. */
type Caching = { rate: number; models: ReadonlySet<string> };

function readCaching(text: string): Caching {
  const discount = /^Prompt caching is provided at no additional cost\. There is a (\d{1,2})% discount for cached input tokens\.$/m.exec(text);
  if (!discount) throw new Error("the prompt caching page does not state the discount in the form we know");
  if (!text.includes("\nPrompt caching is currently only supported for the following models:\n")) throw new Error("the prompt caching page does not say which models it covers in the form we know");
  const table = tableUnder(text, CACHED_MODELS);
  const at = columns(table.headers, ["model id", "model"], CACHED_MODELS);
  if (table.rows.length === 0) throw new Error(`no model under "${CACHED_MODELS}"`);
  return { rate: 1 - Number(discount[1]) / 100, models: new Set(table.rows.map((row) => cellText(row[at["model id"]!]!))) };
}

/** The model page in markdown; without `cached`, no price of cached input. */
function readModels(text: string, cached: Caching | null): ParsedVendor {
  const out = new Collector();
  for (const heading of HEADINGS) {
    const table = tableUnder(text, heading);
    const at = columns(table.headers, COLUMNS, heading);
    if (table.rows.length === 0) throw new Error(`no model under "${heading}"`);
    for (const row of table.rows) {
      const model = readId(row[at["model id"]!]!);
      const cell = cellText(row[at[PRICE]!]!);
      const input = addPrices(out, model, cell);
      if (input !== null && cached?.models.has(model)) out.add({ model, kind: "cache_read", tier: "standard" }, [{ from: null, amount: round(input * cached.rate) }]);
    }
  }
  return out.result();
}

export function parseGroq(text: string, caching: string): ParsedVendor {
  return readModels(text, readCaching(caching));
}

/** An archived copy of the model page, in either form. */
export function parseArchivedGroq(page: string): ParsedVendor {
  return isHtml(page) ? parseGroqHtml(page) : readModels(page, null);
}

/** The model page as HTML, which only archived copies are read in. */
export function parseGroqHtml(html: string): ParsedVendor {
  const out = new Collector();
  for (const [table] of html.matchAll(/<table[\s>][\s\S]*?<\/table>/g)) {
    const headers = [...table.matchAll(/<th[\s>][\s\S]*?<\/th>/g)].map((h) => textsIn(h[0]).join(" "));
    const at = columns(headers, COLUMNS, "a table of the HTML page");
    for (const [row] of table.matchAll(/<tr[\s>][\s\S]*?<\/tr>/g)) {
      const cells = [...row.matchAll(/<td[\s>][\s\S]*?<\/td>/g)].map((c) => c[0]);
      if (cells.length === 0) continue; // the headers
      if (cells.length !== COLUMNS.length) throw new Error(`a table row has ${cells.length} cells under ${COLUMNS.length} headers`);
      const idCell = cells[at["model id"]!]!;
      const price = textsIn(cells[at[PRICE]!]!).join(" ");
      if (price === "-") {
        // Groq's systems, which link to pages of another kind.
        out.skip(textsIn(idCell).at(-1) ?? "", "no price");
        continue;
      }
      const id = /href="\/docs\/model\/([a-z0-9][a-z0-9._/-]*)"/.exec(idCell)?.[1];
      if (id === undefined || textsIn(idCell).at(-1) !== id) throw new Error(`cannot read a model id from "${textsIn(idCell).join(" ")}"`);
      addPrices(out, id, price);
    }
  }
  const parsed = out.result();
  if (parsed.listed.length === 0) throw new Error("the HTML page has no price per text token");
  return parsed;
}
