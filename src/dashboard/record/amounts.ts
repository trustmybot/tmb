// What a stored amount shows on the pages: its total per currency, whether that leaves tokens out, and
// the prices and the gaps behind it, with days and reasons in words. It adds stored amounts of one
// currency, or divides one over the places of its tokens, and prices nothing itself; amounts in two
// currencies are never added. The engine names each
// amount's source, and a cost the vendor reported stands beside an amount and is in no total.
import { type Amount, type AmountLine, amountSourceOf, type Billing, type MissingAmount, type ModelUsage, type PriceRow, storedAmountOf, vendorReportedCostOf } from "../../engine/index.ts";
import type { AmountPrice, AmountTotal, ShownAmount, TaskAmountTotal } from "../answers/index.ts";
import { amountBillingOf } from "./ran-on.ts";

/** What a sum or a statistic takes of one run's or session's amount; `source` is null when nothing was priced. */
export type HeldAmount = Pick<ShownAmount, "totals" | "partial" | "source">;
/** An amount as the record stores it, with how its run or session was billed. */
export type BilledAmount = Amount & { billing: Billing | null };
/** The columns of a run or a session its amount is read from. */
export type AmountRow = { amount: string | null; billing: Billing | null };

/** Reads price rows, by id: those with the given ids, and those that may price a model as its provider served it. */
export type PriceReader = { withIds: (ids: readonly number[]) => readonly PriceRow[]; ofModel: (model: string, provider: string | null) => readonly PriceRow[] };

const USAGE_OF_KIND = { input: "inputTokens", output: "outputTokens", cache_read: "cacheReadTokens", cache_write: "cacheWriteTokens" } as const satisfies Record<PriceRow["kind"], keyof ModelUsage>;

/** What tokens weigh at these prices, to share an amount by and never to show: each kind's tokens times its price, the mean of a kind with several. */
function weightAt(usage: ModelUsage, prices: readonly PriceRow[]): number {
  return Object.entries(USAGE_OF_KIND).reduce((weight, [kind, tokens]) => {
    const amounts = prices.flatMap((row) => (row.kind === kind && row.amount !== null ? [row.amount] : []));
    return amounts.length === 0 ? weight : weight + (usage[tokens] * amounts.reduce((total, amount) => total + amount, 0)) / amounts.length;
  }, 0);
}

const roundedAsStored = (amount: number): number => Number(amount.toFixed(10));

/**
 * A line divided over the usage it is for, in that order, by what each weighs at the line's own prices, else by its
 * tokens when they give no weight. Each share is the step between two rounded running totals, so none is below zero
 * and they add up to the line.
 */
export function sharesOfLine({ low, high }: AmountLine, usages: readonly ModelUsage[], prices: readonly PriceRow[]): Array<Pick<AmountLine, "low" | "high">> {
  const priced = usages.map((usage) => weightAt(usage, prices));
  const weights = priced.some((weight) => weight > 0) ? priced : usages.map((usage) => Object.values(USAGE_OF_KIND).reduce((total, tokens) => total + usage[tokens], 0));
  const upTo = weights.reduce<number[]>((totals, weight) => [...totals, (totals.at(-1) ?? 0) + weight], []);
  const whole = upTo.at(-1)!;
  const shareOf = (amount: number, i: number) => roundedAsStored(roundedAsStored(amount * (upTo[i]! / whole)) - (i === 0 ? 0 : roundedAsStored(amount * (upTo[i - 1]! / whole))));
  return usages.map((_, i) => ({ low: shareOf(low, i), high: shareOf(high, i) }));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A time's UTC day in words: "22 Dec 2026". */
function dayWords(time: string): string {
  const at = new Date(time);
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

/** Smallest first and rounded as the engine's own totals are, so the order of the runs never changes a figure. */
const sum = (amounts: number[]): number => Number(amounts.sort((a, b) => a - b).reduce((total, amount) => total + amount, 0).toFixed(10));

/** The total of each currency, by its code. */
function totalsOf(amounts: readonly AmountTotal[]): AmountTotal[] {
  return [...new Set(amounts.map(({ currency }) => currency))].sort().map((currency) => {
    const same = amounts.filter((amount) => amount.currency === currency);
    return { currency, low: sum(same.map(({ low }) => low)), high: sum(same.map(({ high }) => high)) };
  });
}

/** What runs with these amounts add up to, null for a run with none. */
export function taskAmountOf(amounts: ReadonlyArray<HeldAmount | null>): TaskAmountTotal {
  const priced = amounts.filter((amount) => amount !== null && amount.totals.length > 0) as HeldAmount[];
  return {
    totals: totalsOf(priced.flatMap(({ totals }) => totals)),
    partial: priced.some(({ partial }) => partial),
    runs: amounts.length,
    priced: priced.length,
    estimates: priced.filter(isEstimate).length,
  };
}

export const isEstimate = ({ source }: HeldAmount): boolean => source === "estimate";

export function billedAmountOf({ amount, billing }: AmountRow): BilledAmount | null {
  const stored = storedAmountOf(amount);
  return stored && { ...stored, billing };
}

/** What the lines and gaps of an amount that `keeps` holds add up to, such as those of one model. */
export function heldAmountOf(amount: BilledAmount | null, keeps: (part: AmountLine | MissingAmount) => boolean = () => true): HeldAmount {
  if (amount === null) return { totals: [], partial: false, source: null };
  const kept = { lines: amount.lines.filter(keeps), missing: amount.missing.filter(keeps) };
  return { totals: totalsOf(kept.lines), partial: kept.lines.length > 0 && kept.missing.length > 0, source: amountSourceOf(kept, amount.billing) };
}

function conditionsOf({ cacheTtl, tier, promptOver, promptUpTo, region }: PriceRow): string {
  const conditions = [
    cacheTtl === null ? null : `kept ${cacheTtl}`,
    tier === "standard" ? null : `${tier} tier`,
    promptOver === null ? null : `prompts over ${promptOver.toLocaleString("en-US")} tokens`,
    promptUpTo === null ? null : `prompts up to ${promptUpTo.toLocaleString("en-US")} tokens`,
    region === null ? null : `region ${region}`,
  ];
  return conditions.filter((condition) => condition !== null).join(", ");
}

function pricesBehind(lines: readonly AmountLine[], prices: PriceReader): AmountPrice[] {
  return [...new Set(lines.map(({ model }) => model))].flatMap((model) => {
    const used = [...new Set(lines.filter((line) => line.model === model).flatMap((line) => line.prices))];
    return prices.withIds(used).flatMap((row) =>
      row.amount === null
        ? []
        : [{ model, kind: row.kind.replaceAll("_", " "), conditions: conditionsOf(row), amount: row.amount, currency: row.currency, validFrom: dayWords(row.validFrom) }],
    );
  });
}

function reasonOf({ model, why }: MissingAmount, provider: string | null, prices: PriceReader): string {
  switch (why) {
    case "not_split":
      return `the record does not say on which days ${model} used its tokens, so no day's price applies`;
    case "no_price":
      return `no published price fits the tokens ${model} used`;
    case "before_first_price": {
      const [first] = prices.ofModel(model, provider).map(({ validFrom }) => validFrom).sort((a, b) => Date.parse(a) - Date.parse(b));
      return first === undefined ? `no price published yet for ${model}` : `no price published before ${dayWords(first)} for ${model}`;
    }
  }
}

/** What the pages show of a run's amount; null when it has none and its vendor reported no cost. */
export function shownAmountOf(run: AmountRow & { host_report: string | null; provider: string | null }, prices: PriceReader): ShownAmount | null {
  const amount = billedAmountOf(run);
  const reported = vendorReportedCostOf(run.host_report);
  if (amount === null && reported === null) return null;
  const { lines, missing } = amount ?? { lines: [], missing: [] };
  return {
    ...heldAmountOf(amount),
    billing: amountBillingOf(run),
    vendorReported: reported && { amount: reported.amount, currency: reported.currency },
    prices: pricesBehind(lines, prices),
    gaps: missing.map((gap) => ({ day: gap.day === undefined ? null : dayWords(gap.day), reason: reasonOf(gap, run.provider, prices) })),
  };
}
