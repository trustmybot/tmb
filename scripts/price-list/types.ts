// The shapes shared by the price list's parsers, the merge and the file (trustmybot/tmb#840).
import type { Vendor } from "./vendors.ts";

export type { Vendor };
export const KINDS = ["input", "output", "cache_read", "cache_write"] as const;
export const TTLS = ["5m", "30m", "1h", "12h"] as const;
export const TIERS = ["standard", "fast", "ultrafast", "batch", "flex", "priority", "spot", "contributor", "off_peak", "peak"] as const;
export const BASES = ["published", "first_seen"] as const;

/** The conditions of a price: with the vendor and the currency, what makes two rows the same price. */
export type Key = {
  model: string;
  kind: (typeof KINDS)[number];
  cache_ttl: (typeof TTLS)[number] | null;
  tier: (typeof TIERS)[number];
  prompt_over: number | null;
  prompt_up_to: number | null;
  region: "us" | null;
};

/** One step of what a page lists for a key: from a UTC date ("YYYY-MM-DD", null = already in force). */
export type Step = { from: string | null; amount: number };
export type Listed = { key: Key; steps: Step[] };
export type Skipped = { model: string; reason: string };
/** `present`: the ids of every model that has a section on the page, read or not; a price of one of them that the read gives no amount for is not a price that ended. `isSilentOn`, for an archived copy: whether it says nothing of a price, so that not listing it is no evidence. `baseOf`, for one too: the price a price is worked out from, or null; a copy that shows another amount for that one ends both. */
export type ParsedVendor = { listed: Listed[]; skipped: Skipped[]; present?: string[]; isSilentOn?: (key: Key) => boolean; baseOf?: (key: Key) => Key | null };

export type Row = Key & {
  vendor: Vendor;
  amount: number | null;
  currency: string;
  valid_from: string;
  valid_from_basis: (typeof BASES)[number];
  fetched_at: string;
  source: string;
};

export type Day = { date: string; base: "EUR"; rates: Record<string, number>; fetched_at: string };
export type ExchangeRates = { source: string; checked_at: string | null; days: Day[] };
export type VendorStamp = { source: string; checked_at: string };
export type PriceFile = {
  schema_version: 1;
  vendors: Partial<Record<Vendor, VendorStamp>>;
  prices: Row[];
  exchange_rates: ExchangeRates;
};

export function keyId(key: Key): string {
  return JSON.stringify([key.model, key.kind, key.cache_ttl, key.tier, key.prompt_over, key.prompt_up_to, key.region]);
}

/** What a parser collects: one timeline per key; a key listed twice with different steps is a page we misread. */
export class Collector {
  private readonly listed = new Map<string, Listed>();
  readonly skipped: Skipped[] = [];

  add(key: Partial<Key> & Pick<Key, "model" | "kind" | "tier">, steps: Step[]): void {
    const full: Key = { cache_ttl: null, prompt_over: null, prompt_up_to: null, region: null, ...key };
    const id = keyId(full);
    const before = this.listed.get(id);
    if (before && JSON.stringify(before.steps) !== JSON.stringify(steps)) {
      throw new Error(`${full.model} ${full.kind} ${full.tier} is listed twice with different prices`);
    }
    this.listed.set(id, { key: full, steps });
  }

  skip(model: string, reason: string): void {
    this.skipped.push({ model, reason });
  }

  result(): ParsedVendor {
    return { listed: [...this.listed.values()], skipped: this.skipped };
  }
}
