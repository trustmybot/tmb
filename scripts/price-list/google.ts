// Google's Gemini API pricing page: one "## " section per model family, its ids in the italic lines under the
// heading, and one table per service tier with the price in the paid column. A table is HTML now; in archived copies it
// is also a pipe table, or the page's own template ("{% table %}" in a "{% tab %}" per tier).
import { isoDate } from "./amounts.ts";
import { readTable } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor, type Step } from "./types.ts";

export const PRICING_URL = "https://aistudio.google.com/docs/pricing.md";
/** Where the page was before; it redirects now, so only its archived copies are read. */
export const FORMER_PRICING_URL = "https://ai.google.dev/gemini-api/docs/pricing.md.txt";

const TIERS = ["standard", "batch", "flex", "priority", "contributor"] as const;
type Variant = { over: number | null; upTo: number | null; steps: Step[] };

/** The text with its HTML entities decoded, each once: `&amp;` last, so text escaped twice is decoded once. */
export function decode(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

/** The text prices of a cell (none = null); a cell that has prices in a form we do not know throws. */
export function parseCell(raw: string): Variant[] | null {
  let text = decode(raw)
    .replace(/\\/g, "")
    .replace(/\*/g, "")
    .replace(/\s+/g, " ")
    .replace(/Equivalent to.*$/, "")
    .replace(/\$[\d.,]+ \/ [\d,]+ tokens per hour \(storage price\)(?: (?:through|starting) [A-Za-z]+ \d{1,2}, \d{4}\.?)?/g, "")
    .replace(/\s+or ~?\$[\d.,]+ ?\/ ?min/g, "")
    .replace(/^Same as Standard\s*/i, "")
    .trim();
  if (/prompts\s*(<=|>)/.test(text)) {
    const tiers = [...text.matchAll(/\$([\d.,]+),\s*prompts\s*(<=|>)\s*(\d+)k/g)];
    if (tiers.length < 2) throw new Error(`cannot read the prompt-size prices in "${raw.trim()}"`);
    return tiers.map((t) => {
      const limit = Number(t[3]) * 1000;
      return { over: t[2] === ">" ? limit : null, upTo: t[2] === "<=" ? limit : null, steps: [{ from: null, amount: Number(t[1]!.replace(/,/g, "")) }] };
    });
  }
  text = text.replace(/\s+$/, "");
  const steps: Step[] = [];
  let undated = 0;
  let through = 0;
  for (const m of text.matchAll(/\$(\d[\d,]*(?:\.\d+)?)(\s*\([^)]*\))?(?:\s+(through|starting) ([A-Za-z]+ \d{1,2}, \d{4}))?\.?(\s+per\b)?/g)) {
    const qualifier = m[2];
    if (m[5] || (qualifier && !/\btext\b/i.test(qualifier))) continue;
    const amount = Number(m[1]!.replace(/,/g, ""));
    if (m[3] === "starting") steps.push({ from: isoDate(m[4]!), amount });
    else if (m[3] === "through") {
      through++;
      steps.push({ from: null, amount });
    }
    else {
      undated++;
      steps.push({ from: null, amount });
    }
  }
  if (steps.length === 0) return null;
  if (through > 0 && !steps.some((s) => s.from !== null)) throw new Error(`cannot read the price that starts after the "through" date in "${raw.trim()}"`);
  const nullFirst = steps.filter((s) => s.from === null).length;
  if (nullFirst > 1 || (undated > 0 && steps.length > 1)) throw new Error(`cannot tell which price is which in "${raw.trim()}"`);
  return [{ over: null, upTo: null, steps: steps.sort((a, b) => (a.from ?? "").localeCompare(b.from ?? "")) }];
}

type Table = { tier: (typeof TIERS)[number]; rows: Map<string, string> };

const isPaidHeader = (header: string): boolean => /^Paid Tier, per 1M tokens/.test(header);
/** The tier named on a line of its own just before a table; a page names none for its only table. */
function tierIn(lines: string[]): Table["tier"] {
  return lines.map((l) => TIERS.find((t) => t === l.trim().replace(/^### /, "").toLowerCase())).findLast((t) => t) ?? "standard";
}

function pipeTables(section: string): Table[] {
  const lines = section.split("\n");
  const found: Table[] = [];
  let previousEnd = 0;
  for (let i = 0; i < lines.length; i++) {
    const table = readTable(lines, i);
    if (!table) continue;
    const paid = table.headers.findIndex(isPaidHeader);
    if (table.headers[0] === "" && paid >= 0) found.push({ tier: tierIn(lines.slice(previousEnd, i)), rows: new Map(table.rows.map((r) => [r[0]!, r[paid]!])) });
    previousEnd = table.next;
    i = table.next - 1;
  }
  return found;
}

function htmlTables(section: string): Table[] {
  const found: Table[] = [];
  let previousEnd = 0;
  for (const m of section.matchAll(/<table>([\s\S]*?)<\/table>/g)) {
    const between = section.slice(previousEnd, m.index);
    previousEnd = m.index + m[0].length;
    const headers = [...(/<thead>([\s\S]*?)<\/thead>/.exec(m[1]!)?.[1] ?? "").matchAll(/<th>([\s\S]*?)<\/th>/g)].map((h) => h[1]!.replace(/\s+/g, " ").trim());
    const paid = headers.findIndex(isPaidHeader);
    if (headers[0] !== "Feature" || paid < 0) continue;
    const rows = new Map<string, string>();
    for (const r of (/<tbody>([\s\S]*?)<\/tbody>/.exec(m[1]!)?.[1] ?? "").matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
      const cells = [...r[1]!.matchAll(/<t[hd]>([\s\S]*?)<\/t[hd]>/g)].map((c) => c[1]!.trim());
      if (cells.length !== headers.length) throw new Error(`a pricing row has ${cells.length} cells under ${headers.length} headers`);
      rows.set(cells[0]!.replace(/\s+/g, " "), cells[paid]!);
    }
    found.push({ tier: tierIn(between.split("\n")), rows });
  }
  return found;
}

/** Text without template tags; a footnote mark goes with its tags, or "$4.00{% sup %}1{% /sup %}" would read as $4.001. */
function withoutTags(text: string): string {
  return text.replace(/\{%\s*sup\s*%\}[\s\S]*?\{%\s*\/sup\s*%\}|\{%[\s\S]*?%\}/g, "").trim();
}

/** The rows of a template table: a line "---" parts two rows, and each cell starts with "* ". Null when it has another form. */
function templateRows(body: string): string[][] | null {
  const rows: string[][] = [[]];
  for (const line of body.split("\n")) {
    const row = rows.at(-1)!;
    const cell = /^\s*\*(?:\s(.*))?$/.exec(line);
    if (/^\s*---\s*$/.test(line)) rows.push([]);
    else if (cell) row.push(cell[1] ?? "");
    else if (row.length > 0) row[row.length - 1] += `\n${line}`;
    else if (line.trim() !== "") return null;
  }
  return rows.every((row) => row.length === rows[0]!.length) ? rows.map((row) => row.map(withoutTags)) : null;
}

/** One template table, or null when it has no price per token. */
function templateTable(body: string, tab: string | undefined, before: string): Table | null {
  const rows = templateRows(body);
  const headers = rows?.[0]?.map((h) => h.replace(/\s+/g, " ")) ?? [];
  const paid = headers.findIndex(isPaidHeader);
  if (!rows || headers[0] !== "Feature" || paid < 0) {
    const pricedOtherwise = rows && headers.some((h) => /^Paid Tier, per (?!.*token)/i.test(h));
    if (pricedOtherwise || !/paid\s+tier/i.test(body)) return null;
    throw new Error(`a template table with a paid column has a form we do not know: "${body.trim().replace(/\s+/g, " ").slice(0, 80)}"`);
  }
  const tier = tab === undefined ? tierIn(before.split("\n")) : TIERS.find((t) => t === tab.trim().toLowerCase());
  if (!tier) throw new Error(`a pricing table is under the tab "${tab}", which is no tier we know`);
  return { tier, rows: new Map(rows.slice(1).map((r) => [r[0]!.replace(/\s+/g, " "), r[paid]!])) };
}

function templateTables(section: string): Table[] {
  const found: Table[] = [];
  const tabs: string[] = [];
  let open: number | null = null;
  let previousEnd = 0;
  for (const m of section.matchAll(/\{%\s*(\/?)(tab|table)(?=[\s%])([\s\S]*?)%\}/g)) {
    const closes = m[1] === "/";
    const end = m.index + m[0].length;
    if (m[2] === "tab") {
      if (closes) tabs.pop();
      else tabs.push(/title="([^"]*)"/.exec(m[3]!)?.[1] ?? "");
    } else if (closes !== (open !== null)) {
      throw new Error("a template table is not closed, or closed twice");
    } else if (open === null) {
      open = end;
    } else {
      const table = templateTable(section.slice(open, m.index), tabs.at(-1), section.slice(previousEnd, open));
      if (table) found.push(table);
      open = null;
      previousEnd = end;
    }
  }
  if (open !== null) throw new Error("a template table is not closed, or closed twice");
  return found;
}

const ROW_KINDS: [RegExp, Key["kind"]][] = [
  [/^(?:Input price|Text input price)(?: \(text[^)]*\))?$/, "input"],
  [/^Output price(?: \(including thinking tokens\))?$/, "output"],
  [/^Context caching price$/, "cache_read"],
];

export function parseGoogle(text: string): ParsedVendor {
  const out = new Collector();
  const cacheWrite = /Starting ([A-Za-z]+ \d{1,2}, \d{4}), cache writes on all Gemini 4 models cost ([\d.]+)x your service tier's base input rate/.exec(text);
  if (!cacheWrite && /cache[- ]writ/i.test(text)) throw new Error("the page mentions cache writes but not in the sentence about Gemini 4 cache writes we know");
  const present = new Set<string>();
  const sections = text.split(/^## /m).slice(1);
  for (const section of sections) {
    const heading = section.slice(0, section.indexOf("\n")).trim();
    const name = heading.replace(/ *\{[#%].*$/, "");
    const ids: string[] = [];
    for (const paragraph of section.slice(heading.length).split(/\n\s*\n/)) {
      const p = withoutTags(paragraph);
      if (!p) continue;
      if (!(p.startsWith("*") && p.endsWith("*"))) break;
      ids.push(...[...p.matchAll(/`([^`]+)`/g)].map((m) => m[1]!));
    }
    for (const id of ids) present.add(id);
    const found = [...htmlTables(section), ...pipeTables(section), ...templateTables(section)];
    if (found.length === 0) continue;
    if (ids.length === 0) {
      const inputCells = found.flatMap((t) => [...t.rows].filter(([label]) => /^Input price/.test(label)).map(([, cell]) => cell));
      if (inputCells.length === 0) continue;
      if (inputCells.some((cell) => parseCell(cell))) throw new Error(`the section "${name}" has a paid text price but no model id under its heading`);
      out.skip(name, "no model id under its heading");
      continue;
    }
    for (const table of found) {
      const prices = new Map<Key["kind"], Variant[]>();
      for (const [label, cell] of table.rows) {
        const kind = ROW_KINDS.find(([re]) => re.test(label))?.[1];
        const variants = kind ? parseCell(cell) : null;
        if (kind && variants) prices.set(kind, variants);
      }
      for (const id of ids) {
        if (!prices.has("input") || !prices.has("output")) {
          out.skip(`${id} (${table.tier})`, "no text input price and text output price");
          continue;
        }
        for (const [kind, variants] of prices) {
          for (const v of variants) out.add({ model: id, kind, tier: table.tier, prompt_over: v.over, prompt_up_to: v.upTo }, v.steps);
        }
        if (cacheWrite && id.startsWith("gemini-4-") && prices.has("cache_read") && table.tier !== "batch") {
          const from = isoDate(cacheWrite[1]!);
          const times = Number(cacheWrite[2]);
          const write = (amount: number): number => Number((amount * times).toPrecision(12));
          for (const v of prices.get("input")!) {
            const base = [...v.steps].reverse().find((s) => s.from === null || s.from <= from);
            if (!base) continue;
            // An input price that steps after the cache write starts takes the cache write with it.
            const later = v.steps.filter((s) => s.from !== null && s.from > from).map((s) => ({ from: s.from, amount: write(s.amount) }));
            out.add({ model: id, kind: "cache_write", cache_ttl: "5m", tier: table.tier, prompt_over: v.over, prompt_up_to: v.upTo }, [{ from, amount: write(base.amount) }, ...later]);
          }
        }
      }
    }
  }
  const result = { ...out.result(), present: [...present] };
  if (result.listed.length === 0) throw new Error("no model with a text input and output price on the page");
  return result;
}
