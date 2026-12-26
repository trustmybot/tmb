// Alibaba Cloud Model Studio's pricing page (markdown with HTML tables): the text generation sections, Qwen and
// third-party, each with a tab per region. Read are the Singapore tab's International scope, the default of the
// international service, and what the Virginia tab lists for its own scope, which it calls United States or Virginia.
// A price list row has no value for the other regions and scopes. Few models have a cached input price there: the
// others' comes from the page on context caching.
import { parseContextCache } from "./alibaba-cache.ts";
import { parseDollars, round } from "./amounts.ts";
import { elementsOf } from "./html.ts";
import { cellText, readTable, taglessText } from "./markdown.ts";
import { Collector, type Key, type Listed, type ParsedVendor, type Skipped } from "./types.ts";

export const PRICING_URL = "https://www.alibabacloud.com/help/en/model-studio/model-pricing.md";

const SECTIONS = ["Text Generation - Qwen", "Text Generation-Qwen-Open Source Edition", "Text Generation-Third-Party Models"];
const DEFAULT_TAB = "Singapore";
/** What each tab calls the scope that is read, and its region in a row. */
const SCOPE_OF_TAB: Record<string, { scopes: readonly string[]; region: Key["region"] }> = {
  [DEFAULT_TAB]: { scopes: ["International"], region: null },
  "United States (Virginia)": { scopes: ["United States", "Virginia"], region: "us" },
};

const INPUT = "input unit price (per million tokens)";
const OUTPUT = "output unit price (per million tokens)";
type Column = "model" | "scope" | "mode" | "range" | "input" | "cacheHit" | "output" | "outputThinking" | "quota";
const COLUMN_OF_HEADER: Record<string, Column> = {
  "model id": "model",
  "service deployment scope": "scope",
  mode: "mode",
  "number of input tokens per request": "range",
  "input token range per request": "range",
  [INPUT]: "input",
  "cache hit input unit price (per million tokens)": "cacheHit",
  [OUTPUT]: "output",
  [`${OUTPUT} / non-thinking mode`]: "output",
  [`${OUTPUT} / thinking mode (chain-of-thought + response)`]: "outputThinking",
};
/** The headers of a price for one kind of input or output, such as audio. */
const BY_MODALITY = /(?:^(?:input|output):| \/) (?:text|audio|image|video)\b/;

/** What a cell says under a model's id, and whether it states a batch price. Another note may change a price, so it throws. */
const NOTES: readonly { text: RegExp; isBatch?: true }[] = [
  { text: /^(?:The )?current capabilities are equivalent to (?:those of )?[a-z0-9.-]+$/i },
  { text: /^Context cache enjoys discounts$/ },
  { text: /^Batch calls at half price$/, isBatch: true },
];
const BATCH_SHARE = 0.5;

type Price = number | { peak: number; off_peak: number };
type Table = { headers: string[]; rows: string[][] };

/** An escaped "<", a whole tag, or text. A "<" that starts no whole tag is text, so what reads the cell sees it. */
const CELL_PART = /\\<|<[^<>]*>|[^<\\]+|[<\\]/g;

/** The text of a cell without its tags and footnotes, a line per paragraph. */
function linesOf(cell: string): string[] {
  let text = "";
  /** What has been read of an open footnote; it counts as text when the footnote never closes. */
  let note: string | null = null;
  for (const [part] of cell.matchAll(CELL_PART)) {
    let shown = "";
    if (!part.startsWith("<") || part === "<") shown = part;
    else if (part === "</p>" || /^<br\s*\/?>$/.test(part)) shown = "\n";
    else if (part === "<sup>") note ??= "";
    else if (part === "</sup>") note = null;
    if (note === null) text += shown;
    else note += shown;
  }
  return (text + (note ?? "")).split("\n").map(taglessText).filter((line) => line !== "");
}

/** A header without the notes under it. */
const headerText = (cell: string): string => linesOf(cell).filter((line) => !line.startsWith(">")).join(" ").toLowerCase();

/** An HTML table with each spanning cell repeated where it reaches; a row that does not fill the table's width throws. */
function readHtmlTable(html: string): Table {
  const rows = elementsOf(html, ["tr"]).map(({ content: row }) => {
    const cells = elementsOf(row, ["th", "td"]).map(({ name, attributes, content }) => {
      const span = (side: string): number => Number(new RegExp(`\\b${side}span=["{](\\d+)`, "i").exec(attributes)?.[1] ?? 1);
      return { isHeader: name === "th", text: content, down: span("row"), across: span("col") };
    });
    if (cells.length === 0 || cells.length !== (row.match(/<t[hd]\b/g) ?? []).length) throw new Error(`cannot read the cells of a table row: ${row.trim().slice(0, 80)}`);
    return cells;
  });
  if (rows.length === 0 || rows.length !== (html.match(/<tr\b/g) ?? []).length) throw new Error("cannot read the rows of a table");
  const width = rows[0]!.reduce((sum, cell) => sum + cell.across, 0);
  /** Per column, the spanning cell that still reaches down into the next rows. */
  const above: ({ text: string; left: number } | undefined)[] = [];
  const headers: string[][] = [];
  const body: string[][] = [];
  for (const cells of rows) {
    const line: string[] = [];
    const fromAbove = (): void => {
      for (let held = above[line.length]; held && held.left > 0; held = above[line.length]) {
        held.left--;
        line.push(held.text);
      }
    };
    fromAbove();
    for (const cell of cells) {
      for (let i = 0; i < cell.across; i++) {
        if ((above[line.length]?.left ?? 0) > 0) throw new Error("two cells of a table overlap");
        above[line.length] = { text: cell.text, left: cell.down - 1 };
        line.push(cell.text);
      }
      fromAbove();
    }
    if (line.length !== width) throw new Error(`a table row fills ${line.length} of ${width} columns: ${line.map((c) => linesOf(c).join(" ")).join(" | ").slice(0, 80)}`);
    const isHeader = cells.every((cell) => cell.isHeader);
    if (!isHeader && cells.some((cell) => cell.isHeader)) throw new Error("a table row mixes headers and values");
    if (isHeader && body.length > 0) throw new Error("a table has a header under its values");
    (isHeader ? headers : body).push(line);
  }
  if (above.some((held) => held !== undefined && held.left > 0)) throw new Error("a cell reaches below the last row of its table");
  return { headers: Array.from({ length: width }, (_, i) => [...new Set(headers.map((line) => headerText(line[i]!)))].join(" / ")), rows: body };
}

/** Where each column is, or null for a table priced by the kind of input and output; any other header throws. */
function columnsOf(headers: readonly string[], place: string): Partial<Record<Column, number>> | null {
  if (headers.some((header) => BY_MODALITY.test(header))) return null;
  const at: Partial<Record<Column, number>> = {};
  for (const [i, header] of headers.entries()) {
    const column = header.startsWith("free quota") ? "quota" : COLUMN_OF_HEADER[header];
    if (!column || at[column] !== undefined) throw new Error(`${place}: unknown table shape, headers are [${headers.join(" | ")}]`);
    at[column] = i;
  }
  for (const column of ["model", "scope", "input", "output"] as const) {
    if (at[column] === undefined) throw new Error(`${place}: no ${column} column, headers are [${headers.join(" | ")}]`);
  }
  return at;
}

function readModel(cell: string): { model: string; hasBatch: boolean } {
  const [model, ...notes] = linesOf(cell);
  if (!model || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(model)) throw new Error(`cannot read a model id from "${model ?? ""}"`);
  const known = notes.map((line) => {
    const note = NOTES.find(({ text }) => text.test(line.replace(/^>\s*/, "")));
    if (!note) throw new Error(`${model}: unknown note "${line}"`);
    return note;
  });
  return { model, hasBatch: known.some((note) => note.isBatch) };
}

/** "32K<Token≤128K" as prompt limits; the page says K is 1,000 and M is 1,000,000. */
function readRange(text: string, model: string): Pick<Key, "prompt_over" | "prompt_up_to"> {
  if (text === "No tiered pricing") return { prompt_over: null, prompt_up_to: null };
  const m = /^(\d+)([KM]?)<Token≤(\d+)([KM])$/.exec(text);
  if (!m) throw new Error(`${model}: cannot read prompt sizes from "${text}"`);
  const tokens = (count: string, unit: string): number => Number(count) * (unit === "M" ? 1_000_000 : unit === "K" ? 1000 : 1);
  return { prompt_over: tokens(m[1]!, m[2]!) || null, prompt_up_to: tokens(m[3]!, m[4]!) };
}

/** A price cell. A time-limited discount is left out: the page gives the list price beside it, as "Original". */
function readPrice(cell: string, what: string): { price: Price; cacheHit: number | null } {
  const text = linesOf(cell).join(" ");
  const byHour = /^Peak (\$\S+) Off-peak (\$\S+)$/.exec(text);
  if (byHour) return { price: { peak: parseDollars(byHour[1]!, what), off_peak: parseDollars(byHour[2]!, what) }, cacheHit: null };
  const m = /^(?:Original (\$[\d.]+) ?\(limited-time [^()]*discount\)(?: Peak \d+% discount)?|(\$\S+)(?: Cache hit input: (\$\S+))?)$/.exec(text);
  if (!m) throw new Error(`${what}: cannot read a price from "${text}"`);
  return { price: parseDollars((m[1] ?? m[2])!, what), cacheHit: m[3] === undefined ? null : parseDollars(m[3], what) };
}

/** Adds a row's prices, or returns the model when its output price depends on the mode. */
function addRow(out: Collector, row: readonly string[], at: Partial<Record<Column, number>>, region: Key["region"]): string | null {
  const textAt = (column: Column): string | null => (at[column] === undefined ? null : linesOf(row[at[column]]!).join(" "));
  const { model, hasBatch } = readModel(row[at.model!]!);
  const range = textAt("range");
  const key = { model, region, ...(range === null ? {} : readRange(range, model)) };
  const { price: input, cacheHit } = readPrice(row[at.input!]!, `${model} input`);
  const { price: output } = readPrice(row[at.output!]!, `${model} output`);
  const thinking = textAt("outputThinking");
  if (thinking !== null && thinking !== "-" && JSON.stringify(readPrice(row[at.outputThinking!]!, `${model} output`).price) !== JSON.stringify(output)) {
    return model;
  }
  const add = (kind: Key["kind"], price: Price): void => {
    if (typeof price !== "number") {
      for (const tier of ["off_peak", "peak"] as const) out.add({ ...key, kind, tier }, [{ from: null, amount: price[tier] }]);
      return;
    }
    out.add({ ...key, kind, tier: "standard" }, [{ from: null, amount: price }]);
    if (hasBatch && kind !== "cache_read") out.add({ ...key, kind, tier: "batch" }, [{ from: null, amount: round(price * BATCH_SHARE) }]);
  };
  add("input", input);
  add("output", output);
  if (cacheHit !== null) add("cache_read", cacheHit);
  if (at.cacheHit !== undefined) add("cache_read", readPrice(row[at.cacheHit]!, `${model} cache hit`).price);
  return null;
}

/** The cached input prices the pricing page leaves out, one for each input price, and the models without one and why. */
function cachedInput(listed: readonly Listed[], contextCache: string): { listed: Listed[]; skipped: Skipped[] } {
  const priceOf = parseContextCache(contextCache);
  const idOf = ({ model, region }: Key): string => `${model} (cached input${region === null ? "" : `, ${region}`})`;
  const hasOwn = new Set(listed.filter(({ key }) => key.kind === "cache_read").map(({ key }) => idOf(key)));
  const added: Listed[] = [];
  const reasons = new Map<string, string>();
  // A batch request has no cache discount.
  for (const { key, steps } of listed) {
    if (key.kind !== "input" || key.tier === "batch" || hasOwn.has(idOf(key))) continue;
    const cached = priceOf(key.model, key.region);
    if ("reason" in cached) {
      reasons.set(idOf(key), cached.reason);
      continue;
    }
    const amountOf = (input: number): number => {
      if ("share" in cached.price) return round(input * cached.price.share);
      if (key.tier !== "peak" && key.tier !== "off_peak") throw new Error(`${key.model}: its cached input has a price by the hour, and its input has not`);
      return cached.price[key.tier];
    };
    added.push({ key: { ...key, kind: "cache_read" }, steps: steps.map((step) => ({ ...step, amount: amountOf(step.amount) })) });
  }
  return { listed: added, skipped: [...reasons].map(([model, reason]) => ({ model, reason })) };
}

export function parseAlibaba(pricing: string, contextCache: string): ParsedVendor {
  const parsed = parsePricing(pricing);
  const cached = cachedInput(parsed.listed, contextCache);
  return { listed: [...parsed.listed, ...cached.listed], skipped: [...parsed.skipped, ...cached.skipped] };
}

function parsePricing(text: string): ParsedVendor {
  const lines = text.split("\n");
  const out = new Collector();
  const skipped = new Set<string>();
  const skipOnce = (model: string, reason: string): void => {
    if (!skipped.has(model)) out.skip(model, reason);
    skipped.add(model);
  };
  const seen = new Set<string>();
  const pricedByMode = new Set<string>();
  let section: string | null = null;
  let heading = "";
  let tab: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const title = /^(##|###) (.+)$/.exec(line);
    if (title) {
      heading = cellText(title[2]!);
      if (title[1] === "##") section = /^Text Generation/i.test(heading) ? heading : null;
      if (section !== null && !SECTIONS.includes(section)) throw new Error(`unknown section "${section}"`);
    }
    if (section === null) continue;
    const opened = /<Tab title="([^"]+)"/.exec(line);
    if (opened) tab = opened[1]!;
    if (/<\/Tab>/.test(line)) tab = null;
    let table: Table | null = null;
    if (/<table\b/.test(line)) {
      const end = lines.findIndex((l, n) => n >= i && l.includes("</table>"));
      const html = lines.slice(i, end + 1).join("\n");
      if (end < 0 || html.match(/<table\b/g)!.length !== 1) throw new Error(`${heading}: cannot tell where a table ends`);
      table = readHtmlTable(html);
      i = end;
    } else {
      const piped = readTable(lines, i);
      if (piped) {
        table = { headers: piped.headers.map(headerText), rows: piped.rows };
        i = piped.next - 1;
      }
    }
    if (!table) continue;
    if (tab === null) throw new Error(`${heading}: a table is in no region's tab`);
    const read = SCOPE_OF_TAB[tab];
    if (!read) {
      skipOnce(tab, "a row has no value for this region");
      continue;
    }
    const at = columnsOf(table.headers, `${heading}, ${tab}`);
    if (!at) {
      for (const row of table.rows) skipOnce(linesOf(row[0]!)[0]!, "priced by the kind of its input and output, such as audio");
      continue;
    }
    for (const row of table.rows) {
      const scope = linesOf(row[at.scope!]!).join(" ");
      if (read.scopes.includes(scope)) {
        const model = addRow(out, row, at, read.region);
        if (model !== null) pricedByMode.add(model);
        if (tab === DEFAULT_TAB) seen.add(section);
      } else skipOnce(`${readModel(row[at.model!]!).model} (${tab}, ${scope})`, "a row has no value for this scope");
    }
  }
  for (const name of SECTIONS) if (!seen.has(name)) throw new Error(`no ${SCOPE_OF_TAB[DEFAULT_TAB]!.scopes[0]} price under "${name}"`);
  for (const model of pricedByMode) out.skip(model, "its output price depends on the thinking mode, which a row cannot say");
  // Such a model can have one price for its smaller prompts: alone, that would pass for the price of them all.
  const { listed, ...rest } = out.result();
  return { ...rest, listed: listed.filter(({ key }) => !pricedByMode.has(key.model)) };
}
