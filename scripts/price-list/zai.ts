// Z.ai's pricing page (markdown): the text and vision model tables, those in the "Other Pricing" block quote
// included. The page writes a model's name as GLM-5.4 where the API takes glm-5.4, so the ids come from the API reference.
import { parseDollars } from "./amounts.ts";
import { cellText, columns, readTable, unquoted } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const PRICING_URL = "https://docs.z.ai/guides/overview/pricing.md";
export const CHAT_URL = "https://docs.z.ai/api-reference/llm/chat-completion.md";

const OTHER = "Other Pricing";
/** The tables of token prices; each must be on the page. */
const TOKEN_TABLES = ["Latest Models", "Text Models", `${OTHER}: Text Models`, `${OTHER}: Vision Models`];
const OTHER_TABLES = ["Built-in Tools", "Image Generation Models", "Agents", `${OTHER}: Image Generation Models`, `${OTHER}: Video Generation Models`, `${OTHER}: Audio Models`];
const PRICE_COLUMNS: Record<string, Key["kind"]> = { input: "input", "cached input": "cache_read", output: "output" };
const NO_PRICE = ["-", "\\"];

/** The ids the API reference lists as values of a request's `model`. */
function apiIds(reference: string): Set<string> {
  const lists = [...reference.matchAll(/^( *)model:\n(?:\1 +.*\n)*?\1 +enum:\n((?:\1 +- .*\n)+)/gm)];
  const ids = lists.flatMap((m) => m[2]!.trimEnd().split("\n").map((line) => line.trim().slice(2)));
  if (ids.length === 0) throw new Error("the API reference lists no model ids");
  const bad = ids.find((id) => !/^[a-z0-9][a-z0-9._-]*$/.test(id));
  if (bad !== undefined) throw new Error(`the API reference: cannot read a model id from "${bad}"`);
  return new Set(ids);
}

export function parseZai(pricing: string, reference: string): ParsedVendor {
  const ids = apiIds(reference);
  const quotedLines = pricing.split("\n");
  const lines = quotedLines.map(unquoted);
  const out = new Collector();
  const seen = new Set<string>();
  let block: string | null = null;
  let heading: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const isQuoted = lines[i] !== quotedLines[i];
    const opened = /^\[accordion\] (.+)$/.exec(lines[i]!);
    if (opened) block = opened[1]!.trim();
    const title = /^#{1,6} (.+)$/.exec(lines[i]!);
    if (title) heading = isQuoted ? `${block}: ${title[1]!.trim()}` : title[1]!.trim();
    const table = readTable(lines, i);
    if (!table) continue;
    i = table.next - 1;
    if (heading !== null && OTHER_TABLES.includes(heading)) {
      for (const row of table.rows) out.skip(cellText(row[0]!), `${heading} are not priced per text token`);
      continue;
    }
    if (heading === null || !TOKEN_TABLES.includes(heading)) throw new Error(`unknown table under "${heading}", headers are [${table.headers.join(" | ")}]`);
    seen.add(heading);
    const at = columns(table.headers, ["model", "cached input storage", ...Object.keys(PRICE_COLUMNS)], heading);
    for (const row of table.rows) {
      const name = cellText(row[at.model!]!);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`cannot read a model name from "${name}"`);
      const model = name.toLowerCase();
      if (!ids.has(model)) {
        out.skip(name, `${model} is not an id in the API reference`);
        continue;
      }
      for (const [column, kind] of Object.entries(PRICE_COLUMNS)) {
        const cell = cellText(row[at[column]!]!);
        if (NO_PRICE.includes(cell)) continue;
        out.add({ model, kind, tier: "standard" }, [{ from: null, amount: cell === "Free" ? 0 : parseDollars(cell, `${name} ${column}`) }]);
      }
    }
  }
  for (const name of TOKEN_TABLES) if (!seen.has(name)) throw new Error(`no table under "${name}"`);
  return out.result();
}
