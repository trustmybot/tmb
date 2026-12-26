// MiniMax's pricing page (markdown): the tables of its "LLM" section, which are the official models, the third-party
// models it resells, and the older models in a collapsed block with a tab per service tier.
import { parseDollars } from "./amounts.ts";
import { asMarkdown } from "./html.ts";
import { cellText, columns, inForce, readTable, unquoted } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const PRICING_URL = "https://platform.minimax.io/docs/pricing/overview.md";

const OFFICIAL = "Official Models";
const THIRD_PARTY = "Third-Party Models";
const LEGACY = "Legacy Models";
/** The tables of MiniMax's own models and the tier of each; each must be on the page. */
const TIER_OF_TABLE: Record<string, Key["tier"]> = { [OFFICIAL]: "standard", [`${LEGACY}: Standard`]: "standard", [`${LEGACY}: Priority`]: "priority" };
const PRICE_COLUMNS: Record<string, Key["kind"]> = { "input $ / m tokens": "input", "output $ / m tokens": "output", "prompt caching read $ / m tokens": "cache_read" };

/** The lines of the "LLM" section, without block quote marks. */
function llmSection(text: string): string[] {
  return quotedLlmSection(text).map(unquoted);
}

function quotedLlmSection(text: string): string[] {
  const lines = text.split("\n");
  const from = lines.findIndex((l) => l.trim() === "## LLM");
  if (from < 0) throw new Error('the heading "LLM" is gone');
  const length = lines.slice(from + 1).findIndex((l) => l.startsWith("## "));
  return lines.slice(from + 1, length < 0 ? undefined : from + 1 + length);
}

/** "MiniMax-M3 ≤ 512k input tokens Permanent 50% off": the id, then where it runs, the prompt sizes and a lasting discount the price already has. */
function readModel(text: string): Pick<Key, "model" | "region" | "prompt_over" | "prompt_up_to"> {
  const m = /^(MiniMax-[A-Za-z0-9][A-Za-z0-9._-]*)( US Hosting \(by partners\))?(?: ([≤>]) (\d+)k input tokens\*?)?(?: Permanent \d+% off)?$/.exec(text);
  if (!m) throw new Error(`cannot read a model id from "${text}"`);
  const limit = m[4] === undefined ? null : Number(m[4]) * 1000;
  return { model: m[1]!, region: m[2] ? "us" : null, prompt_over: m[3] === ">" ? limit : null, prompt_up_to: m[3] === "≤" ? limit : null };
}

export function parseMiniMax(text: string): ParsedVendor {
  const lines = llmSection(text);
  const out = new Collector();
  const seen = new Set<string>();
  let place: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const title = /^(?:#{3,6}|\[accordion\]) (.+)$/.exec(lines[i]!);
    if (title) place = title[1]!.trim();
    const tab = /^\[tab\] (.+)$/.exec(lines[i]!);
    if (tab) place = `${LEGACY}: ${cellText(tab[1]!).replace(/\*$/, "")}`;
    const table = readTable(lines, i);
    if (!table) continue;
    i = table.next - 1;
    const tier = place === null ? undefined : TIER_OF_TABLE[place];
    if (!tier && place !== THIRD_PARTY) throw new Error(`unknown table under "${place}", headers are [${table.headers.join(" | ")}]`);
    const at = columns(table.headers.map(cellText), ["model", ...Object.keys(PRICE_COLUMNS)], place!);
    seen.add(place!);
    for (const row of table.rows) {
      const name = cellText(row[at.model!]!);
      if (!tier) {
        out.skip(name, "another maker's model, and the page does not say the id MiniMax's API takes for it");
        continue;
      }
      const key = readModel(name);
      for (const [column, kind] of Object.entries(PRICE_COLUMNS)) {
        out.add({ ...key, kind, tier }, [{ from: null, amount: parseDollars(inForce(cellText(row[at[column]!]!)), `${name} ${column}`) }]);
      }
    }
  }
  for (const name of Object.keys(TIER_OF_TABLE)) if (!seen.has(name)) throw new Error(`no table under "${name}"`);
  return out.result();
}

const TIER_OF_TAB: Record<string, Key["tier"]> = { Standard: "standard", Priority: "priority" };
const UNIT = / ?(?:\$ )?\/ M tokens$/i;
const ARCHIVED_COLUMNS: Record<string, Key["kind"]> = { input: "input", output: "output", "prompt caching read": "cache_read" };

/**
 * Reads an archived copy, in markdown or as HTML. The page had other layouts before: tables without a heading, tabs
 * outside the older models or written as tags, and the unit in the cells. A table outside a tab has standard prices.
 */
export function parseArchivedMiniMax(page: string): ParsedVendor {
  const quoted = quotedLlmSection(asMarkdown(page).replace(/<br ?\/?>/g, " "));
  const lines = quoted.map(unquoted);
  const depthOf = (i: number): number => (quoted[i]!.slice(0, quoted[i]!.length - lines[i]!.length).match(/>/g) ?? []).length;
  const out = new Collector();
  let heading: string | null = null;
  let tab: { name: string; depth: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (tab && ((lines[i]!.trim() !== "" && depthOf(i) < tab.depth) || /^\s*<\/Tab>/.test(lines[i]!))) tab = null;
    heading = /^#{3,6} (.+)$/.exec(lines[i]!)?.[1]?.trim() ?? heading;
    const opened = /^(?:\[tab\] (.+)|\s*<Tab title="([^"]+)">)$/.exec(lines[i]!);
    if (opened) tab = { name: cellText(opened[1] ?? opened[2]!).replace(/\*$/, ""), depth: depthOf(i) };
    const table = readTable(lines, i);
    if (!table) continue;
    i = table.next - 1;
    if (heading === THIRD_PARTY && !tab) continue;
    const tier = tab ? TIER_OF_TAB[tab.name] : "standard";
    if (!tier) throw new Error(`unknown tab "${tab?.name}"`);
    const headers = table.headers.map(cellText);
    const names = headers.map((h) => h.replace(UNIT, "").toLowerCase());
    if (!["model", ...Object.keys(ARCHIVED_COLUMNS)].every((name) => names.includes(name))) throw new Error(`unknown table shape, headers are [${headers.join(" | ")}]`);
    for (const row of table.rows) {
      const name = cellText(row[names.indexOf("model")]!);
      const key = readModel(name);
      for (const [column, kind] of Object.entries(ARCHIVED_COLUMNS)) {
        const at = names.indexOf(column);
        const cell = inForce(cellText(row[at]!));
        if (UNIT.test(headers[at]!) === UNIT.test(cell)) throw new Error(`${name} ${column}: cannot read the unit of "${cell}"`);
        out.add({ ...key, kind, tier }, [{ from: null, amount: parseDollars(cell.replace(UNIT, ""), `${name} ${column}`) }]);
      }
    }
  }
  const parsed = out.result();
  if (parsed.listed.length === 0) throw new Error('no table under "LLM"');
  return parsed;
}
