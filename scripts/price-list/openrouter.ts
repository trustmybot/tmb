// OpenRouter's model list (JSON): USD per token as decimal strings, with price overrides by prompt size.
import { perMillion } from "./amounts.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const MODELS_URL = "https://openrouter.ai/api/v1/models";
export const MIN_MODELS = 100;

const PRICE_FIELDS: Record<string, Pick<Key, "kind" | "cache_ttl">> = {
  prompt: { kind: "input", cache_ttl: null },
  completion: { kind: "output", cache_ttl: null },
  input_cache_read: { kind: "cache_read", cache_ttl: null },
  input_cache_write: { kind: "cache_write", cache_ttl: null },
  input_cache_write_1h: { kind: "cache_write", cache_ttl: "1h" },
};
// Prices of things this list does not carry; an override may set them.
const IGNORED_FIELDS = ["audio", "input_audio_cache", "image", "image_token", "image_output", "audio_output", "internal_reasoning", "request", "web_search"];

type Tier = { over: number | null; upTo: number | null; fields: Record<string, unknown> };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The prompt-size tiers of a model: its base prices, then each override from its min_prompt_tokens up. */
function tiersOf(id: string, pricing: Record<string, unknown>): Tier[] | string {
  const overrides = pricing.overrides ?? [];
  if (!Array.isArray(overrides)) throw new Error(`${id}: overrides is not a list`);
  const tiers: Tier[] = [];
  for (const o of overrides) {
    if (!isRecord(o)) throw new Error(`${id}: an override is not an object`);
    const { min_prompt_tokens: min, ...fields } = o;
    const unknown = Object.keys(fields).find((k) => !(k in PRICE_FIELDS) && !IGNORED_FIELDS.includes(k));
    if (unknown) return `an override sets ${unknown}`;
    if (typeof min !== "number" || !Number.isInteger(min) || min <= 0) return "an override has no min_prompt_tokens";
    tiers.push({ over: min, upTo: null, fields });
  }
  tiers.sort((a, b) => a.over! - b.over!);
  const { overrides: _overrides, ...base } = pricing;
  const all: Tier[] = [{ over: null, upTo: null, fields: base }, ...tiers];
  for (let i = 0; i < all.length - 1; i++) all[i]!.upTo = all[i + 1]!.over;
  return all;
}

export function parseOpenRouter(text: string): ParsedVendor {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("the model list is not JSON");
  }
  const data = isRecord(json) ? json.data : null;
  if (!Array.isArray(data)) throw new Error('the model list has no "data" list');
  if (data.length < MIN_MODELS) throw new Error(`the model list has ${data.length} models, fewer than the ${MIN_MODELS} it should have`);
  const out = new Collector();
  for (const model of data) {
    const id = isRecord(model) ? model.id : null;
    const pricing = isRecord(model) ? model.pricing : null;
    if (typeof id !== "string" || !isRecord(pricing)) throw new Error("a model has no id or no pricing");
    const tiers = tiersOf(id, pricing);
    if (typeof tiers === "string") {
      out.skip(id, tiers);
      continue;
    }
    const entries: { key: Pick<Key, "kind" | "cache_ttl" | "prompt_over" | "prompt_up_to">; amount: number }[] = [];
    let negative = false;
    for (const tier of tiers) {
      for (const [field, kind] of Object.entries(PRICE_FIELDS)) {
        const value = tier.fields[field];
        if (value === undefined) continue;
        if (typeof value !== "string") throw new Error(`${id}: ${field} is not a decimal string`);
        const amount = perMillion(value, `${id} ${field}`);
        if (amount < 0) negative = true;
        entries.push({ key: { ...kind, prompt_over: tier.over, prompt_up_to: tier.upTo }, amount });
      }
    }
    if (negative) {
      out.skip(id, "a negative price");
      continue;
    }
    for (const e of entries) out.add({ ...e.key, model: id, tier: id.endsWith(":batch") ? "batch" : "standard" }, [{ from: null, amount: e.amount }]);
  }
  return out.result();
}
