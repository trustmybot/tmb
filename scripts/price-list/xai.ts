// xAI's pricing page (markdown): the "Text API Pricing" table. The multipliers the page gives for batch, priority
// and US requests, and its image, video, voice and tool prices, are not read.
import { parseDollars } from "./amounts.ts";
import { cellText, columns, tableUnder } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

/** Redirects to docs.grok.com. */
export const PRICING_URL = "https://docs.x.ai/developers/pricing.md";

const HEADING = "Text API Pricing";
const PRICE_COLUMNS: Record<string, Key["kind"]> = { "input / 1m tokens": "input", "cached input / 1m tokens": "cache_read", "output / 1m tokens": "output" };

/** The id and the prompt sizes of "grok-4.7 (< 200k prompt tokens)". A range leaves out its lower bound and holds its upper one, so 200k itself is over 199,999. */
function readModel(text: string): Pick<Key, "model" | "prompt_over" | "prompt_up_to"> {
  const m = /^([a-z0-9][a-z0-9._-]*)(?: \(([<≥]) (\d+)k prompt tokens\))?$/.exec(text);
  if (!m) throw new Error(`cannot read a model id from "${text}"`);
  const below = m[3] === undefined ? null : Number(m[3]) * 1000 - 1;
  return { model: m[1]!, prompt_over: m[2] === "≥" ? below : null, prompt_up_to: m[2] === "<" ? below : null };
}

export function parseXai(text: string): ParsedVendor {
  const table = tableUnder(text, HEADING);
  const at = columns(table.headers, ["model", "context", ...Object.keys(PRICE_COLUMNS)], HEADING);
  if (table.rows.length === 0) throw new Error(`no model under "${HEADING}"`);
  const out = new Collector();
  for (const row of table.rows) {
    const key = readModel(cellText(row[at.model!]!));
    for (const [column, kind] of Object.entries(PRICE_COLUMNS)) {
      out.add({ ...key, kind, tier: "standard" }, [{ from: null, amount: parseDollars(cellText(row[at[column]!]!), `${key.model} ${column}`) }]);
    }
  }
  return out.result();
}
