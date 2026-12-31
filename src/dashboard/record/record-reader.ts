// The connection every read of the dashboard goes through: its read helpers, the condition that narrows a read to one repo, and the clock and the cache a read of git goes by.
import type { Database } from "bun:sqlite";
import { type Amount, costOfRun, type FeatureTipOf, featureTipReader, type ModelUsage, readSettings, SettingError, type Settings, Store, type UsageSource } from "../../engine/index.ts";
import type { Row } from "../answers/index.ts";
import { type DimensionValues, ModelList, NO_MODEL_LEVELS, placeAt, RUN_DIMENSIONS, type RunDimension } from "./insights.ts";
import { billedName, billedOf, type BillingSource, servedBy, type SubscriptionVendors, type VendorSource } from "./ran-on.ts";

/** How long a feature branch's tip, as read from git, serves every Needs attention read, so the Overview tabs that poll share one run of git per branch. */
export const TIP_CACHE_MS = 1500;

export function parseJson(text: unknown, fallback: unknown): unknown {
  if (typeof text !== "string") return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * A read narrowed to one repo starts with this: the chosen repo's `repos` row, found by its path,
 * which is the name the workspace settings give it. Each kind of row then belongs to it by a foreign key.
 */
export const CHOSEN_REPO = "WITH chosen AS (SELECT id FROM repos WHERE path = ?) ";
export const CHOSEN_ID = "(SELECT id FROM chosen)";

/**
 * Every issue, task and feature branch names its repo (schema v39); an issue from before issues did
 * got its remote's repo, else its tasks' (schema v30).
 */
export const ISSUE_IN_REPO = `i.repo_id = ${CHOSEN_ID}`;
export const TASK_IN_REPO = `t.repo_id = ${CHOSEN_ID}`;
export const FEATURE_IN_REPO = `f.repo_id = ${CHOSEN_ID}`;

/** One condition per kind of row in a read, true when the row is in the chosen repo. */
export type RepoCondition = string;

/**
 * A read's SQL and parameters: `select` with the `conditions` that hold, and, when `repo` names
 * one, `inRepo` as well, ahead of `tail`.
 */
export function narrowed(repo: string | undefined, select: string, inRepo: RepoCondition, conditions: string[], tail: string): { sql: string; params: string[] } {
  const where = repo === undefined ? conditions : [...conditions, inRepo];
  const sql = `${repo === undefined ? "" : CHOSEN_REPO}${select}${where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`} ${tail}`;
  return { sql, params: repo === undefined ? [] : [repo] };
}

/** The `repos.path` of the project folder itself, which tools name as no repo. */
export const PROJECT_FOLDER = ".";

/** The furthest a time zone sits from UTC, in minutes: UTC+14:00. */
export const TZ_OFFSET_MAX = 14 * 60;

/** The calendar day a UTC instant falls on at `tzOffset` minutes east of UTC, as YYYY-MM-DD. */
export const dayAt = (instant: string, tzOffset: number): string | null => placeAt(instant, tzOffset, "day");

export function durationMs(startedAt: unknown, endedAt: unknown): number | null {
  if (typeof startedAt !== "string" || typeof endedAt !== "string") return null;
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  return Number.isNaN(ms) ? null : ms;
}

/** The columns that give a row its run's role, model, effort, billing and vendor, from the run aliased `alias`; the host is its own, else its creator's. */
export const dimensionColumns = (alias: string) =>
  [...[...RUN_DIMENSIONS, "billing", "provider"].map((d) => `${alias}.${d} AS run_${d}`), `NULLIF(COALESCE(${alias}.host, json_extract(${alias}.created_by, '$.host')), '') AS run_host`].join(", ");
/** The billing of a row's run, null for a row that names no run. */
const runBilling = (row: Row): string | null => (row.run_role === null ? null : billedName(billedOf({ billing: row.run_billing, provider: row.run_provider } as BillingSource)));
/** Who served a row's run, null for a row that names no run. */
const runVendor = (row: Row, subscriptionVendors: SubscriptionVendors): string | null =>
  row.run_role === null ? null : servedBy({ billing: row.run_billing, provider: row.run_provider, host: row.run_host } as VendorSource, subscriptionVendors);
const dimensionValues = (row: Row, subscriptionVendors: SubscriptionVendors, models: ModelList): DimensionValues => {
  const valueOf = (d: RunDimension) => (row[`run_${d}`] === null || row[`run_${d}`] === undefined || row[`run_${d}`] === "" ? null : String(row[`run_${d}`]));
  const model = valueOf("model");
  return { role: valueOf("role"), vendor: runVendor(row, subscriptionVendors), ...(model === null ? NO_MODEL_LEVELS : models.levelsOf(model)), effort: valueOf("effort"), billing: runBilling(row) };
};

/** The values of a JSON list given as a parameter. */
export const LISTED = "(SELECT value FROM json_each(?))";

/** The read-only connection to the record, held once for all the dashboard's reads. */
export class RecordReader {
  /** The engine's reads over the same read-only connection, for the derivations the dashboard shows as the engine computes them. */
  readonly store: Store;
  /** Each feature branch's last tip read from git, by its project folder, repo and name, with when it was read. */
  private readonly tips = new Map<string, { at: number; commit: string | null }>();
  /** What runs used, by their id, as read since the record last changed: the reads of one page ask for the same runs. Null for a run with no request; `amount` left out until it was asked for. */
  private used: { version: string; runs: Map<string, { cost: ModelUsage[]; amount?: Amount | null } | null> } = { version: "", runs: new Map() };

  constructor(
    readonly db: Database,
    /** How a feature branch's tip is read from git; a test hands one that counts its reads. */
    private readonly tipReader: (store: Store, projectDir: string) => FeatureTipOf = featureTipReader,
    /** The clock the tip cache runs on; a test hands one it moves itself. */
    readonly now: () => number = Date.now,
    /** Without it, a subscription run that names no provider has no vendor recorded. */
    readonly subscriptionVendors: SubscriptionVendors = new Map(),
  ) {
    this.store = new Store(db);
  }

  dimensionsOf(row: Row, models: ModelList): DimensionValues {
    return dimensionValues(row, this.subscriptionVendors, models);
  }

  /** The record's list of models, which a read takes once for all its rows. */
  modelList(): ModelList {
    return new ModelList(this.db.query("SELECT id, family, model FROM models").all() as ConstructorParameters<typeof ModelList>[0]);
  }

  all(sql: string, ...params: (string | number)[]): Row[] {
    return this.db.query(sql).all(...params) as Row[];
  }

  /** A read of `select`, narrowed to `repo` by `inRepo` when it names one. */
  allIn(repo: string | undefined, select: string, inRepo: RepoCondition, conditions: string[], tail: string, ...params: (string | number)[]): Row[] {
    const read = narrowed(repo, select, inRepo, conditions, tail);
    return this.all(read.sql, ...read.params, ...params);
  }

  /** The runs given, by their `id` and `usage_source`, each with the `cost` and the `amount` of its requests, all in one read. */
  withUsage<T extends Row>(runs: readonly T[]): T[] {
    const used = this.usedBy(runs, "amount");
    return runs.map((run) => {
      const measure = used.get(String(run.id)) ?? undefined;
      return { ...run, cost: costOfRun(measure?.cost, run.usage_source as UsageSource | null), amount: measure?.amount ?? null };
    });
  }

  /** As withUsage, without the amounts, which take longer. */
  withCost<T extends Row>(runs: readonly T[]): T[] {
    const used = this.usedBy(runs, "cost");
    return runs.map((run) => ({ ...run, cost: costOfRun(used.get(String(run.id))?.cost, run.usage_source as UsageSource | null) }));
  }

  /** What at least the runs given used, only those not held yet read. */
  private usedBy(runs: readonly Row[], what: "cost" | "amount"): ReadonlyMap<string, { cost: ModelUsage[]; amount?: Amount | null } | null> {
    // The first number grows with every other connection's commit, the second with this one's own changes.
    const { version } = this.db.query("SELECT data_version || ':' || total_changes() AS version FROM pragma_data_version").get() as { version: string };
    if (version !== this.used.version) this.used = { version, runs: new Map() };
    const held = this.used.runs;
    const asked = [...new Set(runs.map(({ id }) => String(id)))].filter((id) => {
      const measure = held.get(id);
      return measure === undefined || (what === "amount" && measure !== null && measure.amount === undefined);
    });
    const { modelRequests } = this.store;
    const owners = asked.map((id) => ({ of: "run" as const, id }));
    const read = what === "amount" ? modelRequests.measuresOf(owners) : new Map([...modelRequests.usagesOf(owners)].map(([id, cost]) => [id, { cost }]));
    for (const id of asked) held.set(id, read.get(id) ?? null);
    return held;
  }

  /** As withUsage, for one of the runs given at a time: what they used is read once, when the first is asked for. */
  usageReader(runs: readonly Row[]): (run: Row) => Row {
    let held: Map<unknown, Row> | undefined;
    return (run) => (held ??= new Map(this.withUsage(runs).map((each) => [each.id, each]))).get(run.id)!;
  }

  /** How many rows `from` holds where `conditions` hold, in `repo` when it names one. */
  countIn(repo: string | undefined, from: string, inRepo: RepoCondition, conditions: string[]): number {
    const read = narrowed(repo, `SELECT count(*) AS n ${from}`, inRepo, conditions, "");
    return (this.db.query(read.sql).get(...read.params) as { n: number }).n;
  }

  /** The settings in force; null while they cannot be read. */
  readableSettings(): Settings | null {
    try {
      return readSettings(this.store);
    } catch (error) {
      if (!(error instanceof SettingError)) throw error;
      return null;
    }
  }

  /** The id of the repo at `repo`, empty for one the record does not hold, so a read of it finds nothing. */
  repoIdOf(repo?: string): string | undefined {
    return repo === undefined ? undefined : ((this.db.query("SELECT id FROM repos WHERE path = ?").get(repo) as { id: string } | null)?.id ?? "");
  }

  cachedTipOf(projectDir: string): FeatureTipOf {
    const read = this.tipReader(this.store, projectDir);
    return (feature) => {
      const key = JSON.stringify([projectDir, feature.repo, feature.name]);
      const at = this.now();
      let kept = this.tips.get(key);
      if (kept === undefined || at - kept.at >= TIP_CACHE_MS) {
        kept = { at, commit: read(feature) };
        this.tips.set(key, kept);
      }
      return kept.commit;
    };
  }
}
