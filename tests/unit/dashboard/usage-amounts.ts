// The amounts beside token figures in the page's fixtures: none priced, or some of the runs in one currency, computed unless `of` counts estimates.
import type { UsageAmount } from "../../../src/dashboard/answers/index.ts";

export const unpriced = (runs = 0, conversations = 0): UsageAmount => ({ totals: [], partial: false, runs, priced: 0, estimates: 0, conversations, pricedConversations: 0, estimatedConversations: 0 });
export const pricedAt = (low: number, priced: number, runs = priced, of: Partial<UsageAmount> = {}): UsageAmount => ({ ...unpriced(runs), totals: [{ currency: "USD", low, high: low }], priced, ...of });
