// What amounts of money add up to and cover.

/** What one currency's lines add up to; `low` and `high` differ when more than one price may apply. */
export type AmountTotal = { currency: string; low: number; high: number };

/** What amounts add up to: a total per currency, none when nothing was priced, and whether that leaves tokens out. */
export type AmountSum = { totals: AmountTotal[]; partial: boolean };

/** The amount of a task's runs, `priced` of the `runs` with one, `estimates` of those an estimate; `partial` when a priced run leaves tokens out. */
export type TaskAmountTotal = AmountSum & { runs: number; priced: number; estimates: number };

/**
 * What a usage figure's amount adds up to and covers: a total per currency, never added together,
 * over the `priced` of its `runs` and the `pricedConversations` of its `conversations`. What has no price
 * is in no total and never estimated; `partial` when something priced leaves tokens out. `estimates`
 * of the priced runs and `estimatedConversations` of the priced conversations have an amount that is an estimate.
 */
export type UsageAmount = TaskAmountTotal & { conversations: number; pricedConversations: number; estimatedConversations: number };

/** A statistic of an amount, over the priced rows in one currency, and what it covers. */
export type WithTally<S> = S & { tally: UsageAmount };

/** Where a figure of tmb's own comes from, as the engine names it. */
export type AmountSource = "computed" | "estimate";

/** How a run's amount says it was billed; null when not known. */
export type AmountBilling = "subscription" | "api" | "local" | "custom_endpoint" | null;

/** One price behind an amount, per million tokens; `conditions` says what it holds for, empty for none, and `validFrom` is a day in words. */
export type AmountPrice = { model: string; kind: string; conditions: string; amount: number; currency: string; validFrom: string };

/** Tokens with no amount: the UTC day in words, null when the usage does not say it, and why in words. */
export type AmountGap = { day: string | null; reason: string };

/**
 * A run's amount as the pages show it, with a cost its vendor reported, which is in no total. No `totals` and no `source` means nothing was
 * priced; `partial` means some tokens were priced and some were not.
 */
export type ShownAmount = AmountSum & {
  source: AmountSource | null;
  billing: AmountBilling;
  vendorReported: { amount: number; currency: string } | null;
  prices: AmountPrice[];
  gaps: AmountGap[];
};
