// Cerebras' model catalog (markdown) lists the ids, and the page of each model its price. The prompt caching
// guide says that cached input costs what other input costs.
import { parseDollars } from "./amounts.ts";
import { cellText, columns, tableUnder } from "./markdown.ts";
import { Collector, type ParsedVendor } from "./types.ts";

export const CATALOG_URL = "https://inference-docs.cerebras.ai/models/overview.md";
export const CACHING_URL = "https://inference-docs.cerebras.ai/capabilities/prompt-caching.md";

const HEADING = "Available Models";
const COLUMNS = ["model name", "model id", "parameters", "context (free / paid)", "speed (tokens/s)"];

const CACHED_IS_INPUT = "Input tokens, whether served from the cache or processed fresh, are billed at the standard input token rate for the respective model.";

type CatalogEntry = { model: string; page: string };

function readCatalog(text: string): CatalogEntry[] {
  const table = tableUnder(text, HEADING);
  const at = columns(table.headers, COLUMNS, HEADING);
  if (table.rows.length === 0) throw new Error(`no model under "${HEADING}"`);
  return table.rows.map((row) => {
    const id = /^`([a-z0-9][a-z0-9._-]*)`$/.exec(row[at["model id"]!]!);
    if (!id) throw new Error(`cannot read a model id from "${row[at["model id"]!]}"`);
    const link = /\]\((https:\/\/inference-docs\.cerebras\.ai\/models\/[a-z0-9._-]+\.md)\)/.exec(row[at["model name"]!]!);
    if (!link) throw new Error(`${id[1]}: the catalog has no link to its page`);
    return { model: id[1]!, page: link[1]! };
  });
}

/** The input and output price of a model's page, which must be about this model. */
function readPrices(text: string, model: string): { input: number; output: number } {
  if (!text.includes(`\nModel ID\n\n\`${model}\`\n`)) throw new Error(`${model}: its page does not give this id`);
  const prices = /^### Pricing\n\nper million tokens\n\nInput\n\n(.+)\n\nOutput\n\n(.+)\n\nDeveloper pricing\./m.exec(text);
  if (!prices) throw new Error(`${model}: its page has no price in the form we know`);
  return { input: parseDollars(cellText(prices[1]!), `${model} input`), output: parseDollars(cellText(prices[2]!), `${model} output`) };
}

export async function readCerebras(fetchText: (url: string) => Promise<string>): Promise<ParsedVendor> {
  const out = new Collector();
  const [catalog, caching] = await Promise.all([fetchText(CATALOG_URL), fetchText(CACHING_URL)]);
  if (!caching.includes(CACHED_IS_INPUT)) throw new Error("the prompt caching guide does not state the price of cached input in the form we know");
  const entries = readCatalog(catalog);
  const pages = await Promise.all(entries.map(({ page }) => fetchText(page)));
  entries.forEach(({ model }, i) => {
    const { input, output } = readPrices(pages[i]!, model);
    out.add({ model, kind: "input", tier: "standard" }, [{ from: null, amount: input }]);
    out.add({ model, kind: "cache_read", tier: "standard" }, [{ from: null, amount: input }]);
    out.add({ model, kind: "output", tier: "standard" }, [{ from: null, amount: output }]);
  });
  return out.result();
}
