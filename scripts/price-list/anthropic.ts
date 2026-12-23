// Anthropic's pricing page (markdown): the model, fast mode and batch tables, and the data residency sentence.
import { parseDollars, round } from "./amounts.ts";
import { columns, plainCell, readTable, stripLinks, type RawTable } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const PRICING_URL = "https://platform.claude.com/docs/en/about-claude/pricing.md";
export const DEPRECATIONS_URL = "https://platform.claude.com/docs/en/about-claude/model-deprecations.md";

export const MODEL_NAME = /^Claude [A-Za-z]+(?: [A-Za-z]+)* (\d+)(?:\.(\d+))?$/;

type Model = { name: string; id: string; version: [number, number]; over: number | null; upTo: number | null };
type Standard = Model & { input: number; write5m: number; write1h: number; read: number; output: number };

/** The first table under the heading with this text; the heading or the table missing throws. */
function tableUnder(text: string, heading: string): RawTable {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^#{1,6} /.test(l) && l.replace(/^#+\s*/, "").trim() === heading);
  if (at < 0) throw new Error(`the heading "${heading}" is gone`);
  for (let i = at + 1; i < lines.length && !/^#{1,6} /.test(lines[i]!); i++) {
    const table = readTable(lines, i);
    if (table) return table;
  }
  throw new Error(`no table under "${heading}"`);
}

/** The API ids of the "Model status" table of the deprecations page. */
function apiIds(deprecations: string): string[] {
  const table = tableUnder(deprecations, "Model status");
  const col = table.headers.indexOf("API model name");
  if (col < 0) throw new Error(`Model status: no "API model name" column, headers are [${table.headers.join(" | ")}]`);
  return table.rows.map((r) => plainCell(r[col]!));
}

function removeGroup(text: string, opening: RegExp): string {
  const m = opening.exec(text);
  if (!m) return text;
  let depth = 0;
  for (let i = m.index; i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")" && --depth === 0) return removeGroup(text.slice(0, m.index) + text.slice(i + 1), opening);
  }
  throw new Error(`unbalanced parenthesis in "${text}"`);
}

/** The models of a row: one, or several joined by " / " that share the row's prices. A name that is not a known model throws. */
function parseModels(cell: string, ids: string[]): Model[] {
  const text = stripLinks(cell).replace(/<sup>[\s\S]*?<\/sup>/g, "");
  const names = removeGroup(removeGroup(text, /\(limited availability/), /\(retired/).split(" / ");
  const models = names.map((name) => parseModel(name, ids));
  if (models.length > 1 && models.some((m) => m.over !== null || m.upTo !== null)) throw new Error(`cannot tell which models the prompt size in "${text.trim()}" is for`);
  return models;
}

/** The ids, with or without a date at the end, of the model with this name. */
export function idsNamed(name: string, ids: readonly string[]): string[] {
  const slug = name.toLowerCase().replace(/\./g, "-").replace(/\s+/g, "-");
  return ids.filter((id) => new RegExp(`^${slug}(-\\d{8})?$`).test(id));
}

function parseModel(text: string, ids: string[]): Model {
  let over: number | null = null;
  let upTo: number | null = null;
  text = text.replace(/\(for prompts (up to|over) ([\d,]+) tokens\)/, (_m, how: string, n: string) => {
    if (how === "over") over = Number(n.replace(/,/g, ""));
    else upTo = Number(n.replace(/,/g, ""));
    return "";
  });
  const name = text.replace(/\s+/g, " ").trim();
  const version = MODEL_NAME.exec(name);
  if (!version) throw new Error(`model name "${name}" is not "Claude <family> <version>"`);
  const found = idsNamed(name, ids);
  if (found.length !== 1) throw new Error(`${name}: ${found.length} ids on the deprecations page match`);
  return { name, id: found[0]!, version: [Number(version[1]), Number(version[2] ?? 0)], over, upTo };
}

function mtok(cell: string, what: string): number {
  return parseDollars(plainCell(cell).replace(/\s*(USD\s*)?\/\s*MTok$/, ""), what);
}

/** [first version with the multiplier, the multiplier], read from the data residency sentence. */
function residency(text: string): { from: [number, number]; multiplier: number } {
  const m = /For Claude (\d+)\.(\d+) and later models, specifying US-only inference[\s\S]{0,300}?incurs a (\d+(?:\.\d+)?)x multiplier/.exec(text);
  if (!m) throw new Error("the data residency sentence (US-only inference, a multiplier for Claude 4.6 and later) is gone");
  return { from: [Number(m[1]), Number(m[2])], multiplier: Number(m[3]) };
}

export function parseAnthropic(pricing: string, deprecations: string): ParsedVendor {
  const ids = apiIds(deprecations);
  const geo = residency(pricing);
  const out = new Collector();
  const emit = (m: Model, key: Pick<Key, "kind" | "tier"> & Partial<Key>, amount: number): void => {
    const base = { ...key, model: m.id, prompt_over: m.over, prompt_up_to: m.upTo };
    out.add(base, [{ from: null, amount: round(amount) }]);
    const us = m.version[0] > geo.from[0] || (m.version[0] === geo.from[0] && m.version[1] >= geo.from[1]);
    if (us) out.add({ ...base, region: "us" }, [{ from: null, amount: round(amount * geo.multiplier) }]);
  };

  const modelTable = tableUnder(pricing, "Model pricing");
  const c = columns(modelTable.headers, ["model", "base input tokens", "5m cache writes", "1h cache writes", "cache hits and refreshes", "output tokens"], "Model pricing");
  const standard: Standard[] = modelTable.rows.flatMap((r) => {
    const prices = {
      input: mtok(r[c["base input tokens"]!]!, "base input"),
      write5m: mtok(r[c["5m cache writes"]!]!, "5m cache writes"),
      write1h: mtok(r[c["1h cache writes"]!]!, "1h cache writes"),
      read: mtok(r[c["cache hits and refreshes"]!]!, "cache hits"),
      output: mtok(r[c["output tokens"]!]!, "output"),
    };
    return parseModels(r[c.model!]!, ids).map((m) => ({ ...m, ...prices }));
  });
  for (const s of standard) {
    emit(s, { kind: "input", tier: "standard" }, s.input);
    emit(s, { kind: "output", tier: "standard" }, s.output);
    emit(s, { kind: "cache_write", cache_ttl: "5m", tier: "standard" }, s.write5m);
    emit(s, { kind: "cache_write", cache_ttl: "1h", tier: "standard" }, s.write1h);
    emit(s, { kind: "cache_read", tier: "standard" }, s.read);
  }

  // The page says multipliers stack: a tier's cache price is its input price times the standard cache / input ratio.
  const tierRows = (heading: string, tier: "fast" | "batch", inputHeader: string, outputHeader: string): void => {
    const table = tableUnder(pricing, heading);
    const t = columns(table.headers, ["model", inputHeader, outputHeader], heading);
    for (const r of table.rows) {
      const input = mtok(r[t[inputHeader]!]!, `${heading} input`);
      const output = mtok(r[t[outputHeader]!]!, `${heading} output`);
      for (const m of parseModels(r[t.model!]!, ids)) {
        const s = standard.find((x) => x.id === m.id && x.over === m.over && x.upTo === m.upTo);
        if (!s) throw new Error(`${heading}: ${m.name} has no row in Model pricing`);
        if (s.input === 0) throw new Error(`${heading}: ${m.name} has a base input price of 0, so its cache prices cannot be scaled`);
        emit(m, { kind: "input", tier }, input);
        emit(m, { kind: "output", tier }, output);
        emit(m, { kind: "cache_write", cache_ttl: "5m", tier }, (input * s.write5m) / s.input);
        emit(m, { kind: "cache_write", cache_ttl: "1h", tier }, (input * s.write1h) / s.input);
        emit(m, { kind: "cache_read", tier }, (input * s.read) / s.input);
      }
    }
  };
  tierRows("Fast mode pricing", "fast", "input", "output");
  tierRows("Batch processing", "batch", "batch input", "batch output");
  return out.result();
}
