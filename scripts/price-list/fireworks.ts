// Fireworks' serverless pricing page (markdown): the "Text and vision models" table. A Fast, Ultra-fast, Flex or US
// row links to its base model, but an API call names an id of its own for it, so those ids are looked up on the
// pages that list them.
import { parseDollars } from "./amounts.ts";
import { cellText, columns, tableUnder } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const PRICING_URL = "https://docs.fireworks.ai/serverless/pricing.md";
/** The ids of the Fast, Ultra-fast and Flex rows. */
export const MODES_URL = "https://docs.fireworks.ai/serverless/serverless-modes.md";
/** The ids of the US rows. */
export const US_URL = "https://docs.fireworks.ai/serverless/us-only-serverless.md";

const HEADING = "Text and vision models";
const ACCOUNT = "accounts/fireworks";
const TIER_COLUMNS = ["standard", "priority", "spot"] as const;
const KINDS_IN_CELL: Key["kind"][] = ["input", "cache_read", "output"];
const NO_PRICE = "—";
/** A row's speed, by the word at the end of its name; `suffix` is what its id ends in. */
const SPEEDS: Record<string, { tier: Key["tier"]; suffix: string }> = {
  Fast: { tier: "fast", suffix: "-fast" },
  "Ultra-fast": { tier: "ultrafast", suffix: "-ultrafast" },
  Flex: { tier: "flex", suffix: "-flex" },
};

type TableRow = { name: string; slug: string; speed: (typeof SPEEDS)[string] | null; isUs: boolean };

function readRow(cell: string): TableRow {
  const link = /^\[([^\]]+)\]\(https:\/\/app\.fireworks\.ai\/models\/fireworks\/([a-z0-9][a-z0-9._-]*)\)$/.exec(cell);
  if (!link) throw new Error(`cannot read a model id from "${cell}"`);
  // Copies up to August 2026 write US without parentheses.
  const m = /^.+?(?: (Fast|Ultra-fast|Flex))?( \(US\)| US)?(?: \(Preview\))?$/.exec(link[1]!)!;
  return { name: link[1]!, slug: link[2]!, speed: m[1] === undefined ? null : SPEEDS[m[1]]!, isUs: m[2] !== undefined };
}

/** The ids a page gives in backticks. */
function listedIds(page: string, what: string): string[] {
  const ids = [...page.matchAll(/`(accounts\/fireworks\/(?:models|routers)\/[a-z0-9][a-z0-9._-]*)`/g)].map((m) => m[1]!);
  if (ids.length === 0) throw new Error(`the page of ${what} lists no model ids`);
  return ids;
}

/** Input, cached input and output of a cell such as "$3.00 / $0.30 / $15.00", or null when it has no price. */
function readPrices(cell: string, what: string): number[] | null {
  if (cell === NO_PRICE) return null;
  const parts = cell.split(" / ");
  if (parts.length !== KINDS_IN_CELL.length) throw new Error(`${what}: cannot read input, cached input and output from "${cell}"`);
  return parts.map((part) => parseDollars(part, what));
}

export function parseFireworks(pricing: string, modes: string, usOnly: string): ParsedVendor {
  const routers = new Set([...listedIds(modes, "serverless modes"), ...listedIds(usOnly, "US-only models")]);
  const table = tableUnder(pricing, HEADING);
  // Copies up to August 2026 have no Spot column.
  const tiers = TIER_COLUMNS.filter((tier) => tier !== "spot" || table.headers.includes("Spot"));
  const at = columns(table.headers, ["model", ...tiers], HEADING);
  if (table.rows.length === 0) throw new Error(`no model under "${HEADING}"`);
  const out = new Collector();
  for (const row of table.rows) {
    const { name, slug, speed, isUs } = readRow(row[at.model!]!);
    const base = `${ACCOUNT}/models/${slug}`;
    const router = `${ACCOUNT}/routers/${slug}${speed?.suffix ?? ""}${isUs ? "-us" : ""}`;
    const hasOwnId = speed !== null || isUs;
    if (hasOwnId && !routers.has(router)) out.skip(name, `${router} is not an id Fireworks' pages list`);
    for (const column of tiers) {
      const prices = readPrices(cellText(row[at[column]!]!), `${name} ${column}`);
      if (prices === null) continue;
      if (speed !== null && column !== "standard") {
        out.skip(`${name} (${column})`, `a row cannot state ${speed.tier} and ${column} at once`);
        continue;
      }
      const models = hasOwnId ? (routers.has(router) ? [router] : []) : [base];
      // The US address bills a standard request for the base id at the US price; other tiers need the US id.
      if (isUs && speed === null && column === "standard") models.push(base);
      for (const model of models) {
        KINDS_IN_CELL.forEach((kind, i) => out.add({ model, kind, tier: speed?.tier ?? column, region: isUs ? "us" : null }, [{ from: null, amount: prices[i]! }]));
      }
    }
  }
  return out.result();
}
