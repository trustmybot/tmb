// Together's serverless model page (markdown): the chat and vision tables, by API model string. The US-only table
// names no ids, and audio is not priced per text token: neither is read.
import { parseDollars } from "./amounts.ts";
import { cellText, columns, tableUnder } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const MODELS_URL = "https://docs.together.ai/docs/serverless/models.md";

const INPUT = "input pricing (per 1m tokens)";
const CACHED = "cached input pricing (per 1m tokens)";
const OUTPUT = "output pricing (per 1m tokens)";
const PRICE_COLUMNS: Record<string, Key["kind"]> = { [INPUT]: "input", [CACHED]: "cache_read", [OUTPUT]: "output" };
const MODEL_COLUMNS = ["organization", "model name", "api model string", "context length"];
const TABLES: Record<string, string[]> = {
  "Chat models": [...MODEL_COLUMNS, INPUT, CACHED, OUTPUT, "quantization", "function calling", "structured outputs"],
  "Vision models": [...MODEL_COLUMNS, INPUT, OUTPUT],
};

export function parseTogether(text: string): ParsedVendor {
  const out = new Collector();
  for (const [heading, expected] of Object.entries(TABLES)) {
    const table = tableUnder(text, heading);
    const at = columns(table.headers, expected, heading);
    if (table.rows.length === 0) throw new Error(`no model under "${heading}"`);
    for (const row of table.rows) {
      const model = cellText(row[at["api model string"]!]!);
      if (!/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(model)) throw new Error(`cannot read a model id from "${model}"`);
      for (const [column, kind] of Object.entries(PRICE_COLUMNS)) {
        if (at[column] === undefined) continue;
        const cell = cellText(row[at[column]]!);
        if (cell === "-") continue;
        out.add({ model, kind, tier: "standard" }, [{ from: null, amount: cell === "Free" ? 0 : parseDollars(cell, `${model} ${column}`) }]);
      }
    }
  }
  return out.result();
}
