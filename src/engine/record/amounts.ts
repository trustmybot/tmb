// What a run's or session's tokens cost: its usage priced by the vendors' rows, per model and UTC day.
import { hasTokens, type ModelUsage, type UsagePart } from "./usage.ts";
import type { AmountSource, Billing } from "./values.ts";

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

/**
 * One model's tokens on one UTC day that have no price, and why. `day` is left out only for
 * `not_split`: that usage does not say its days.
 */
export type MissingAmount = { model: string; day?: string; why: "not_split" | "before_first_price" | "no_price" };

/** What a cost's tokens cost, by day then model. A total of `lines` is complete only when `missing` is empty; otherwise it leaves out the tokens `missing` names. */
export type Amount = { lines: AmountLine[]; missing: MissingAmount[] };

/** The source of a figure tmb works out itself, from tokens at list prices. */
export type ListPriceSource = Exclude<AmountSource, "vendor_reported">;

/** The source of a figure at list prices for use billed this way: only use billed by the token is computed; not known is an estimate. */
const listPriceSourceOf = (billing: Billing | null): ListPriceSource => (billing === "api" ? "computed" : "estimate");

/** The source of a run's or session's amount; null when it has none, or one with nothing priced, so no figure to name a source of. */
export const amountSourceOf = (amount: Amount | null, billing: Billing | null): ListPriceSource | null =>
  amount === null || amount.lines.length === 0 ? null : listPriceSourceOf(billing);

type ListedRow = PriceRow & { amount: number };
/** Tokens of one kind; `cacheTtls` holds the lifetimes whose rows may price them, and undefined is any. */
type Count = { kind: PriceRow["kind"]; tokens: number; cacheTtls?: readonly (string | null)[] };
type PricedCount = { currency: string; low: number; high: number; prices: number[] };

const TOKENS_PER_PRICE = 1_000_000;
const DEFAULT_TIER = "standard";
/**
 * The tiers of a vendor whose default price depends on the time of day. Which hour is which is not worked out:
 * DeepSeek's peak hours leave out Chinese public holidays, which tmb does not know.
 */
const TIME_OF_DAY_TIERS: readonly string[] = ["off_peak", "peak"];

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

/** Whether a row's tier may price usage of a tier; a tier the host did not say is the default one. */
function fitsTier(rowTier: string, usedTier: string | null): boolean {
  const tier = usedTier ?? DEFAULT_TIER;
  return rowTier === tier || (tier === DEFAULT_TIER && TIME_OF_DAY_TIERS.includes(rowTier));
}

/** Whether a row's conditions may hold for a part. Both prompt ranges leave out their lower bound and hold their upper one. */
function fits(row: PriceRow, part: UsagePart): boolean {
  const over = Math.max(row.promptOver ?? -Infinity, part.promptOver ?? -Infinity);
  const upTo = Math.min(row.promptUpTo ?? Infinity, part.promptUpTo ?? Infinity);
  return fitsTier(row.tier, part.tier) && row.region === part.region && over < upTo;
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

/**
 * The vendor of the price list each provider is, by the host's word for it in lower case. A host names a
 * provider in its own words, one of them in two, so they are matched here and stored as given.
 */
const VENDOR_OF_PROVIDER: ReadonlyMap<string, string> = new Map([
  ["alibaba", "alibaba"],
  ["anthropic", "anthropic"],
  ["firstparty", "anthropic"],
  ["cerebras", "cerebras"],
  ["deepinfra", "deepinfra"],
  ["deepseek", "deepseek"],
  ["fireworks", "fireworks"],
  ["fireworks-ai", "fireworks"],
  ["google", "google"],
  ["gemini", "google"],
  ["groq", "groq"],
  ["minimax", "minimax"],
  ["mistral", "mistral"],
  ["moonshot", "moonshot"],
  ["openai", "openai"],
  ["openrouter", "openrouter"],
  ["together", "together"],
  ["togetherai", "together"],
  ["xai", "xai"],
  ["zai", "zai"],
]);

/** What stands for the vendor of a provider that is none of the price list's, such as a cloud or a local server: no row ever prices its models. */
export const NO_VENDOR = "none";

/** The vendor of the price list a provider stands for, `NO_VENDOR` when it is none of them, and null when the host named no provider. */
export const vendorOf = (provider: string | null): string | null => (provider === null ? null : (VENDOR_OF_PROVIDER.get(provider.toLowerCase()) ?? NO_VENDOR));

/** A model's id as OpenRouter's and a host's spelling of it share it: each `.` as `-`. */
const dashed = (id: string): string => id.replaceAll(".", "-");
/** An OpenRouter id without its maker's prefix. */
const withoutMaker = (id: string): string => id.slice(id.indexOf("/") + 1);

/** The effort Antigravity writes at the end of a model's name; Google's price list names the model without it. */
const EFFORT_ENDING = /-(?:low|medium|high|xhigh)$/;

/**
 * The rows that may price a model its provider served (docs/architecture/TRAJECTORY.md, "Whose prices make
 * an amount"). Rows of more than one vendor or model id are a match nothing decides, so they price nothing.
 */
export function rowsServing<Row extends Pick<PriceRow, "vendor" | "model">>(rows: readonly Row[], model: string, provider: string | null): Row[] {
  const exact = rows.filter((row) => row.model === model);
  const vendor = vendorOf(provider);
  if (exact.length === 0 && (vendor === null || vendor === "google")) {
    const withoutEffort = model.replace(EFFORT_ENDING, "");
    return rows.filter((row) => row.vendor === "google" && row.model === withoutEffort);
  }
  if (vendor === null) return exact;
  const own = exact.filter((row) => row.vendor === vendor);
  if (own.length > 0 || vendor !== "openrouter") return own;
  return rows.filter((row) => row.vendor === vendor && dashed(withoutMaker(row.model)) === dashed(model));
}

/** The rows that may price one model of a provider, with those in force from each time on that a price of them starts. */
class ModelPrices {
  private readonly starts: number[];
  private readonly inForce = new Map<number, InForce>();
  /** Whether they are of one vendor's one model: any other match is one nothing decides. */
  readonly isOneModel: boolean;

  constructor(private readonly rows: readonly PriceRow[]) {
    this.starts = [...new Set(rows.map((row) => Date.parse(row.validFrom)))].sort((a, b) => b - a);
    this.isOneModel = new Set(rows.map((row) => JSON.stringify([row.vendor, row.model]))).size === 1;
  }

  /** The rows in force at `at`; null before the first price. */
  at(at: number): InForce | null {
    const start = this.starts.find((from) => from <= at);
    if (start === undefined) return null;
    const held = this.inForce.get(start) ?? new InForce(rowsInForce(this.rows, start));
    this.inForce.set(start, held);
    return held;
  }
}

/** The rows in force at one time, with those that fit each condition a part was used under. */
class InForce {
  private readonly fitting = new Map<string, PriceRow[]>();

  constructor(readonly rows: readonly PriceRow[]) {}

  fittingTo(part: UsagePart): readonly PriceRow[] {
    const key = `${part.tier}\n${part.region}\n${part.promptOver}\n${part.promptUpTo}`;
    const held = this.fitting.get(key) ?? this.rows.filter((row) => fits(row, part));
    this.fitting.set(key, held);
    return held;
  }
}

/** The ModelPrices of each list of rows given, by provider and model: a page prices thousands of runs with the same few lists. */
const modelPrices = new WeakMap<readonly PriceRow[], Map<string, ModelPrices>>();

function pricesServing(rows: readonly PriceRow[], model: string, provider: string | null): ModelPrices {
  const held = modelPrices.get(rows) ?? new Map<string, ModelPrices>();
  modelPrices.set(rows, held);
  const key = JSON.stringify([model, provider]);
  const prices = held.get(key) ?? new ModelPrices(rowsServing(rows, model, provider));
  held.set(key, prices);
  return prices;
}

/** Prices every token one model used on one day, or says why the earliest part without a price has none. */
function priceDay(parts: readonly UsagePart[], prices: ModelPrices): PricedCount[] | "before_first_price" | "no_price" {
  if (!prices.isOneModel) return "no_price";
  const counts: PricedCount[] = [];
  const byTime = parts.length === 1 ? parts : [...parts].sort((a, b) => Date.parse(a.firstUsedAt) - Date.parse(b.firstUsedAt));
  for (const part of byTime) {
    const inForce = prices.at(Date.parse(part.firstUsedAt));
    if (inForce === null) return "before_first_price";
    const fitting = inForce.fittingTo(part);
    for (const count of countsOf(part, inForce.rows)) {
      const priced = priceCount(count, fitting);
      if (priced === null) return "no_price";
      counts.push(priced);
    }
  }
  return counts;
}

function lineOf(model: string, day: string, currency: string, counts: readonly PricedCount[]): AmountLine {
  return {
    model,
    day,
    currency,
    low: total(counts.map((count) => count.low)),
    high: total(counts.map((count) => count.high)),
    prices: [...new Set(counts.flatMap((count) => count.prices))].sort((a, b) => a - b),
  };
}

const utcDayOf = (at: string): string => (at.endsWith("Z") ? at : new Date(at).toISOString()).slice(0, 10);

/** A cost that one provider served, with the rows that may price it. */
export type ProvidedCost = { cost: ModelUsage[] | null; rows: readonly PriceRow[]; provider: string | null };

/**
 * Prices a cost at its provider's rows in force when each part was first used; null when it is null or empty, so
 * not measured. A model's day is priced whole or is in `missing`: a line without some of its tokens
 * would read as a smaller cost.
 */
export function amountOf(cost: ModelUsage[] | null, rows: readonly PriceRow[], provider: string | null = null): Amount | null {
  return amountOfAll([{ cost, rows, provider }]);
}

/** One amount of what several providers served, as amountOf gives it for one: a model's day is one line per currency, whoever served it. */
export function amountOfAll(costs: readonly ProvidedCost[]): Amount | null {
  if (costs.every(({ cost }) => cost === null || cost.length === 0)) return null;
  const notSplit = new Set<string>();
  const days = new Map<string, { model: string; day: string; served: Map<ProvidedCost, UsagePart[]> }>();
  for (const provided of costs) {
    for (const { model, parts } of (provided.cost ?? []).filter(hasTokens)) {
      if (parts === undefined || parts.length === 0) notSplit.add(model);
      for (const part of parts ?? []) {
        const day = utcDayOf(part.firstUsedAt);
        const key = JSON.stringify([day, model]);
        const held = days.get(key) ?? { model, day, served: new Map() };
        held.served.set(provided, [...(held.served.get(provided) ?? []), part]);
        days.set(key, held);
      }
    }
  }
  const lines: AmountLine[] = [];
  const missing: MissingAmount[] = [...notSplit].sort(compare).map((model) => ({ model, why: "not_split" }));
  for (const { model, day, served } of [...days.values()].sort((a, b) => compare(a.day, b.day) || compare(a.model, b.model))) {
    const priced = [...served].map(([{ rows, provider }, parts]) => priceDay(parts, pricesServing(rows, model, provider)));
    const why = priced.find((each) => typeof each === "string");
    if (why !== undefined) {
      missing.push({ model, day, why });
      continue;
    }
    const counts = priced.flatMap((each) => (typeof each === "string" ? [] : each));
    const currencies = [...new Set(counts.map((count) => count.currency))].sort(compare);
    lines.push(...currencies.map((currency) => lineOf(model, day, currency, counts.filter((count) => count.currency === currency))));
  }
  return { lines, missing };
}
