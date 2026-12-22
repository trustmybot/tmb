// What a run's or session's tokens cost: its usage priced by the vendors' rows, per model and UTC day.
import type { ModelUsage, UsagePart } from "./runs.ts";

/**
 * One row of the published price file (docs/contributing/PRICE_LIST.md); `id` grows in the file's
 * order. `amount` is per million tokens, and null once the vendor stopped listing the price.
 */
export type PriceRow = {
  id: number;
  vendor: string;
  model: string;
  kind: "input" | "output" | "cache_read" | "cache_write";
  cacheTtl: string | null;
  tier: string;
  promptOver: number | null;
  promptUpTo: number | null;
  region: string | null;
  amount: number | null;
  currency: string;
  validFrom: string;
};

/** What one model cost on one UTC day, in one currency. `low` and `high` differ when more than one price may apply; `prices` holds the ids of the rows that set them. */
export type AmountLine = { model: string; day: string; currency: string; low: number; high: number; prices: number[] };

/** The amount of a whole cost, or why it has none: a sum that leaves tokens out would read as a smaller cost. */
export type Amount = { ok: true; lines: AmountLine[] } | { ok: false; why: "not_measured" | "not_split" | "before_first_price" | "no_price"; model?: string; day?: string };

type ListedRow = PriceRow & { amount: number };
/** Tokens of one kind; `cacheTtls` holds the lifetimes whose rows may price them, and undefined is any. */
type Count = { kind: PriceRow["kind"]; tokens: number; cacheTtls?: readonly (string | null)[] };
type PricedCount = { currency: string; low: number; high: number; prices: number[] };

const TOKENS_PER_PRICE = 1_000_000;
const DEFAULT_TIER = "standard";

/** The row in force at a time for each condition a price depends on, a withdrawn one included. */
function rowsInForce(rows: readonly PriceRow[], at: number): PriceRow[] {
  const inForce = new Map<string, PriceRow>();
  for (const row of rows) {
    const from = Date.parse(row.validFrom);
    if (from > at) continue;
    const condition = JSON.stringify([row.kind, row.cacheTtl, row.tier, row.promptOver, row.promptUpTo, row.region]);
    const held = inForce.get(condition);
    const heldFrom = held === undefined ? -Infinity : Date.parse(held.validFrom);
    if (held === undefined || from > heldFrom || (from === heldFrom && row.id > held.id)) inForce.set(condition, row);
  }
  return [...inForce.values()];
}

function countsOf(part: UsagePart, rows: readonly PriceRow[]): Count[] {
  const lifetimes = Object.entries(part.cacheWrites ?? {});
  const knownWrites = lifetimes.reduce((sum, [, tokens]) => sum + tokens, 0);
  const hasRowsOf = (lifetime: string) => rows.some((row) => row.kind === "cache_write" && row.cacheTtl === lifetime);
  const counts: Count[] = [
    { kind: "input", tokens: part.inputTokens },
    { kind: "output", tokens: part.outputTokens },
    { kind: "cache_read", tokens: part.cacheReadTokens },
    ...lifetimes.map(([lifetime, tokens]): Count => ({ kind: "cache_write", tokens, cacheTtls: [hasRowsOf(lifetime) ? lifetime : null] })),
    { kind: "cache_write", tokens: part.cacheWriteTokens - knownWrites },
  ];
  return counts.filter((count) => count.tokens > 0);
}

/** Whether a row's conditions may hold for a part. Both prompt ranges leave out their lower bound and hold their upper one. */
function fits(row: PriceRow, part: UsagePart): boolean {
  const over = Math.max(row.promptOver ?? -Infinity, part.promptOver ?? -Infinity);
  const upTo = Math.min(row.promptUpTo ?? Infinity, part.promptUpTo ?? Infinity);
  return row.tier === (part.tier ?? DEFAULT_TIER) && row.region === part.region && over < upTo;
}

/** A count at its cheapest and dearest fitting rows; null when none fits, or when they are in currencies that cannot be compared. */
function priceCount(count: Count, fitting: readonly PriceRow[]): PricedCount | null {
  const rows = fitting.filter((row): row is ListedRow => row.amount !== null && row.kind === count.kind && (count.cacheTtls === undefined || count.cacheTtls.includes(row.cacheTtl)));
  const [first] = rows;
  if (first === undefined || rows.some((row) => row.currency !== first.currency)) return null;
  const amounts = rows.map((row) => row.amount);
  const cheapest = Math.min(...amounts);
  const dearest = Math.max(...amounts);
  return {
    currency: first.currency,
    low: (count.tokens * cheapest) / TOKENS_PER_PRICE,
    high: (count.tokens * dearest) / TOKENS_PER_PRICE,
    prices: rows.filter((row) => row.amount === cheapest || row.amount === dearest).map((row) => row.id),
  };
}

/** Adds in one fixed order before it rounds, since float addition in another order can round to another figure. */
const total = (amounts: readonly number[]): number => Number([...amounts].sort((a, b) => a - b).reduce((sum, amount) => sum + amount, 0).toFixed(10));

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const hasTokens = (usage: ModelUsage): boolean => [usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens].some((tokens) => tokens !== 0);

/** Prices a cost at the rows in force when each part was first used. One model or day without a price leaves the whole cost without an amount. */
export function amountOf(cost: ModelUsage[] | null, rows: readonly PriceRow[]): Amount {
  if (cost === null || cost.length === 0) return { ok: false, why: "not_measured" };
  const lines = new Map<string, { model: string; day: string; currency: string; counts: PricedCount[] }>();
  for (const usage of cost.filter(hasTokens)) {
    const { model, parts } = usage;
    if (parts === undefined || parts.length === 0) return { ok: false, why: "not_split", model };
    const modelRows = rows.filter((row) => row.model === model);
    if (new Set(modelRows.map((row) => row.vendor)).size !== 1) return { ok: false, why: "no_price", model };
    for (const part of parts) {
      const at = Date.parse(part.firstUsedAt);
      const day = new Date(at).toISOString().slice(0, 10);
      if (modelRows.every((row) => Date.parse(row.validFrom) > at)) return { ok: false, why: "before_first_price", model, day };
      const inForce = rowsInForce(modelRows, at);
      const fitting = inForce.filter((row) => fits(row, part));
      for (const count of countsOf(part, inForce)) {
        const priced = priceCount(count, fitting);
        if (priced === null) return { ok: false, why: "no_price", model, day };
        const key = JSON.stringify([day, model, priced.currency]);
        const line = lines.get(key) ?? { model, day, currency: priced.currency, counts: [] };
        line.counts.push(priced);
        lines.set(key, line);
      }
    }
  }
  return {
    ok: true,
    lines: [...lines.values()]
      .sort((a, b) => compare(a.day, b.day) || compare(a.model, b.model) || compare(a.currency, b.currency))
      .map(({ model, day, currency, counts }) => ({
        model,
        day,
        currency,
        low: total(counts.map((count) => count.low)),
        high: total(counts.map((count) => count.high)),
        prices: [...new Set(counts.flatMap((count) => count.prices))].sort((a, b) => a - b),
      })),
  };
}
