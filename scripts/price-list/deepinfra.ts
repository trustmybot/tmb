// DeepInfra's model list (JSON): prices in US cents per token. What its fields mean was settled against the prices
// its model pages show: `discount` is a fraction still to be taken off, cached input and cache writes are rates of
// the input price, and a service tier multiplies all of them.
import { perMillion, round } from "./amounts.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const MODELS_URL = "https://api.deepinfra.com/models/list";

const CENTS_PER_DOLLAR = 100;
const CACHED_RATE_DECIMALS = 8;
const TIER_RATES: Record<string, Key["tier"]> = { rate_per_service_tier_priority: "priority", rate_per_service_tier_flex: "flex" };
const WRITE_RATES = "rate_per_explicit_cache_write_token";
/** The fields the prices are read from, and those that hold none. Any other one that is set may change a price. */
const KNOWN_FIELDS = ["type", "discount", "cents_per_input_token", "cents_per_output_token", "rate_per_input_token_cached", "explicit_cache_granularity_tokens", WRITE_RATES, ...Object.keys(TIER_RATES)];
/** Prices per prompt size, which the list gives as a sentence only. */
const PROSE_FIELDS = ["short", "full", "table"];

type Fields = Record<string, unknown>;
const isRecord = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

/** A number of at least 0, or null when the field is null; anything else throws. */
function numberOrNull(value: unknown, what: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`${what} is not a price: ${JSON.stringify(value)}`);
  return value;
}

function required(value: unknown, what: string): number {
  const number = numberOrNull(value, what);
  if (number === null) throw new Error(`${what} is missing`);
  return number;
}

/** The price a rounded rate was made from: the shortest amount that gives this rate of the input price. */
function amountOfRate(input: number, rate: number): number {
  const product = input * rate;
  if (product === 0) return 0;
  for (let digits = 1; digits <= 12; digits++) {
    const amount = Number(product.toPrecision(digits));
    if ((amount / input).toFixed(CACHED_RATE_DECIMALS) === rate.toFixed(CACHED_RATE_DECIMALS)) return amount;
  }
  return round(product);
}

function writeRates(value: unknown, id: string): [Key["cache_ttl"], number][] {
  if (value === null) return [];
  if (!isRecord(value)) throw new Error(`${id}: ${WRITE_RATES} is not an object`);
  return Object.entries(value).map(([ttl, rate]) => {
    if (ttl !== "5m" && ttl !== "1h") throw new Error(`${id}: unknown cache lifetime "${ttl}"`);
    return [ttl, required(rate, `${id} ${WRITE_RATES} ${ttl}`)];
  });
}

/** Why a model's prices cannot be read exactly, or null when they can. */
function unreadable(pricing: Fields): string | null {
  const set = Object.keys(pricing).filter((field) => pricing[field] !== null);
  if (set.some((field) => PROSE_FIELDS.includes(field))) return "its prices by prompt size are given in prose only";
  const unknown = set.find((field) => !KNOWN_FIELDS.includes(field));
  return unknown === undefined ? null : `its pricing sets ${unknown}, which this reader does not know`;
}

export function parseDeepInfra(text: string, now: Date = new Date()): ParsedVendor {
  let models: unknown;
  try {
    models = JSON.parse(text);
  } catch {
    throw new Error("the model list is not JSON");
  }
  if (!Array.isArray(models)) throw new Error("the model list is not a list");
  const out = new Collector();
  for (const model of models) {
    if (!isRecord(model) || typeof model.model_name !== "string" || typeof model.type !== "string") throw new Error("a model has no name or no type");
    if (model.type !== "text-generation") continue;
    const { model_name: id, deprecated, pricing } = model;
    if (!isRecord(pricing) || typeof pricing.type !== "string") throw new Error(`${id} has no pricing`);
    const endsAt = numberOrNull(deprecated, `${id} deprecated`);
    if (endsAt !== null && endsAt * 1000 <= now.getTime()) {
      out.skip(id, "deprecated");
      continue;
    }
    const reason = pricing.type === "tokens" ? unreadable(pricing) : `priced by ${pricing.type}`;
    if (reason !== null) {
      out.skip(id, reason);
      continue;
    }
    const discount = numberOrNull(pricing.discount, `${id} discount`) ?? 0;
    if (discount >= 1) throw new Error(`${id}: a discount of ${discount} is not a fraction`);
    const dollars = (field: string): number => round(perMillion(String(required(pricing[field], `${id} ${field}`)), `${id} ${field}`) / CENTS_PER_DOLLAR);
    const input = dollars("cents_per_input_token");
    const cachedRate = numberOrNull(pricing.rate_per_input_token_cached, `${id} rate_per_input_token_cached`);
    const prices: [Pick<Key, "kind" | "cache_ttl">, number][] = [
      [{ kind: "input", cache_ttl: null }, input],
      [{ kind: "output", cache_ttl: null }, dollars("cents_per_output_token")],
      ...writeRates(pricing[WRITE_RATES], id).map(([ttl, rate]): [Pick<Key, "kind" | "cache_ttl">, number] => [{ kind: "cache_write", cache_ttl: ttl }, input * rate]),
    ];
    if (cachedRate !== null) prices.push([{ kind: "cache_read", cache_ttl: null }, amountOfRate(input, cachedRate)]);
    const tiers: [Key["tier"], number][] = [["standard", 1]];
    for (const [field, tier] of Object.entries(TIER_RATES)) {
      const rate = numberOrNull(pricing[field], `${id} ${field}`);
      if (rate !== null) tiers.push([tier, rate]);
    }
    for (const [tier, multiplier] of tiers) {
      for (const [kind, price] of prices) out.add({ ...kind, model: id, tier }, [{ from: null, amount: round(price * (1 - discount) * multiplier) }]);
    }
  }
  const parsed = out.result();
  if (parsed.listed.length === 0) throw new Error("the model list has no price per text token");
  return parsed;
}
