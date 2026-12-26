// MiniMax's pricing page (markdown): the tables of its "LLM" section, which are the official models, the third-party
// models it resells, and the older models in a collapsed block with a tab per service tier.
import { parseDollars } from "./amounts.ts";
import { cellText, columns, readTable, unquoted } from "./markdown.ts";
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
  const lines = text.split("\n");
  const from = lines.findIndex((l) => l.trim() === "## LLM");
  if (from < 0) throw new Error('the heading "LLM" is gone');
  const length = lines.slice(from + 1).findIndex((l) => l.startsWith("## "));
  return lines.slice(from + 1, length < 0 ? undefined : from + 1 + length).map(unquoted);
}

/** "MiniMax-M3 ≤ 512k input tokens Permanent 50% off": the id, then where it runs, the prompt sizes and a lasting discount the price already has. */
function readModel(text: string): Pick<Key, "model" | "region" | "prompt_over" | "prompt_up_to"> {
  const m = /^(MiniMax-[A-Za-z0-9][A-Za-z0-9._-]*)( US Hosting \(by partners\))?(?: ([≤>]) (\d+)k input tokens\*?)?(?: Permanent \d+% off)?$/.exec(text);
  if (!m) throw new Error(`cannot read a model id from "${text}"`);
  const limit = m[4] === undefined ? null : Number(m[4]) * 1000;
  return { model: m[1]!, region: m[2] ? "us" : null, prompt_over: m[3] === ">" ? limit : null, prompt_up_to: m[3] === "≤" ? limit : null };
}

/** The price in force: a struck-through one beside it is the old one. */
const inForce = (cell: string): string => cell.replace(/~~[^~]*~~/g, "").trim();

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
