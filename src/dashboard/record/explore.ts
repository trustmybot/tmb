// The Insights page's Explore section: the pivot a reader builds from the agent runs, and how a measure's
// median moved at each tmb version's first run. The names a request may give are the keys of the lists here, and SQL
// aggregates the values: a request's own text never reaches a query.
import type { Database } from "bun:sqlite";
import { amountValues, DEFAULT_LABEL_GROUP, type DimensionValues, MIN_SAMPLE, mondayOf, PERCENTILE_FLOOR, PeriodError, byVersion, type UsageAmount, usageAmountOf, useOfRun, type WorkIssue, labelGroupOf } from "./insights.ts";
import type { HeldAmount } from "./amounts.ts";
import type { Intent } from "./intents.ts";

/** What a run of the pivot was for: a task, its review included, a review of a whole pull request or of work in none yet, or neither. */
export type RunWork = "task" | "pull_request_review" | "unbound_review" | "no_task";

/** A pull request as Explore names it; its title is null until the syncer reads it. */
export type PivotPullRequest = { id: string; title: string | null; url: string };

/** An agent run as Explore reads it, each measure null when the record holds none. */
export type ExploredRun = {
  /** The local day it started on. */
  day: string;
  startedAt: string;
  dimensions: DimensionValues;
  host: string | null;
  repo: string | null;
  /** The pull request the run's work belongs to; null while it is in none. */
  pullRequest: PivotPullRequest | null;
  issue: WorkIssue | null;
  intent: Intent | null;
  work: RunWork;
  version: string | null;
  tokens: { output: number; total: number; cacheRead: number } | null;
  durationMs: number | null;
  toolCalls: number | null;
  amount: HeldAmount | null;
};

const MEASURE_OF = {
  outputTokens: (run) => run.tokens?.output ?? null,
  totalTokens: (run) => run.tokens?.total ?? null,
  cacheReadTokens: (run) => run.tokens?.cacheRead ?? null,
  durationMs: (run) => run.durationMs,
  toolCalls: (run) => run.toolCalls,
  runs: () => 1,
} satisfies Record<string, (run: ExploredRun) => number | null>;
export type PivotMeasure = keyof typeof MEASURE_OF | "amount";
export const PIVOT_MEASURES = [...Object.keys(MEASURE_OF), "amount"] as readonly PivotMeasure[];

const areasOf = (issue: WorkIssue | null) => issue?.labels.filter((label) => labelGroupOf(label) === DEFAULT_LABEL_GROUP) ?? [];

/** The values a run counts under in each dimension: one, null for none, but for an issue with several area labels. */
const VALUES_OF = {
  role: (run) => [run.dimensions.role],
  vendor: (run) => [run.dimensions.vendor],
  family: (run) => [run.dimensions.family],
  model: (run) => [run.dimensions.model],
  model_id: (run) => [run.dimensions.model_id],
  effort: (run) => [run.dimensions.effort],
  host: (run) => [run.host],
  repo: (run) => [run.repo],
  pull_request: (run) => [run.pullRequest?.id ?? null],
  type: (run) => [run.issue?.type ?? null],
  area: (run) => (areasOf(run.issue).length === 0 ? [null] : areasOf(run.issue)),
  intent: (run) => [run.intent?.id ?? null],
  work: (run) => [run.work],
  week: (run) => [mondayOf(run.day)],
} satisfies Record<string, (run: ExploredRun) => Array<string | null>>;
export type PivotDimension = keyof typeof VALUES_OF;
export const PIVOT_DIMENSIONS = Object.keys(VALUES_OF) as readonly PivotDimension[];

/** The value at the nearest rank of `percent` among a cell's measured ones, as `percentile` takes it. */
const nearestRank = (percent: number) => `max(CASE WHEN place = max(1, (measured * ${percent} + 99) / 100) THEN value END)`;
const MEDIAN = nearestRank(50);

const AGGREGATE_SQL = {
  sum: "sum(value)",
  average: "avg(value)",
  median: MEDIAN,
  p90: `CASE WHEN count(value) >= ${PERCENTILE_FLOOR} THEN ${nearestRank(90)} END`,
  max: "max(value)",
  count: "count(value)",
} as const;
export type PivotAggregate = keyof typeof AGGREGATE_SQL;
export const PIVOT_AGGREGATES = Object.keys(AGGREGATE_SQL) as readonly PivotAggregate[];

/** What the reader chose: the measure, how it is aggregated, and one or two dimensions to group by. */
export type Pivot = { measure: PivotMeasure; aggregate: PivotAggregate; group: PivotDimension; split: PivotDimension | null };

const DEFAULT_PIVOT: Pivot = { measure: "outputTokens", aggregate: "median", group: "model_id", split: null };

function oneOf<T extends string>(params: URLSearchParams, name: string, allowed: readonly T[]): T | null {
  const given = params.get(name);
  if (!given) return null;
  const named = allowed.find((value) => value === given);
  if (named === undefined) throw new PeriodError(`${name} must be one of ${allowed.join(", ")}, got ${JSON.stringify(given)}`);
  return named;
}

export const parsePivotMeasure = (params: URLSearchParams): PivotMeasure => oneOf(params, "pivot_measure", PIVOT_MEASURES) ?? DEFAULT_PIVOT.measure;

/**
 * The pivot the parameters name, each part left out taking its default. Throws PeriodError for a name that is in no
 * list and for one dimension given twice. A run counts once, so a run count is a count whatever aggregate is named.
 */
export function parsePivot(params: URLSearchParams): Pivot {
  const measure = parsePivotMeasure(params);
  const aggregate = oneOf(params, "pivot_aggregate", PIVOT_AGGREGATES) ?? DEFAULT_PIVOT.aggregate;
  const group = oneOf(params, "pivot_group", PIVOT_DIMENSIONS) ?? DEFAULT_PIVOT.group;
  const split = oneOf(params, "pivot_split", PIVOT_DIMENSIONS);
  if (split === group) throw new PeriodError(`pivot_split must differ from pivot_group, got ${split} for both`);
  return { measure, aggregate: measure === "runs" ? "count" : aggregate, group, split };
}

/** The measure of each run; an amount is null for every run when they are in several currencies. */
const measuresOf = (runs: readonly ExploredRun[], measure: PivotMeasure): Array<number | null> => (measure === "amount" ? amountValues(runs.map((run) => run.amount)) : runs.map(MEASURE_OF[measure]));

/** One group of runs in one period, by its place: its value, null when no run of it was measured or too few for the percentile, over `measured` of its `runs`. */
export type PivotCell = { period: number; group: string | null; split: string | null; value: number | null; measured: number; runs: number };
/** A cell the chart draws; `other` for the one that stands for every split value not named. */
export type PivotBar = PivotCell & { other: boolean };

/** The most values of the second dimension the chart names; the rest are aggregated together as "other". */
export const PIVOT_NAMED_SPLITS = 6;

type HeldRun = { period: number; value: number | null; group: Array<string | null>; split: Array<string | null> };

/** The runs grouped and aggregated; with `named` given, the splits it does not name are one group. A run counts once in each cell. */
function aggregated(db: Database, held: readonly HeldRun[], aggregate: PivotAggregate, named: ReadonlyArray<string | null> | null): PivotBar[] {
  const sql = `
    WITH held AS (
      SELECT key AS run, json_extract(value, '$.period') AS period, json_extract(value, '$.value') AS value, json_extract(value, '$.group') AS groups, json_extract(value, '$.split') AS splits
      FROM json_each(?1)
    ), counted AS (
      SELECT h.run, h.period, h.value, g.value AS grouped, s.value AS split, ?2 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM json_each(?2) n WHERE n.value IS s.value) AS other
      FROM held h, json_each(h.groups) g, json_each(h.splits) s
    ), cells AS (
      SELECT DISTINCT run, period, value, grouped, CASE WHEN other THEN NULL ELSE split END AS split, other FROM counted
    ), ranked AS (
      SELECT *, row_number() OVER (cell ORDER BY value IS NULL, value) AS place, count(value) OVER cell AS measured
      FROM cells WINDOW cell AS (PARTITION BY period, grouped, split, other)
    )
    SELECT period, grouped, split, other, ${AGGREGATE_SQL[aggregate]} AS value, count(value) AS measured, count(*) AS runs
    FROM ranked GROUP BY period, grouped, split, other ORDER BY period, grouped, other, split`;
  const rows = db.query(sql).all(JSON.stringify(held), named === null ? null : JSON.stringify(named)) as Array<Omit<PivotBar, "group" | "other"> & { grouped: string | null; other: number }>;
  return rows.map(({ grouped, other, ...cell }) => ({ ...cell, value: aggregate === "count" || cell.measured > 0 ? cell.value : null, group: grouped, other: other === 1 }));
}

/** The values of `key` over the cells, those with most runs first. */
function byRuns(cells: readonly PivotCell[], key: "group" | "split"): Array<string | null> {
  const runs = new Map<string | null, number>();
  for (const cell of cells) runs.set(cell[key], (runs.get(cell[key]) ?? 0) + cell.runs);
  return [...runs].sort(([a, m], [b, n]) => n - m || (a ?? "").localeCompare(b ?? "")).map(([value]) => value);
}

export type PivotResult = {
  pivot: Pivot;
  minSample: number;
  /** What every run's amount comes to and covers. */
  amount: UsageAmount;
  /** The runs of issues with several area labels, which count under each. */
  severalAreas: number;
  /** The intents the runs are grouped by, by title; none when no dimension is the intent. */
  intents: Intent[];
  /** The pull requests the runs are grouped by; none when no dimension is the pull request. */
  pullRequests: PivotPullRequest[];
  /** The values of the first dimension: weeks in order, else those with most runs first. */
  groups: Array<string | null>;
  /** The values of the second dimension the chart names, in order; none without one, or with several periods. */
  splits: Array<string | null>;
  cells: PivotCell[];
  /** What the chart draws: the first dimension by period when there are several, else by the second dimension. */
  bars: PivotBar[];
};

/** The pivot over the runs of each period, Period 1 first. */
export function pivotOf(db: Database, periods: ReadonlyArray<readonly ExploredRun[]>, pivot: Pivot): PivotResult {
  const { group, split, measure, aggregate } = pivot;
  const runs = periods.flat();
  const values = measuresOf(runs, measure);
  const places = periods.flatMap((held, period) => held.map(() => period));
  const held = runs.map((run, i): HeldRun => ({ period: places[i]!, value: values[i]!, group: VALUES_OF[group](run), split: split === null ? [null] : VALUES_OF[split](run) }));
  const every = aggregated(db, held, aggregate, null);
  const cells = every.map(({ other: _, ...cell }): PivotCell => cell);
  const splits = split === null || periods.length > 1 ? [] : byRuns(cells, "split").slice(0, PIVOT_NAMED_SPLITS).sort((a, b) => Number(a === null) - Number(b === null) || (a ?? "").localeCompare(b ?? ""));
  const bars = split === null ? every : periods.length > 1 ? aggregated(db, held.map((run) => ({ ...run, split: [null] })), aggregate, null) : aggregated(db, held, aggregate, splits);
  const groups = byRuns(bars, "group");
  return {
    pivot,
    minSample: MIN_SAMPLE,
    amount: usageAmountOf(runs.map((run) => useOfRun(run.amount))),
    severalAreas: group === "area" || split === "area" ? runs.filter((run) => areasOf(run.issue).length > 1).length : 0,
    intents: group === "intent" || split === "intent" ? [...new Map(runs.flatMap(({ intent }) => (intent === null ? [] : [[intent.id, intent] as const]))).values()].sort((a, b) => a.title.localeCompare(b.title)) : [],
    pullRequests: group === "pull_request" || split === "pull_request" ? [...new Map(runs.flatMap(({ pullRequest }) => (pullRequest === null ? [] : [[pullRequest.id, pullRequest] as const]))).values()] : [],
    groups: group === "week" ? groups.sort((a, b) => a!.localeCompare(b!)) : groups,
    splits,
    cells,
    bars,
  };
}

/** The median of the measure over the `runs` that have it. */
export type ImpactSide = { median: number | null; runs: number };
/** A tmb version, when its first run of the period started, and the runs before and from then on; no ratio on fewer than MIN_SAMPLE runs on either side, or from a median of zero. */
export type VersionImpact = { version: string; firstRunAt: string; before: ImpactSide; after: ImpactSide; ratio: number | null };
export type ChangeImpact = { measure: PivotMeasure; minSample: number; runs: number; amount: UsageAmount; versions: VersionImpact[] };

const IMPACT_SQL = `
  WITH held AS (
    SELECT json_extract(value, '$.at') AS at, json_extract(value, '$.version') AS version, json_extract(value, '$.value') AS value FROM json_each(?1)
  ), versions AS (
    SELECT version, min(at) AS first FROM held WHERE version IS NOT NULL GROUP BY version
  ), sides AS (
    SELECT v.version, v.first, h.at >= v.first AS after, h.value FROM versions v LEFT JOIN held h ON h.value IS NOT NULL
  ), ranked AS (
    SELECT *, row_number() OVER (side ORDER BY value) AS place, count(value) OVER side AS measured FROM sides WINDOW side AS (PARTITION BY version, after)
  )
  SELECT version, first, after, count(value) AS runs, ${MEDIAN} AS median FROM ranked GROUP BY version, after`;

/**
 * Each tmb version the runs record, oldest first: the measure's median before its first run and from it on, over the
 * runs `keeps` holds. The first run is any run's, so a filter never moves the moment a version came in.
 */
export function changeImpactOf(db: Database, runs: readonly ExploredRun[], measure: PivotMeasure, keeps: (run: ExploredRun) => boolean): ChangeImpact {
  const kept = runs.filter(keeps);
  const valueOf = new Map(measuresOf(kept, measure).map((value, i) => [kept[i]!, value]));
  const held = runs.map((run) => ({ at: Date.parse(run.startedAt), version: run.version, value: valueOf.get(run) ?? null }));
  const rows = db.query(IMPACT_SQL).all(JSON.stringify(held)) as Array<{ version: string; first: number; after: number | null; runs: number; median: number | null }>;
  const versions = [...Map.groupBy(rows, (row) => row.version)].map(([version, sides]): VersionImpact => {
    const sideOf = (after: number): ImpactSide => {
      const side = sides.find((row) => row.after === after);
      return { median: side?.median ?? null, runs: side?.runs ?? 0 };
    };
    const [before, after] = [sideOf(0), sideOf(1)];
    const compared = before.runs >= MIN_SAMPLE && after.runs >= MIN_SAMPLE && before.median !== 0;
    return { version, firstRunAt: new Date(sides[0]!.first).toISOString(), before, after, ratio: compared ? after.median! / before.median! : null };
  });
  return {
    measure,
    minSample: MIN_SAMPLE,
    runs: kept.length,
    amount: usageAmountOf(kept.map((run) => useOfRun(run.amount))),
    versions: versions.sort((a, b) => byVersion(a.version, b.version)),
  };
}
