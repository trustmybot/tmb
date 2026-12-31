// The Insights page's reads: its period and filters in the address, and each read named with the
// period, the browser's time zone offset, the filters and the Repo filter's repo.
import { useMemo } from 'react';
import { type Granularity, type InsightFilterOptions, useApi } from '../../api/index.ts';
import { MAX_HOURLY_DAYS } from '../../../../compare-periods.ts';
import { type FilterChoice, repoRead, useListParams, useRepoFilter } from '../../shared/index.ts';
import { browserTzOffset, daysIn } from '../../ui/index.ts';
import { activeFilterCount, filterParams, filtersOf, NO_FILTERS } from './filters.ts';
import { DEFAULT_MEASURE, measureOf, type UsageMeasure } from './measure.ts';
import { type Split, splitOf, splitParams } from './split.ts';
import { comparedParams, comparedPeriods, DEFAULT_PERIOD, type InsightPeriod, localToday, periodOf, periodParams, periodSpan } from './period.ts';

/** The address's name for the card to scroll to: a card's key, or in an older link the key of the section that held it. */
export const SECTION_PARAM = 'section';
/** The address's and the reads' name for what a chart over time draws a column for. */
export const GRANULARITY_PARAM = 'by';

/** The address's and the work mix read's name for the group of labels the tokens are split by. */
export const LABEL_GROUP_PARAM = 'label_group';

/** The address's and the flow read's name for the milestone whose burn-up is drawn. */
export const MILESTONE_PARAM = 'milestone';

/** The address's name for the milestone the Backlog card is narrowed to, apart from the burn-up's so that neither choice moves the other. */
export const BACKLOG_MILESTONE_PARAM = 'backlog_milestone';

export const GRANULARITY_CHOICES: readonly { value: Granularity; label: string }[] = [
  { value: 'week', label: 'Week' },
  { value: 'day', label: 'Day' },
];
const HOURLY_CHOICES: typeof GRANULARITY_CHOICES = [...GRANULARITY_CHOICES, { value: 'hour', label: 'Hour' }];

/** What the charts over time may draw a column for: each hour too when every period drawn is three days or shorter. */
export const granularityChoices = ({ period, compared, today }: Pick<InsightScope, 'period' | 'compared' | 'today'>): typeof GRANULARITY_CHOICES =>
  [period, ...compared].every((held) => {
    const { from, to } = periodSpan(held, today);
    return from !== null && daysIn(from, to) <= MAX_HOURLY_DAYS;
  })
    ? HOURLY_CHOICES
    : GRANULARITY_CHOICES;

/** Every read the page makes over its scope; the compare read, of several periods, is named apart by compareRead. */
export const INSIGHT_READS = ['signals', 'tokens', 'time', 'quality', 'flow', 'throughput', 'task-tokens', 'tools', 'outcomes', 'checks', 'work-mix', 'models', 'hosts', 'cost', 'explore', 'filters'] as const;
export type InsightName = (typeof INSIGHT_READS)[number];

/** The reads that answer a chart over time, the only ones that take a granularity. */
const TIMED_READS: ReadonlySet<InsightName> = new Set(['tokens', 'flow', 'throughput', 'outcomes']);

/** The reads that measure each period's change from Period 1 when the scope compares some. */
const COMPARED_READS: ReadonlySet<InsightName> = new Set(['models', 'explore', 'task-tokens']);

/** What every card reads over: the period, the filters and the granularity chosen, null for the period's own, and today in the browser's time zone, for the words. */
export interface InsightScope {
  period: InsightPeriod;
  filters: FilterChoice;
  today: string;
  by: Granularity | null;
  /** The label group chosen, null for the read's own default. */
  labelGroup: string | null;
  /** The milestone chosen for the burn-up, null for the read's own default. */
  milestone: string | null;
  /** What the page draws its usage in; every read answers in both, so it is in no read's address. */
  measure: UsageMeasure;
  /** Every period Compare Periods compares, Period 1 the baseline and Period 2 `period`; none in Single Period. */
  compared: readonly InsightPeriod[];
  /** The date Summary's signals are read before and after; null for their latest value against the usual one. */
  split: Split | null;
}

/** The Overview's scope: the default period, no filters, and tokens. */
export const defaultScope = (): InsightScope => ({ period: DEFAULT_PERIOD, filters: NO_FILTERS, today: localToday(), by: null, labelGroup: null, milestone: null, measure: DEFAULT_MEASURE, compared: [], split: null });

/** The granularity the address names among `choices`; null, for the period's own, when it names none of them. */
export const granularityOf = (params: URLSearchParams, choices = GRANULARITY_CHOICES): Granularity | null => choices.find((c) => c.value === params.get(GRANULARITY_PARAM))?.value ?? null;

/** The parameter a read takes for a granularity chosen; none leaves it to the period's length. */
export const granularityParams = (by: Granularity | null): Array<[string, string]> => (by === null ? [] : [[GRANULARITY_PARAM, by]]);

/** The scope the address names. */
export function useInsightScope(): InsightScope {
  const params = useListParams();
  const today = localToday();
  return useMemo(() => {
    const drawn = { period: periodOf(params, today), compared: comparedPeriods(params, today), today };
    return { ...drawn, filters: filtersOf(params), by: granularityOf(params, granularityChoices(drawn)), labelGroup: params.get(LABEL_GROUP_PARAM) || null, milestone: params.get(MILESTONE_PARAM) || null, measure: measureOf(params), split: splitOf(params, today) };
  }, [params, today]);
}

/** The path of a read over the scope's period, filters and, for a chart over time, granularity at `tzOffset`, for the repo `repo` names, null for every repo. */
export const insightRead = (name: InsightName, scope: Pick<InsightScope, 'period' | 'filters' | 'by'> & Partial<Pick<InsightScope, 'labelGroup' | 'milestone' | 'compared' | 'split'>>, tzOffset: number, repo: string | null) =>
  repoRead(`insights/${name}?${new URLSearchParams([...periodParams(scope.period), ['tz_offset', String(tzOffset)], ...filterParams(scope.filters), ...(TIMED_READS.has(name) ? granularityParams(scope.by) : []), ...(name === 'work-mix' && scope.labelGroup ? [[LABEL_GROUP_PARAM, scope.labelGroup]] : []), ...(name === 'flow' && scope.milestone ? [[MILESTONE_PARAM, scope.milestone]] : []), ...(COMPARED_READS.has(name) ? comparedParams(scope.compared ?? []) : []), ...(name === 'signals' ? splitParams(scope.split) : [])])}`, repo);

export function useInsight<T>(name: InsightName, scope: InsightScope, opts: { keepPrevious?: boolean } = {}) {
  const { chosen, ready } = useRepoFilter();
  return useApi<T>(insightRead(name, scope, browserTzOffset(), chosen), { ...opts, enabled: ready });
}

/** What the filters offer; the last answer stands while the next one loads, so that a menu open on it keeps its choices and the focus in them. */
export const useFilterOptions = (scope: InsightScope) => useInsight<InsightFilterOptions>('filters', scope, { keepPrevious: true });

/** The granularity the charts over time have: the one chosen, else the period's own, which the filters read answers on every section, the last answer standing while the next loads; undefined until the first. */
export function useGranularity(scope: InsightScope): Granularity | undefined {
  const read = useFilterOptions(scope);
  return scope.by ?? read.data?.granularity;
}
