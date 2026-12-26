// Fireworks' serverless pricing page (markdown): the "Text and vision models" table. A Fast, Ultra-fast, Flex or US
// row links to its base model, but an API call names an id of its own for it, so those ids are looked up on the
// pages that list them. Such an id alone selects the variant and a host reports nothing more, so its price is the
// standard one, without a region. The US address bills the base id at the US price; a run does not say which address
// it called, so that has no row.
import { parseDollars } from "./amounts.ts";
import { cellText, columns, tableUnder } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const PRICING_URL = "https://docs.fireworks.ai/serverless/pricing.md";
/** The ids of the Fast, Ultra-fast and Flex rows. */
export const MODES_URL = "https://docs.fireworks.ai/serverless/serverless-modes.md";
/** The ids of the US rows. */
export const US_URL = "https://docs.fireworks.ai/serverless/us-only-serverless.md";
/** The ids that ask for Spot by themselves. */
export const SPOT_URL = "https://docs.fireworks.ai/guides/spot-serverless.md";

const HEADING = "Text and vision models";
const ACCOUNT = "accounts/fireworks";
const TIER_COLUMNS = ["standard", "priority", "spot"] as const;
const KINDS_IN_CELL: Key["kind"][] = ["input", "cache_read", "output"];
const NO_PRICE = "—";
/** What the id of a variant ends in, by the word at the end of its row's name. */
const SPEED_SUFFIX: Record<string, string> = { Fast: "-fast", "Ultra-fast": "-ultrafast", Flex: "-flex" };
const US_SUFFIX = "-us";
const SPOT_SUFFIX = "-spot";

/** `suffix`: what the row's own id ends in, "" for the base model. */
type TableRow = { name: string; slug: string; suffix: string; hasSpeed: boolean };

function readRow(cell: string): TableRow {
  const link = /^\[([^\]]+)\]\(https:\/\/app\.fireworks\.ai\/models\/fireworks\/([a-z0-9][a-z0-9._-]*)\)$/.exec(cell);
  if (!link) throw new Error(`cannot read a model id from "${cell}"`);
  // Copies up to August 2026 write US without parentheses.
  const m = /^.+?(?: (Fast|Ultra-fast|Flex))?( \(US\)| US)?(?: \(Preview\))?$/.exec(link[1]!)!;
  return { name: link[1]!, slug: link[2]!, suffix: (m[1] === undefined ? "" : SPEED_SUFFIX[m[1]]!) + (m[2] === undefined ? "" : US_SUFFIX), hasSpeed: m[1] !== undefined };
}

/** The ids a page gives in backticks. */
function listedIds(page: string, what: string): string[] {
  const ids = [...page.matchAll(/`(accounts\/fireworks\/(?:models|routers)\/[a-z0-9][a-z0-9._-]*)`/g)].map((m) => m[1]!);
  if (ids.length === 0) throw new Error(`the page of ${what} lists no model ids`);
  return ids;
}

const COLUMN_NAME = String.raw`\*\*(?:Standard|Priority|Spot)\*\*`;
const ORDER = new RegExp(String.raw`In each (${COLUMN_NAME}(?:(?:, or |, | or )${COLUMN_NAME})*) cell, prices are \*\*input / cached input / output\*\* \(USD per 1M tokens\), in that order\.`);
/** Words that state what a cell holds, or in what order. */
const ABOUT_ORDER = /\bcells?\b|\border\b|\/ (?:cached input|input|output)\b/i;

/** Throws unless the text of the table's section says once, and of each of these columns, that a cell is input, cached input and output. */
function requireOrder(pricing: string, tiers: readonly string[]): void {
  const section = pricing.split(/^#{1,6} /m).find((part) => part.split("\n", 1)[0]!.trim() === HEADING) ?? "";
  const prose = section.split("\n").filter((line) => !line.trimStart().startsWith("|")).join("\n");
  const stated = ORDER.exec(prose);
  const cells = stated?.[1]!.toLowerCase();
  const unstated = tiers.filter((tier) => !cells?.includes(`**${tier}**`));
  if (unstated.length > 0) throw new Error(`${HEADING}: the page does not state in the form we know that ${unstated.join(", ")} prices are input, cached input and output, in that order`);
  const rest = prose.split(stated![0]);
  if (rest.length > 2 || rest.some((text) => ABOUT_ORDER.test(text))) throw new Error(`${HEADING}: the page states the order of a cell's prices more than once`);
}

/** Input, cached input and output of a cell such as "$3.00 / $0.30 / $15.00", or null when it has no price. */
function readPrices(cell: string, what: string): number[] | null {
  if (cell === NO_PRICE) return null;
  const parts = cell.split(" / ");
  if (parts.length !== KINDS_IN_CELL.length) throw new Error(`${what}: cannot read input, cached input and output from "${cell}"`);
  return parts.map((part) => parseDollars(part, what));
}

/** The models and tiers a price stands for: a request asks for priority or spot by tier, and some ids ask for spot by themselves. */
function keysOf({ slug, suffix, hasSpeed }: TableRow, column: (typeof TIER_COLUMNS)[number], listed: ReadonlySet<string>): Pick<Key, "model" | "tier">[] {
  const idOf = (name: string): string | undefined => ["models", "routers"].map((kind) => `${ACCOUNT}/${kind}/${name}`).find((id) => listed.has(id));
  const own = suffix === "" ? `${ACCOUNT}/models/${slug}` : idOf(slug + suffix);
  const spot = column === "spot" ? idOf(slug + suffix + SPOT_SUFFIX) : undefined;
  // The pages give Spot on a Flex model by its own id only, never as a tier of the Flex id.
  const isTierOfOwn = !(hasSpeed && column === "spot");
  const keys: Pick<Key, "model" | "tier">[] = own !== undefined && isTierOfOwn ? [{ model: own, tier: column }] : [];
  if (spot !== undefined) keys.push({ model: spot, tier: "standard" });
  return keys;
}

export function parseFireworks(pricing: string, modes: string, usOnly: string, spot: string): ParsedVendor {
  const listed = new Set([...listedIds(modes, "serverless modes"), ...listedIds(usOnly, "US-only models"), ...listedIds(spot, "Spot models")]);
  const table = tableUnder(pricing, HEADING);
  // Copies up to August 2026 have no Spot column.
  const tiers = TIER_COLUMNS.filter((tier) => tier !== "spot" || table.headers.includes("Spot"));
  const at = columns(table.headers, ["model", ...tiers], HEADING);
  if (table.rows.length === 0) throw new Error(`no model under "${HEADING}"`);
  requireOrder(pricing, tiers);
  const out = new Collector();
  for (const cells of table.rows) {
    const row = readRow(cells[at.model!]!);
    for (const column of tiers) {
      const prices = readPrices(cellText(cells[at[column]!]!), `${row.name} ${column}`);
      if (prices === null) continue;
      const keys = keysOf(row, column, listed);
      if (keys.length === 0) out.skip(`${row.name} (${column})`, `Fireworks' pages list no id that ends in ${row.slug}${row.suffix}`);
      for (const key of keys) KINDS_IN_CELL.forEach((kind, i) => out.add({ ...key, kind }, [{ from: null, amount: prices[i]! }]));
    }
  }
  return out.result();
}
