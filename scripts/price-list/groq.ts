// Groq's model page (markdown): the production and preview tables. The price of cached input stands only on
// another page, as a discount, and is not read.
import { parseDollars } from "./amounts.ts";
import { cellText, columns, tableUnder } from "./markdown.ts";
import { Collector, type ParsedVendor } from "./types.ts";

export const MODELS_URL = "https://console.groq.com/docs/models.md";

const HEADINGS = ["[Production Models](#production-models)", "[Preview Models](#preview-models)"];
const PRICE = "price per 1m tokens";
const COLUMNS = ["model id", "speed (t/sec)", PRICE, "rate limits (developer plan)", "context window (tokens)", "max completion tokens", "max file size"];
const NO_TOKEN_PRICE: [RegExp, string][] = [
  [/^ContactSales$/, "its price is on request"],
  [/^\$[\d.]+ per hour$/, "priced per hour"],
  [/^\$[\d.]+ per 1M characters$/, "priced per character"],
];

/** The id in the link of "[![maker](logo)name](/docs/model/id)id", which the text after the link must repeat. */
function readId(cell: string): string {
  const m = /\]\(\/docs\/model\/([a-z0-9][a-z0-9._/-]*)\)(?:Enterprise)?(.+)$/.exec(cell);
  if (!m || m[1] !== m[2]) throw new Error(`cannot read a model id from "${cell.slice(-120)}"`);
  return m[1]!;
}

export function parseGroq(text: string): ParsedVendor {
  const out = new Collector();
  for (const heading of HEADINGS) {
    const table = tableUnder(text, heading);
    const at = columns(table.headers, COLUMNS, heading);
    if (table.rows.length === 0) throw new Error(`no model under "${heading}"`);
    for (const row of table.rows) {
      const model = readId(row[at["model id"]!]!);
      const cell = cellText(row[at[PRICE]!]!);
      const other = NO_TOKEN_PRICE.find(([form]) => form.test(cell));
      if (other) {
        out.skip(model, other[1]);
        continue;
      }
      const prices = /^(\$[\d.]+) input(\$[\d.]+) output$/.exec(cell);
      if (!prices) throw new Error(`${model}: cannot read a price from "${cell}"`);
      out.add({ model, kind: "input", tier: "standard" }, [{ from: null, amount: parseDollars(prices[1]!, `${model} input`) }]);
      out.add({ model, kind: "output", tier: "standard" }, [{ from: null, amount: parseDollars(prices[2]!, `${model} output`) }]);
    }
  }
  return out.result();
}
