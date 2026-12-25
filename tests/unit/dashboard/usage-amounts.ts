// The amounts beside token figures in the page's fixtures: none priced, or some of the runs in one currency, computed unless `of` counts estimates.
import type { UsageAmount } from "../../../src/dashboard/record/insights.ts";

export const unpriced = (runs = 0, sessions = 0): UsageAmount => ({ totals: [], partial: false, runs, priced: 0, estimates: 0, sessions, pricedSessions: 0, estimatedSessions: 0 });
export const pricedAt = (low: number, priced: number, runs = priced, of: Partial<UsageAmount> = {}): UsageAmount => ({ ...unpriced(runs), totals: [{ currency: "USD", low, high: low }], priced, ...of });
