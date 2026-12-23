// What a stored amount shows on the pages: its total per currency, whether that leaves tokens out, and
// the prices and the gaps behind it, with days and reasons in words. It adds stored amounts of one
// currency and computes no price; amounts in two currencies are never added.
import { type Amount, type AmountLine, type MissingAmount, type PriceRow, storedAmountOf } from "../../engine/index.ts";

/** What one currency's lines add up to; `low` and `high` differ when more than one price may apply. */
export type AmountTotal = { currency: string; low: number; high: number };
/** One price behind an amount, per million tokens; `conditions` says what it holds for, empty for none, and `validFrom` is a day in words. */
export type AmountPrice = { model: string; kind: string; conditions: string; amount: number; currency: string; validFrom: string };
/** Tokens with no amount: the UTC day in words, null when the usage does not say it, and why in words. */
export type AmountGap = { day: string | null; reason: string };
/** An amount as the pages show it. No `totals` means nothing was priced; `partial` means some tokens were priced and some were not. */
export type ShownAmount = { totals: AmountTotal[]; partial: boolean; prices: AmountPrice[]; gaps: AmountGap[] };
/** What a sum or a statistic takes of an amount: its totals, none when nothing was priced, and whether it leaves tokens out. */
export type HeldAmount = Pick<ShownAmount, "totals" | "partial">;
/** The amount of a task's own runs, or of the branch reviews that covered it, `priced` of the `runs` with one; `partial` when a priced run leaves tokens out. */
export type TaskAmountTotal = { totals: AmountTotal[]; partial: boolean; runs: number; priced: number };

/** The price rows of one model, by id. */
export type PricesOfModel = (model: string) => readonly PriceRow[];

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
  return { totals: totalsOf(priced.flatMap(({ totals }) => totals)), partial: priced.some(({ partial }) => partial), runs: amounts.length, priced: priced.length };
}

/** What the lines and gaps of an amount that `keeps` holds add up to, such as those of one model. */
export function heldAmountOf(amount: Amount | null, keeps: (part: AmountLine | MissingAmount) => boolean = () => true): HeldAmount {
  const lines = amount?.lines.filter(keeps) ?? [];
  return { totals: totalsOf(lines), partial: lines.length > 0 && amount!.missing.some(keeps) };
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

function pricesBehind(lines: readonly AmountLine[], pricesOfModel: PricesOfModel): AmountPrice[] {
  return [...new Set(lines.map(({ model }) => model))].flatMap((model) => {
    const used = new Set(lines.filter((line) => line.model === model).flatMap(({ prices }) => prices));
    return pricesOfModel(model).flatMap((row) =>
      row.amount === null || !used.has(row.id)
        ? []
        : [{ model, kind: row.kind.replaceAll("_", " "), conditions: conditionsOf(row), amount: row.amount, currency: row.currency, validFrom: dayWords(row.validFrom) }],
    );
  });
}

function reasonOf({ model, why }: MissingAmount, pricesOfModel: PricesOfModel): string {
  switch (why) {
    case "not_split":
      return `the record does not say on which days ${model} used its tokens, so no day's price applies`;
    case "no_price":
      return `no published price fits the tokens ${model} used`;
    case "before_first_price": {
      const [first] = pricesOfModel(model).map(({ validFrom }) => validFrom).sort((a, b) => Date.parse(a) - Date.parse(b));
      return first === undefined ? `no price published yet for ${model}` : `no price published before ${dayWords(first)} for ${model}`;
    }
  }
}

/** What the pages show of an `amount` column's text; null when it holds no amount. */
export function shownAmountOf(stored: string | null, pricesOfModel: PricesOfModel): ShownAmount | null {
  const amount = storedAmountOf(stored);
  if (amount === null) return null;
  const { lines, missing } = amount;
  return {
    ...heldAmountOf(amount),
    prices: pricesBehind(lines, pricesOfModel),
    gaps: missing.map((gap) => ({ day: gap.day === undefined ? null : dayWords(gap.day), reason: reasonOf(gap, pricesOfModel) })),
  };
}
