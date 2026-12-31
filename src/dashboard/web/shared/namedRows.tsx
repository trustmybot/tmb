import { type ReactNode, useMemo } from 'react';
import { queryHref } from './filters/index.ts';
import { exactCount } from './counts.ts';
import { useListParams } from './list/index.ts';

/** The address's parameter that names the rows a figure elsewhere counts, by their ids. */
export const NAMED_ROWS_PARAM = 'ids';
const BETWEEN = '.';

export const namedRowsValue = (ids: readonly string[]) => ids.join(BETWEEN);

/** The rows the address names, every row when it names none, and the line that says so with a way back to all. */
export function useNamedRows<T extends { id?: unknown }>(rows: T[], one: string): { rows: T[]; notice: ReactNode } {
  const named = useListParams().get(NAMED_ROWS_PARAM);
  const held = useMemo(() => {
    const ids = named === null ? null : new Set(named.split(BETWEEN));
    return ids === null ? rows : rows.filter((row) => ids.has(String(row.id)));
  }, [rows, named]);
  if (named === null) return { rows, notice: null };
  return {
    rows: held,
    notice: (
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-muted" data-named-rows="">
        Only the {exactCount(held.length)} {held.length === 1 ? one : `${one}s`} behind a figure on Insights.
        <a href={queryHref({ [NAMED_ROWS_PARAM]: null })} className="tmb-link">
          Show all
        </a>
      </p>
    ),
  };
}
