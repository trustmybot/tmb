// The date Summary's signals are read before and after, kept in the address as `split`: a day, after which
// every day through today counts, or a range of days. Compare Periods takes its place while it is on.
import { parseTimeRange, type TimeRange, timeRangeText } from '../../../../local-times.ts';
import { dayWords, modeChanges, modeOf, spanWords } from './period.ts';

export const SPLIT_PARAM = 'split';

/** The days after the date, as picked: one day alone runs through today. */
export type Split = TimeRange;

/** The date the address names, none while it compares periods. */
export function splitOf(params: URLSearchParams, today: string): Split | null {
  const named = modeOf(params) === 'compare' ? null : parseTimeRange(params.get(SPLIT_PARAM) ?? '');
  return named !== null && named.to.length === today.length && named.to <= today ? named : null;
}

/** The parameter the signals' read takes for the date. */
export const splitParams = (split: Split | null | undefined): Array<[string, string]> => (split ? [[SPLIT_PARAM, timeRangeText(split)]] : []);

/** The address's changes once a date is picked, null for none. */
export const splitChanges = (split: Split | null): Record<string, string | null> => (split === null ? { [SPLIT_PARAM]: null } : { ...modeChanges('single'), [SPLIT_PARAM]: timeRangeText(split) });

/** The date as a control names it: "before and after 1 Dec 2026"; a range by both its ends. */
export const splitWords = ({ from, to }: Split): string => `before and after ${from === to ? dayWords(from) : spanWords(from, to)}`;
