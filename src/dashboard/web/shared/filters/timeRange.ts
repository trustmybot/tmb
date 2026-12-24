// The filters on when something happened, a stretch of days or one hour in the reader's time zone, which
// the marks of an Insights chart lead to: how the address names them, and how a chip says them.
import { isInTimeRange, parseTimeRange } from '../../../../local-times.ts';
import { browserTzOffset, timeRangeWords } from '../../ui/index.ts';
import type { FilterField } from './facets.ts';

/** A field whose one value is a stretch of days or an hour, `instantOf` giving a row's own time. */
export const timeRangeField = (field: Pick<FilterField, 'key' | 'label' | 'icon' | 'filteredByRead'>, instantOf: (row: Parameters<FilterField['values']>[0]) => string | null): FilterField => ({
  ...field,
  chipOnly: true,
  values: () => [],
  name: (value) => {
    const range = parseTimeRange(value);
    return range === null ? value : timeRangeWords(range);
  },
  matches: (row, value) => {
    const range = parseTimeRange(value);
    return range !== null && isInTimeRange(range, instantOf(row), browserTzOffset());
  },
});
