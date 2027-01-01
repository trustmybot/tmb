// The record's copy of the published price file (docs/contributing/PRICE_LIST.md): price rows and
// exchange days, only ever added. They copy a public file, so they are not events and a rebuild
// leaves them alone.
import { NO_VENDOR, type PriceRow, rowsServing, vendorOf } from "./amounts.ts";
import type { EventLog } from "./event-log.ts";

/** A row of the file; its place in the list is its place in the file. */
export type PublishedPrice = Omit<PriceRow, "id"> & { validFromBasis: string; fetchedAt: string; source: string };
/** One day's rates: units of each currency for one of `base`. */
export type ExchangeDay = { date: string; base: string; rates: Record<string, number>; fetchedAt: string };
export type PublishedPrices = { prices: PublishedPrice[]; days: ExchangeDay[] };

/** How many price rows and exchange days a copy added. */
export type PricesAdded = { rows: number; days: number };
/** When the price file was last read whole and last tried, and what failed in the last try, null when nothing did. With `readAt` equal to `triedAt` the prices were copied. `lookedFor` is every model whose prices a good copy looked for, and `dueFor` the used ones that made the copy last started due: a host's report may change a run's provider or rename its model before that copy ends. `wanted` is the models a start needs prices of though nothing used them yet; each stays until its prices are held. */
export type PriceCopyState = { readAt: string | null; triedAt: string | null; failure: string | null; lookedFor: LookedForModels[]; dueFor: UsedModels[]; wanted?: UsedModels[] };
/** The exact ids of the models one provider served, null for a provider not named: it decides whose rows price them. */
export type UsedModels = { provider: string | null; models: string[] };
/** The exact ids of the models a good copy looked for as one vendor served them, as `vendorOf` gives it: a host's word for a provider may change within one run, or be a new one at each. */
export type LookedForModels = { vendor: string | null; models: string[] };

/** The key under which `meta` keeps the PriceCopyState. */
const PRICE_COPY_KEY = "price_copy";

/** The published columns of `prices`, each with the field that fills it. */
const PRICE_COLUMNS: Record<string, keyof PublishedPrice> = {
  vendor: "vendor",
  model: "model",
  kind: "kind",
  cache_ttl: "cacheTtl",
  tier: "tier",
  prompt_over: "promptOver",
  prompt_up_to: "promptUpTo",
  region: "region",
  amount: "amount",
  currency: "currency",
  valid_from: "validFrom",
  valid_from_basis: "validFromBasis",
  fetched_at: "fetchedAt",
  source: "source",
};
const COLUMN_NAMES = Object.keys(PRICE_COLUMNS);
/** Adds a row unless one equal in every field is held; IS holds for two NULLs, where = does not. */
const ADD_PRICE_SQL = `INSERT INTO prices (${COLUMN_NAMES.join(", ")}) SELECT ${COLUMN_NAMES.map((_, i) => `?${i + 1}`).join(", ")}
  WHERE NOT EXISTS (SELECT 1 FROM prices WHERE ${COLUMN_NAMES.map((column, i) => `${column} IS ?${i + 1}`).join(" AND ")})`;

const PRICE_SQL = "SELECT id, vendor, model, kind, cache_ttl, tier, prompt_over, prompt_up_to, region, amount, currency, valid_from FROM prices";

type StoredPrice = {
  id: number;
  vendor: string;
  model: string;
  kind: PriceRow["kind"];
  cache_ttl: string | null;
  tier: string;
  prompt_over: number | null;
  prompt_up_to: number | null;
  region: string | null;
  amount: number | null;
  currency: string;
  valid_from: string;
};

function toPriceRow(row: StoredPrice): PriceRow {
  return {
    id: row.id,
    vendor: row.vendor,
    model: row.model,
    kind: row.kind,
    cacheTtl: row.cache_ttl,
    tier: row.tier,
    promptOver: row.prompt_over,
    promptUpTo: row.prompt_up_to,
    region: row.region,
    amount: row.amount,
    currency: row.currency,
    validFrom: row.valid_from,
  };
}

/**
 * What good copies looked for once one has looked for `read` too: a pair is never taken out, so one that leaves the
 * record and comes back is not new. A model of no vendor is left out, as it is never new.
 */
export function withLookedFor(held: readonly LookedForModels[], read: readonly UsedModels[]): LookedForModels[] {
  const byVendor = new Map<string | null, Set<string>>();
  for (const { vendor, models } of [...held, ...read.map(({ provider, models }) => ({ vendor: vendorOf(provider), models }))]) {
    if (vendor !== NO_VENDOR) byVendor.set(vendor, new Set([...(byVendor.get(vendor) ?? []), ...models]));
  }
  return [...byVendor].map(([vendor, models]) => ({ vendor, models: [...models].sort() }));
}

/**
 * The used models that no good copy looked for at their vendor. One looked for with no provider named is not new once
 * its vendor is named, since each copy brings the rows of its exact id at every vendor, but at OpenRouter, whose own
 * spelling of an id is looked for only there. A model of no vendor is never new.
 */
export function newModels(held: readonly LookedForModels[], used: readonly UsedModels[]): UsedModels[] {
  const lookedForAt = (vendor: string | null) => held.find((each) => each.vendor === vendor)?.models ?? [];
  return used.flatMap(({ provider, models }) => {
    const vendor = vendorOf(provider);
    if (vendor === NO_VENDOR) return [];
    const known = new Set([...lookedForAt(vendor), ...(vendor === "openrouter" ? [] : lookedForAt(null))]);
    const unknown = models.filter((model) => !known.has(model));
    return unknown.length === 0 ? [] : [{ provider, models: unknown }];
  });
}

export class PriceRepository {
  /** What pricesOf read while `last` was the newest row: rows are only ever added, so until one is they stay right. */
  private held: { last: number; read: Map<string, PriceRow[]> } = { last: 0, read: new Map() };

  constructor(private readonly log: EventLog) {}

  /** The price rows that may price these models as `provider` served them, by id: the published file's order for each model. */
  pricesOf(models: readonly string[], provider: string | null = null): readonly PriceRow[] {
    const { last } = this.log.db.query("SELECT coalesce(max(id), 0) AS last FROM prices").get() as { last: number };
    if (last !== this.held.last) this.held = { last, read: new Map() };
    const key = JSON.stringify([provider, models]);
    const rows = this.held.read.get(key) ?? this.readPricesOf(models, provider);
    this.held.read.set(key, rows);
    return rows;
  }

  private readPricesOf(models: readonly string[], provider: string | null): PriceRow[] {
    const listed = this.log.db.query("SELECT DISTINCT vendor, model FROM prices").all() as { vendor: string; model: string }[];
    const serving = models.flatMap((model) => rowsServing(listed, model, provider));
    const rows = this.log.db
      .query(`${PRICE_SQL} WHERE (vendor, model) IN (SELECT value ->> 'vendor', value ->> 'model' FROM json_each(?)) ORDER BY id`)
      .all(JSON.stringify(serving)) as StoredPrice[];
    return rows.map(toPriceRow);
  }

  /** The price rows with these ids, by id: those an amount's lines name. */
  pricesWithIds(ids: readonly number[]): PriceRow[] {
    return (this.log.db.query(`${PRICE_SQL} WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`).all(JSON.stringify(ids)) as StoredPrice[]).map(toPriceRow);
  }

  /**
   * Adds, in the file's order, each price of a used model, under its exact id at any vendor and under the
   * id rowsServing finds for it, and each exchange day the record does not hold. A model first used since the last copy gets its whole history.
   */
  addPrices(file: PublishedPrices, usedModels: readonly UsedModels[]): PricesAdded {
    return this.log.write(() => {
      const used = new Set(usedModels.flatMap(({ models }) => models));
      const serving = new Set(usedModels.flatMap(({ provider, models }) => models.flatMap((model) => rowsServing(file.prices, model, provider))));
      const addPrice = this.log.db.query(ADD_PRICE_SQL);
      const addDay = this.log.db.query("INSERT INTO exchange_rates (date, base, rates, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT (date) DO NOTHING");
      const added: PricesAdded = { rows: 0, days: 0 };
      for (const price of file.prices) {
        if ((!used.has(price.model) && !serving.has(price)) || addPrice.run(...COLUMN_NAMES.map((column) => price[PRICE_COLUMNS[column]!])).changes === 0) continue;
        added.rows += 1;
      }
      for (const day of file.days) added.days += addDay.run(day.date, day.base, JSON.stringify(day.rates), day.fetchedAt).changes;
      return added;
    });
  }

  /** Has each copy look for the prices of `model` as `provider` serves it until the record holds them, though nothing used it yet. */
  want(provider: string, model: string): void {
    this.log.write(() => {
      const state = this.copyState();
      const wanted = state.wanted ?? [];
      if (wanted.some((each) => each.provider === provider && each.models.includes(model))) return;
      this.setCopyState({ ...state, wanted: [...wanted, { provider, models: [model] }] });
    });
  }

  /** The `wanted` models whose prices are still not held. */
  stillWanted(wanted: readonly UsedModels[] = []): UsedModels[] {
    return wanted.flatMap(({ provider, models }) => {
      const missing = models.filter((model) => this.pricesOf([model], provider).length === 0);
      return missing.length === 0 ? [] : [{ provider, models: missing }];
    });
  }

  /** How the last copy went; before the first try every time is null and nothing was looked for. A state an earlier tmb wrote names no models, so it too looked for none. */
  copyState(): PriceCopyState {
    const row = this.log.db.query("SELECT value FROM meta WHERE key = ?").get(PRICE_COPY_KEY) as { value: string } | null;
    return { readAt: null, triedAt: null, failure: null, lookedFor: [], dueFor: [], ...(row === null ? {} : (JSON.parse(row.value) as Partial<PriceCopyState>)) };
  }

  /** Notes how a copy goes. Not an event: a meta row. */
  setCopyState(state: PriceCopyState): void {
    this.log.write(() => this.log.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(PRICE_COPY_KEY, JSON.stringify(state)));
  }
}
