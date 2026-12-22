// The Insights page's reads: its period and filters in the address, and each read named with the
// period, the browser's time zone offset, the filters and the Repo filter's repo.
import { useMemo } from 'react';
import { type InsightFilterOptions, useApi } from '../../api/index.ts';
import { type FilterChoice, repoRead, useListParams, useRepoFilter } from '../../shared/index.ts';
import { activeFilterCount, filterParams, filtersOf, NO_FILTERS } from './filters.ts';
import { DEFAULT_PERIOD, type InsightPeriod, localToday, periodOf, periodParams } from './period.ts';

export const SECTION_PARAM = 'section';

export type InsightName = 'tokens' | 'time' | 'quality' | 'throughput' | 'tools' | 'outcomes' | 'checks' | 'filters';

/** What every card reads over: the period and the filters, and today in the browser's time zone, for the words. */
export interface InsightScope {
  period: InsightPeriod;
  filters: FilterChoice;
  today: string;
}

/** The Overview's scope: the default period and no filters. */
export const defaultScope = (): InsightScope => ({ period: DEFAULT_PERIOD, filters: NO_FILTERS, today: localToday() });

export const filtersActive = (scope: InsightScope) => activeFilterCount(scope.filters) > 0;

/** The scope the address names. */
export function useInsightScope(): InsightScope {
  const params = useListParams();
  const today = localToday();
  return useMemo(() => ({ period: periodOf(params, today), filters: filtersOf(params), today }), [params, today]);
}

/** The browser's offset from UTC in minutes east, as the reads take it. */
export const browserTzOffset = () => -new Date().getTimezoneOffset();

/** The path of a read over the scope's period and filters at `tzOffset`, for the repo `repo` names, null for every repo. */
export const insightRead = (name: InsightName, scope: Pick<InsightScope, 'period' | 'filters'>, tzOffset: number, repo: string | null) =>
  repoRead(`insights/${name}?${new URLSearchParams([...periodParams(scope.period), ['tz_offset', String(tzOffset)], ...filterParams(scope.filters)])}`, repo);

export function useInsight<T>(name: InsightName, scope: InsightScope) {
  const { chosen, ready } = useRepoFilter();
  return useApi<T>(insightRead(name, scope, browserTzOffset(), chosen), { enabled: ready });
}

export const useFilterOptions = (scope: InsightScope) => useInsight<InsightFilterOptions>('filters', scope);
