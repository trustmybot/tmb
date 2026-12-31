// The record's copy of the published price file (docs/contributing/PRICE_LIST.md): price rows and
// exchange days, only ever added. They copy a public file, so they are not events and a rebuild
// leaves them alone.
import type { Actor } from "./actor.ts";
import { type Amount, amountOf, NO_VENDOR, type PriceRow, rowsServing, vendorOf } from "./amounts.ts";
import type { EventLog } from "./event-log.ts";
import { lacksSplit, type ModelUsage, runCostOf, withParts } from "./usage.ts";

/** A row of the file; its place in the list is its place in the file. */
export type PublishedPrice = Omit<PriceRow, "id"> & { validFromBasis: string; fetchedAt: string; source: string };
/** One day's rates: units of each currency for one of `base`. */
export type ExchangeDay = { date: string; base: string; rates: Record<string, number>; fetchedAt: string };
export type PublishedPrices = { prices: PublishedPrice[]; days: ExchangeDay[] };

/** How many price rows and exchange days a copy added. */
export type PricesAdded = { rows: number; days: number };
/** When the price file was last read whole and last tried, and what failed in the last try, null when nothing did. With `readAt` equal to `triedAt` the prices were copied, and only the search for older usage's split failed. `lookedFor` is every model whose prices a good copy looked for, and `dueFor` the used ones that made the copy last started due: a host's report may change a run's provider or rename its model before that copy ends. `wanted` is the models a start needs prices of though nothing used them yet; each stays until its prices are held. */
export type PriceCopyState = { readAt: string | null; triedAt: string | null; failure: string | null; lookedFor: LookedForModels[]; dueFor: UsedModels[]; wanted?: UsedModels[] };
/** The exact ids of the models one provider served, null for a provider not named: it decides whose rows price them. */
export type UsedModels = { provider: string | null; models: string[] };
/** The exact ids of the models a good copy looked for as one vendor served them, as `vendorOf` gives it: a host's word for a provider may change within one run, or be a new one at each. */
export type LookedForModels = { vendor: string | null; models: string[] };

/** An ended run or session and its cost. `host` and `hostSessionId` are null on a run that names none. */
export type EndedUsage = { of: "run" | "session"; id: string; host: string | null; hostSessionId: string | null; startedAt: string; endedAt: string; cost: ModelUsage[] };
/**
 * Finds the split usage of the runs and sessions in `waiting` in what their hosts keep, by id; one it
 * finds none for is left out. `split` holds those split already, whose usage no other may take.
 */
export type SplitReader = (waiting: readonly EndedUsage[], split: readonly EndedUsage[]) => ReadonlyMap<string, ModelUsage[]>;

/** The number of the search for splits. Raise it when a host's reader can find more: each record then searches once more for what is still not split. */
const SPLIT_SEARCH = 2;
/** The key under which `meta` keeps the number of the last search made. */
const SPLIT_SEARCH_KEY = "split_search";

const ENDED_SQL = {
  run: `SELECT runs.id, coalesce(runs.host, sessions.host) AS host, sessions.host_session_id, runs.started_at, runs.ended_at, runs.cost, runs.amount
    FROM runs LEFT JOIN sessions ON sessions.id = runs.session_id WHERE runs.ended_at IS NOT NULL AND runs.cost IS NOT NULL`,
  session: "SELECT id, host, host_session_id, started_at, ended_at, cost, amount FROM sessions WHERE ended_at IS NOT NULL AND cost IS NOT NULL",
} as const;

/** An amount computed again, or a split found later, is written by tmb on its own, after the copy that added the price. */
const REPRICER: Actor = { kind: "tmb", source: "lifecycle" };
/** The record kinds that hold a cost and its amount, with their tables. */
const COSTED = { run: "runs", session: "sessions" } as const;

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
  /** `afterSplit` runs in the transaction that writes a split found later, with the cost as it is then. */
  constructor(
    private readonly log: EventLog,
    private readonly afterSplit: (of: "run" | "session", id: string, cost: ModelUsage[]) => void = () => {},
  ) {}

  /** The price rows that may price these models as `provider` served them, by id: the published file's order for each model. */
  pricesOf(models: readonly string[], provider: string | null = null): PriceRow[] {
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
   * What a cost comes to at its provider's prices held now, to write beside it; null when it is not measured.
   * Null too when the prices cannot be read: a missing amount must never fail a stop or a prompt.
   */
  amountFor(cost: unknown, provider: string | null): Amount | null {
    try {
      return this.priced(runCostOf(cost), provider);
    } catch {
      return null;
    }
  }

  /**
   * The event data a provider sets on a run or session that holds `cost`: the amount goes with it, computed
   * again, as the cost was priced without this provider. Usage with no split has no price at any vendor.
   */
  providerData(provider: string, cost: ModelUsage[] | null): { provider: string; amount?: Amount | null } {
    return { provider, ...(cost?.some((usage) => usage.parts !== undefined) ? { amount: this.amountFor(cost, provider) } : {}) };
  }

  /** What a cost comes to at its provider's prices held now; null when it is not measured. Throws when the prices cannot be read. */
  private priced(cost: ModelUsage[] | null, provider: string | null): Amount | null {
    return amountOf(cost, this.pricesOf((cost ?? []).map((usage) => usage.model), provider), provider);
  }

  /** Computes again the amount of every run and session with split usage of a model whose id `added` names or that it serves, and writes those that changed. */
  private repriceUsesOf(added: readonly PublishedPrice[]): void {
    const isTouched = ({ model }: ModelUsage, provider: string | null) => added.some((row) => row.model === model) || rowsServing(added, model, provider).length > 0;
    for (const [kind, table] of Object.entries(COSTED) as [keyof typeof COSTED, string][]) {
      const held = this.log.db.query(`SELECT id, cost, amount, provider FROM ${table} WHERE instr(cost, '"parts"') > 0 ORDER BY id`).all() as { id: string; cost: string; amount: string | null; provider: string | null }[];
      for (const { id, cost, amount: before, provider } of held) {
        const usage = runCostOf(cost) ?? [];
        if (!usage.some((each) => each.parts !== undefined && isTouched(each, provider))) continue;
        const amount = this.priced(usage, provider);
        if (JSON.stringify(amount) !== before) this.log.update(REPRICER, kind, id, { amount });
      }
    }
  }

  private endedUsages(where: string): EndedUsage[] {
    type Row = { id: string; host: string | null; host_session_id: string | null; started_at: string; ended_at: string; cost: string };
    return (["run", "session"] as const).flatMap((of) =>
      (this.log.db.query(`SELECT * FROM (${ENDED_SQL[of]}) WHERE ${where} ORDER BY id`).all() as Row[]).map((row) => ({
        of, id: row.id, host: row.host, hostSessionId: row.host_session_id, startedAt: row.started_at, endedAt: row.ended_at, cost: runCostOf(row.cost) ?? [],
      })),
    );
  }

  /**
   * The ended runs and sessions that wait for a search for their split: those with no amount yet, since a
   * search writes one whatever it finds, and those not split still when this build's search is a newer one.
   */
  unsplitUsages(): EndedUsage[] {
    const again = this.splitSearch() < SPLIT_SEARCH ? ` OR instr(amount, '"not_split"') > 0` : "";
    return this.endedUsages(`amount IS NULL${again}`).filter(({ cost }) => lacksSplit(cost));
  }

  /** The ended runs and sessions whose usage is split. */
  splitUsages(): EndedUsage[] {
    return this.endedUsages(`instr(cost, '"parts"') > 0`).filter(({ cost }) => !lacksSplit(cost));
  }

  /** The number of the last search made; 0 before the first. */
  private splitSearch(): number {
    const row = this.log.db.query("SELECT value FROM meta WHERE key = ?").get(SPLIT_SEARCH_KEY) as { value: string } | null;
    return row === null ? 0 : Number(JSON.parse(row.value));
  }

  /** Notes that this build's search was made, unless a newer one was. Not an event: a meta row. */
  noteSplitSearch(): void {
    this.log.write(() => {
      if (this.splitSearch() < SPLIT_SEARCH) this.log.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(SPLIT_SEARCH_KEY, JSON.stringify(SPLIT_SEARCH));
    });
  }

  /**
   * Writes what a search found for these runs and sessions, and returns how many got their split. One
   * gets its parts and its amount in one event. One with no split found, or whose parts do not add up to
   * its totals, keeps its cost and gets the amount that says `not_split`, with no event when it has it. One
   * whose cost was written since it was read is left alone.
   */
  settleSplits(waiting: readonly EndedUsage[], found: ReadonlyMap<string, ModelUsage[]>): number {
    return this.log.write(() => {
      let split = 0;
      for (const { of, id, cost: searched } of waiting) {
        const held = this.log.db.query(`SELECT cost, amount, provider FROM ${COSTED[of]} WHERE id = ? AND ended_at IS NOT NULL AND cost IS NOT NULL`).get(id) as { cost: string; amount: string | null; provider: string | null } | null;
        if (held === null || JSON.stringify(runCostOf(held.cost)) !== JSON.stringify(searched)) continue;
        const cost = withParts(held.cost, found.get(id) ?? []);
        if (cost !== null) {
          const usage = runCostOf(cost)!;
          this.log.update(REPRICER, of, id, { cost, amount: this.priced(usage, held.provider) });
          this.afterSplit(of, id, usage);
          split += 1;
          continue;
        }
        const amount = this.priced(searched, held.provider);
        if (JSON.stringify(amount) !== held.amount) this.log.update(REPRICER, of, id, { amount });
      }
      return split;
    });
  }

  /** The exact ids of the models each provider served, null for one not named, to the runs and sessions with their usage split into parts: only that can be priced. */
  modelsByProvider(): UsedModels[] {
    const rows = this.log.db
      .query(`SELECT cost, provider FROM runs WHERE instr(cost, '"parts"') > 0 UNION SELECT cost, provider FROM sessions WHERE instr(cost, '"parts"') > 0`)
      .all() as { cost: string; provider: string | null }[];
    const used = new Map<string | null, Set<string>>();
    for (const { cost, provider } of rows) {
      for (const usage of runCostOf(cost) ?? []) {
        if (usage.parts !== undefined) used.set(provider, (used.get(provider) ?? new Set()).add(usage.model));
      }
    }
    return [...used].map(([provider, models]) => ({ provider, models: [...models].sort() }));
  }

  /** The exact model ids the runs and sessions used with their usage split into parts. */
  usedModels(): string[] {
    return [...new Set(this.modelsByProvider().flatMap(({ models }) => models))].sort();
  }

  /**
   * Adds, in the file's order, each price of a used model, under its exact id at any vendor and under the
   * id rowsServing finds for it, and each exchange day the record does not hold. A model first used since the last copy gets its whole history. The amounts that used a model
   * with a new row are computed again, still at the prices in force when its tokens were used. A caller that notes
   * which models were looked for passes its own reading of them, made in the same transaction.
   */
  addPrices(file: PublishedPrices, read?: readonly UsedModels[]): PricesAdded {
    return this.log.write(() => {
      const usedModels = read ?? this.modelsByProvider();
      const used = new Set(usedModels.flatMap(({ models }) => models));
      const serving = new Set(usedModels.flatMap(({ provider, models }) => models.flatMap((model) => rowsServing(file.prices, model, provider))));
      const addPrice = this.log.db.query(ADD_PRICE_SQL);
      const addDay = this.log.db.query("INSERT INTO exchange_rates (date, base, rates, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT (date) DO NOTHING");
      const added: PricesAdded = { rows: 0, days: 0 };
      const newRows: PublishedPrice[] = [];
      for (const price of file.prices) {
        if ((!used.has(price.model) && !serving.has(price)) || addPrice.run(...COLUMN_NAMES.map((column) => price[PRICE_COLUMNS[column]!])).changes === 0) continue;
        added.rows += 1;
        newRows.push(price);
      }
      if (newRows.length > 0) this.repriceUsesOf(newRows);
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
