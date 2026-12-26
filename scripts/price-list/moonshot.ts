// Moonshot's (Kimi's) pricing page (HTML): its tables are the arguments of a component, inside the compiled source the
// page carries as a JSON string. The markdown copy of the page has the tables empty. The arguments are read as data,
// by a grammar of literals only: nothing of the page is run, and anything else in them throws.
import { parseDollars, round } from "./amounts.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const PRICING_URL = "https://platform.kimi.ai/docs/pricing/chat";

const TABLE_CALL = "_jsx(DocTable,";
type Column = "model" | "unit" | "context" | "input" | "output" | "cache_read" | "write5m" | "write1h";
/** By header in lower case; the longer names are those of the copies archived before October 23, 2026. */
const COLUMN_OF_HEADER: Record<string, Column> = {
  model: "model",
  input: "input",
  output: "output",
  "cached input": "cache_read",
  "5m writes": "write5m",
  "1h writes": "write1h",
  unit: "unit",
  "context window": "context",
  "input price": "input",
  "input price (cache miss)": "input",
  "output price": "output",
  "cached input price": "cache_read",
  "input price (cache hit)": "cache_read",
  "cache write price (ttl 5min)": "write5m",
  "cache write price (ttl 1h)": "write1h",
};
const PRICES: Partial<Record<Column, Pick<Key, "kind" | "cache_ttl">>> = {
  input: { kind: "input", cache_ttl: null },
  output: { kind: "output", cache_ttl: null },
  cache_read: { kind: "cache_read", cache_ttl: null },
  write5m: { kind: "cache_write", cache_ttl: "5m" },
  write1h: { kind: "cache_write", cache_ttl: "1h" },
};
/** The unit a table with a column for it must state; without one, each price ends in "/ MTok". */
const UNIT = "1M tokens";

type Literal = string | number | Literal[] | { [name: string]: Literal };

/** The literal at a place in the source, and where it ends. An element, such as a link around a name, is what it holds. */
function readLiteral(source: string, start: number): { value: Literal; end: number } {
  let at = start;
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const sticky = new RegExp(pattern.source, "y");
    sticky.lastIndex = at;
    const m = sticky.exec(source);
    if (m) at = sticky.lastIndex;
    return m;
  };
  const need = (pattern: RegExp): RegExpExecArray => {
    const m = take(pattern);
    if (!m) throw new Error(`a price table holds more than plain data, at "${source.slice(at, at + 40)}"`);
    return m;
  };
  const list = (close: RegExp, item: () => void): void => {
    if (take(close)) return;
    do item();
    while (take(/,/));
    need(close);
  };
  const literal = (): Literal => {
    if (take(/\[/)) {
      const items: Literal[] = [];
      list(/\]/, () => items.push(literal()));
      return items;
    }
    if (take(/\{/)) {
      const fields = new Map<string, Literal>();
      list(/\}/, () => {
        const name = need(/([A-Za-z]+):/)[1]!;
        fields.set(name, literal());
      });
      return Object.fromEntries(fields);
    }
    if (take(/_jsxs?\([A-Za-z_.]+,(?=\{)/)) {
      const { children } = literal() as { [name: string]: Literal };
      need(/\)/);
      const parts = Array.isArray(children) ? children : [children];
      if (!parts.every((part) => typeof part === "string")) throw new Error("a price table has an element that holds more than text");
      return parts.join("");
    }
    const text = take(/`([^`\\$]*(?:\$(?!\{)[^`\\$]*)*)`/);
    return text ? text[1]! : Number(need(/\d+/)[0]);
  };
  return { value: literal(), end: at };
}

/**
 * The compiled sources that hold the tables: JSON strings, in older copies the chunks the page's framework streams.
 * Those copies have a second source, for a browser without scripts, whose tables have no rows.
 */
function compiledSources(html: string): string[] {
  const strings = [...html.matchAll(/(?:"compiledSource":|self\.__next_f\.push\(\[1,)("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]!) as string);
  const sources = [...new Set(strings)].filter((source) => source.includes(TABLE_CALL) && source.includes("rows:["));
  if (sources.length === 0) throw new Error("the page's sources hold no price table");
  return sources;
}

type Table = { headers: string[]; rows: string[][] };

function readTable(source: string, start: number): Table {
  const { columns: heads, rows } = readLiteral(source, start).value as { [name: string]: Literal };
  if (!Array.isArray(heads) || !Array.isArray(rows)) throw new Error("a price table has no columns or no rows");
  const headers = heads.map((head) => {
    const title = typeof head === "object" && !Array.isArray(head) ? head.title : undefined;
    if (typeof title !== "string") throw new Error("a price table has a column with no title");
    return title;
  });
  return {
    headers,
    rows: rows.map((row) => {
      if (!Array.isArray(row) || row.length !== headers.length || !row.every((cell) => typeof cell === "string")) {
        throw new Error(`a price table row does not fit the ${headers.length} columns: ${JSON.stringify(row).slice(0, 80)}`);
      }
      return row as string[];
    }),
  };
}

const BATCH_HEAD = "children:`Batch API Inference`";
const PARAGRAPH = "_jsxs(_components.p,";

/** The models the page names as priced in batch at a share of their standard price; null when it says so in no form we know. */
function batchShare(source: string): { models: string[]; share: number } | null {
  const start = source.lastIndexOf(PARAGRAPH, source.indexOf(BATCH_HEAD));
  if (!source.includes(BATCH_HEAD) || start < 0) return null;
  let text: Literal;
  try {
    text = readLiteral(source, start).value;
  } catch {
    return null;
  }
  const m = /^Batch API Inference: ([a-z0-9][a-z0-9., -]*) support batch inference for large-scale tasks that do not require real-time responses, billed at (\d+)% of the standard price\.$/.exec(String(text));
  return m && { models: m[1]!.split(/,? and |, /), share: Number(m[2]) / 100 };
}

function columnsOf(headers: readonly string[]): Partial<Record<Column, number>> {
  const at: Partial<Record<Column, number>> = {};
  for (const [i, header] of headers.entries()) {
    const column = COLUMN_OF_HEADER[header.toLowerCase()];
    if (!column || at[column] !== undefined) throw new Error(`unknown table shape, headers are [${headers.join(" | ")}]`);
    at[column] = i;
  }
  const isMissing = (column: Column): boolean => at[column] === undefined;
  if (["model", "input", "output", "cache_read"].some((column) => isMissing(column as Column)) || isMissing("write5m") !== isMissing("write1h")) {
    throw new Error(`a price table lacks a column, headers are [${headers.join(" | ")}]`);
  }
  return at;
}

function addTable(out: Collector, { headers, rows }: Table): void {
  const at = columnsOf(headers);
  if (rows.length === 0) throw new Error("a price table has no model");
  for (const row of rows) {
    const model = row[at.model!]!;
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(model)) throw new Error(`cannot read a model id from "${model}"`);
    if (at.unit !== undefined && row[at.unit] !== UNIT) throw new Error(`${model}: the unit is "${row[at.unit]}", expected "${UNIT}"`);
    for (const [column, price] of Object.entries(PRICES)) {
      const place = at[column as Column];
      if (place === undefined) continue;
      const dollars = (at.unit === undefined ? /^(\$\S+) \/ MTok$/ : /^(\$\S+)$/).exec(row[place]!)?.[1];
      if (dollars === undefined) throw new Error(`${model} ${headers[place]}: cannot read a price from "${row[place]}"`);
      out.add({ model, ...price, tier: "standard" }, [{ from: null, amount: parseDollars(dollars, `${model} ${headers[place]}`) }]);
    }
  }
}

export function parseMoonshot(html: string): ParsedVendor {
  const out = new Collector();
  const batches: NonNullable<ReturnType<typeof batchShare>>[] = [];
  for (const source of compiledSources(html)) {
    const batch = batchShare(source);
    if (batch) batches.push(batch);
    for (let at = source.indexOf(TABLE_CALL); at >= 0; at = source.indexOf(TABLE_CALL, at + 1)) addTable(out, readTable(source, at + TABLE_CALL.length));
  }
  if (batches.length === 0) out.skip("the batch prices", "the page does not state them in the form we know");
  const { listed } = out.result();
  for (const { models, share } of batches) {
    for (const model of models) {
      const standard = listed.filter(({ key }) => key.model === model);
      if (standard.length === 0) out.skip(`${model} (batch)`, "the page gives it no standard price");
      for (const { key, steps } of standard) out.add({ ...key, tier: "batch" }, steps.map((step) => ({ ...step, amount: round(step.amount * share) })));
    }
  }
  return out.result();
}
