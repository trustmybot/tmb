// What a run has spent at list prices, for a limit tmb keeps itself (ADAPTERS.md, "A role on the user's own API key"): one
// figure, the dearer where more than one price may apply, and none at all when part of the use has no price.
import { amountOf, type PriceRow } from "./amounts.ts";
import type { ModelUsage } from "./usage.ts";

const LIMIT_CURRENCY = "USD";

/** What was spent, in US dollars, or the first model whose use the prices do not cover. */
export type Spent = { readonly usd: number } | { readonly unpriced: string };

/** What `cost` comes to at `rows`, the prices of `provider`. */
export function spentOf(cost: ModelUsage[] | null, rows: readonly PriceRow[], provider: string): Spent {
  const { lines, missing } = amountOf(cost, rows, provider) ?? { lines: [], missing: [] };
  const unpriced = missing[0]?.model ?? lines.find(({ currency }) => currency !== LIMIT_CURRENCY)?.model;
  return unpriced === undefined ? { usd: lines.reduce((sum, { high }) => sum + high, 0) } : { unpriced };
}

/** Whether `rows` price what every request has, its input and its output, of `model` at the time `at`. */
export function pricesModel(model: string, rows: readonly PriceRow[], provider: string, at: Date): boolean {
  const tokens = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const request = { firstUsedAt: at.toISOString(), tier: null, region: null, promptOver: null, promptUpTo: null, ...tokens };
  return "usd" in spentOf([{ model, ...tokens, parts: [request] }], rows, provider);
}
