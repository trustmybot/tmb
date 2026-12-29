// What amounts of money add up to and cover.

/** What one currency's lines add up to; `low` and `high` differ when more than one price may apply. */
export type AmountTotal = { currency: string; low: number; high: number };

/** What amounts add up to: a total per currency, none when nothing was priced, and whether that leaves tokens out. */
export type AmountSum = { totals: AmountTotal[]; partial: boolean };

/** The amount of a task's runs, `priced` of the `runs` with one, `estimates` of those an estimate; `partial` when a priced run leaves tokens out. */
export type TaskAmountTotal = AmountSum & { runs: number; priced: number; estimates: number };

/**
 * What a usage figure's amount adds up to and covers: a total per currency, never added together,
 * over the `priced` of its `runs` and the `pricedSessions` of its main `sessions`. What has no price
 * is in no total and never estimated; `partial` when something priced leaves tokens out. `estimates`
 * of the priced runs and `estimatedSessions` of the priced sessions have an amount that is an estimate.
 */
export type UsageAmount = TaskAmountTotal & { sessions: number; pricedSessions: number; estimatedSessions: number };

/** A statistic of an amount, over the priced rows in one currency, and what it covers. */
export type WithTally<S> = S & { tally: UsageAmount };
