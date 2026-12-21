// The Insights page's reads: its range in the address, and each read named with the range, the
// browser's time zone offset and the Repo filter's repo.
import { type InsightRange, query, useApi } from '../../api/index.ts';
import { hrefWith, repoRead, useHashParam, useRepoFilter } from '../../shared/index.ts';

export const RANGE_PARAM = 'days';
export const SECTION_PARAM = 'section';
export const RANGES: readonly InsightRange[] = [7, 30, 90];
export const DEFAULT_RANGE: InsightRange = 30;

export type InsightName = 'tokens' | 'time' | 'quality' | 'throughput' | 'tools' | 'outcomes' | 'checks';

/** The range the address names, or the default for anything else. */
export const rangeOf = (named: string | null): InsightRange => RANGES.find((r) => String(r) === named) ?? DEFAULT_RANGE;

export const useRange = (): InsightRange => rangeOf(useHashParam(RANGE_PARAM));

/** The address once `range` is chosen, keeping everything else it has. */
export const hrefWithRange = (range: InsightRange) => hrefWith({ [RANGE_PARAM]: String(range) });

/** The browser's offset from UTC in minutes east, as the reads take it. */
export const browserTzOffset = () => -new Date().getTimezoneOffset();

/** The path of a read over `range` days at `tzOffset`, for the repo `repo` names, null for every repo. */
export const insightRead = (name: InsightName, range: InsightRange, tzOffset: number, repo: string | null) =>
  repoRead(`insights/${name}?${query({ days: String(range), tz_offset: String(tzOffset) })}`, repo);

export function useInsight<T>(name: InsightName, range: InsightRange) {
  const { chosen, ready } = useRepoFilter();
  return useApi<T>(insightRead(name, range, browserTzOffset(), chosen), { enabled: ready });
}
