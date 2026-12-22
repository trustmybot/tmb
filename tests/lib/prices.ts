// The published price file and split usage, made up for the tests of the price copy. No network.
import type { ModelUsage, Store } from "../../src/engine/index.ts";

export const PRICED_AT = "2026-12-20T07:00:00.000Z";

/** A price row as the published file writes it. */
export const price = (over: Record<string, unknown> = {}) => ({
  vendor: "anthropic", model: "a", kind: "input", cache_ttl: null, tier: "standard", prompt_over: null, prompt_up_to: null, region: null,
  amount: 3, currency: "USD", valid_from: PRICED_AT, valid_from_basis: "first_seen", fetched_at: PRICED_AT, source: "https://example.test/prices", ...over,
});
export const exchangeDay = (over: Record<string, unknown> = {}) => ({ date: "2026-12-18", base: "EUR", rates: { USD: 1.07 }, fetched_at: PRICED_AT, ...over });

/** A fetch that answers with the published file these rows and days make, or with a 503 for null. */
export function priceFetch(file: { prices?: unknown[]; days?: unknown[] } | null): typeof fetch {
  const answer = async (): Promise<Response> =>
    file === null ? new Response("down", { status: 503 }) : Response.json({ schema_version: 1, vendors: {}, prices: file.prices ?? [], exchange_rates: { days: file.days ?? [exchangeDay()] } });
  return answer as unknown as typeof fetch;
}

/** One model's usage, split into one part, so it can be priced. */
export const splitUsage = (model: string): ModelUsage => {
  const tokens = { inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  return { model, ...tokens, parts: [{ firstUsedAt: "2026-12-21T10:00:00.000Z", tier: "standard", region: null, promptOver: null, promptUpTo: null, ...tokens }] };
};

/** An ended session that used `model` with split usage. */
export function openSplitSession(store: Store, model: string): void {
  store.openSession({ host: "claude-code", hostSessionId: `used-${model}`, role: "planner" });
  store.endSession("claude-code", `used-${model}`, [splitUsage(model)]);
}
