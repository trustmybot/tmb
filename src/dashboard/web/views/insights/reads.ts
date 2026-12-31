// The Insights page's reads: its period and filters in the address, and each read named with the
// period, the browser's time zone offset, the filters and the Repo filter's repo.
import { useMemo } from 'react';
import { type InsightFilterOptions, useApi } from '../../api/index.ts';
import { type TimeRange, timeRangeText } from '../../../../local-times.ts';
import { type FilterChoice, repoRead, useListParams, useRepoFilter } from '../../shared/index.ts';
import { browserTzOffset } from '../../ui/index.ts';
import { filterParams, filtersOf, NO_FILTERS } from './filters.ts';
import { DEFAULT_MEASURE, measureOf, type UsageMeasure } from './measure.ts';
import { comparedParams, comparedPeriods, DEFAULT_PERIOD, type InsightPeriod, localToday, namesPeriod, periodOf, periodParams, periodSpan } from './period.ts';

/** The address's name for the card to scroll to: a card's key, or in an older link the key of the section that held it. */
export const SECTION_PARAM = 'section';

/** The address's and the flow read's name for the milestone whose burn-up is drawn. */
export const MILESTONE_PARAM = 'milestone';

/** The address's name for the milestone the Backlog card is narrowed to, apart from the burn-up's so that neither choice moves the other. */
export const BACKLOG_MILESTONE_PARAM = 'backlog_milestone';

/** Every read the page makes over its scope; the compare read, of several periods, is named apart by compareRead. */
export const INSIGHT_READS = ['signals', 'tokens', 'quality', 'flow', 'throughput', 'outcomes', 'checks', 'cost', 'explore', 'filters'] as const;
export type InsightName = (typeof INSIGHT_READS)[number];

/** What every card reads over: the period, the filters and today in the browser's time zone, for the words. */
export interface InsightScope {
  period: InsightPeriod;
  filters: FilterChoice;
  today: string;
  /** The milestone chosen for the burn-up, null for the read's own default. */
  milestone: string | null;
  /** What the page draws its usage in; every read answers in both, so it is in no read's address. */
  measure: UsageMeasure;
  /** Every period Compare Periods compares, Period 1 the baseline and Period 2 `period`; none in Single Period. */
  compared: readonly InsightPeriod[];
  /** Whether the address names the period, or periods to compare, rather than leaving the default. */
  isPicked: boolean;
}

/** The Overview's scope: the default period and no filters. */
export const defaultScope = (): InsightScope => ({ period: DEFAULT_PERIOD, filters: NO_FILTERS, today: localToday(), milestone: null, measure: DEFAULT_MEASURE, compared: [], isPicked: false });

/** The scope the address names. */
export function useInsightScope(): InsightScope {
  const params = useListParams();
  const today = localToday();
  return useMemo(() => {
    return { period: periodOf(params, today), compared: comparedPeriods(params, today), today, filters: filtersOf(params), milestone: params.get(MILESTONE_PARAM) || null, measure: measureOf(params), isPicked: namesPeriod(params, today) };
  }, [params, today]);
}

/** The days picked that Summary sets against as many right before them; null for its usual comparison: with none picked, over all time, and while periods are compared. */
export function pickedDays({ period, compared = [], isPicked = false, today = localToday() }: Pick<InsightScope, 'period'> & Partial<InsightScope>): TimeRange | null {
  const { from, to } = periodSpan(period, today);
  return isPicked && compared.length === 0 && from !== null ? { from, to } : null;
}

/** The parameter the signals read takes for the days picked. */
function splitParams(scope: Parameters<typeof pickedDays>[0]): Array<[string, string]> {
  const days = pickedDays(scope);
  return days === null ? [] : [['split', timeRangeText(days)]];
}

/** The path of a read over the scope's period and filters at `tzOffset`, for the repo `repo` names, null for every repo. */
export const insightRead = (name: InsightName, scope: Pick<InsightScope, 'period' | 'filters'> & Partial<InsightScope>, tzOffset: number, repo: string | null) =>
  repoRead(`insights/${name}?${new URLSearchParams([...periodParams(scope.period), ['tz_offset', String(tzOffset)], ...filterParams(scope.filters), ...(name === 'flow' && scope.milestone ? [[MILESTONE_PARAM, scope.milestone]] : []), ...(name === 'explore' ? comparedParams(scope.compared ?? []) : []), ...(name === 'signals' ? splitParams(scope) : [])])}`, repo);

export function useInsight<T>(name: InsightName, scope: InsightScope, opts: { keepPrevious?: boolean } = {}) {
  const { chosen, ready } = useRepoFilter();
  return useApi<T>(insightRead(name, scope, browserTzOffset(), chosen), { ...opts, enabled: ready });
}

/** What the filters offer; the last answer stands while the next one loads, so that a menu open on it keeps its choices and the focus in them. */
export const useFilterOptions = (scope: InsightScope) => useInsight<InsightFilterOptions>('filters', scope, { keepPrevious: true });
