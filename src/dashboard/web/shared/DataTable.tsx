// Forked from Primer React DataTable (github.com/primer/react, MIT), rebuilt on TanStack Table and Primer tokens without @primer/react.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { TableIcon } from '@primer/octicons-react';
import {
  columnFilteringFeature,
  columnVisibilityFeature,
  createFilteredRowModel,
  createSortedRowModel,
  flexRender,
  globalFilteringFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  useTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import type { Row } from '../api/index.ts';
import { ARIA_SORT, Blankslate, Box, ColourMark, ExpandingSearch, MoreCues, SortIcon, useOverflow } from '../ui/index.ts';
import { useListParams } from './list/index.ts';
import { inRepo, useChosenRepo } from './repo.ts';
import { ShowMore } from './ShowMore.tsx';

export interface TableSort {
  key: string;
  desc: boolean;
}

export interface Column {
  key: string;
  header: string;
  title?: string;
  /** The colour of what the header names, such as a period, shown as a mark before it. */
  colour?: string;
  cell?: (row: Row) => ReactNode;
  truncate?: boolean | 'fill';
  /** The table's main text column: it takes the room left and keeps 40 characters, 32 in a compact table, so the table scrolls inside its card before it squeezes. */
  main?: boolean;
  /** Shows the column only once the table's card is this wide (sm 40rem, md 48rem, lg 70rem, xl 80rem, laptop 82rem, desktop 85rem, 2xl 96rem, monitor 100rem, 3xl 120rem), so a narrow card drops it before squeezing the main column. */
  hideBelow?: 'sm' | 'md' | 'lg' | 'xl' | 'laptop' | 'desktop' | '2xl' | 'monitor' | '3xl';
  /** What the column sorts by, when not the value it shows, such as a priority's rank. */
  sortValue?: (row: Row) => unknown;
  /** Orders two rows that both have a sort value, when it is not one text or number. */
  compare?: (a: Row, b: Row) => number;
  /** Keeps rows with no sort value last in both directions; without it they count as the lowest. */
  emptyLast?: boolean;
  align?: 'end';
}

// Measured on the card, not the viewport: a scrollspy navigation, a scrollbar or a narrow pane takes room the viewport still counts.
const HIDE_BELOW = {
  sm: '@max-[40rem]:hidden',
  md: '@max-[48rem]:hidden',
  lg: '@max-[70rem]:hidden',
  xl: '@max-[80rem]:hidden',
  laptop: '@max-[82rem]:hidden',
  desktop: '@max-[85rem]:hidden',
  '2xl': '@max-[96rem]:hidden',
  monitor: '@max-[100rem]:hidden',
  '3xl': '@max-[120rem]:hidden',
} as const;
export const FOCUS_RING = 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';

// Version 9 bundles no feature, so the table registers the ones it uses. The sort functions are the
// ones a column's 'auto' sort picks from; global filtering's 'auto' is built in.
const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowSortingFeature,
  columnVisibilityFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, text: sortFn_text, datetime: sortFn_datetime },
});

/** The table's columns as TanStack Table orders and draws them. */
const columnDefs = (columns: readonly Column[]): ColumnDef<typeof features, Row>[] =>
  columns.map((c) => ({
    id: c.key,
    // An empty value stays undefined, not '': the 'auto' sort picks the text sort when it sees a
    // string, which would sort a number column's numbers as text. sortUndefined -1 puts empties
    // first ascending and last descending, where an empty value sorted before.
    accessorFn: (r) => (c.sortValue ? c.sortValue(r) : r[c.key]) ?? undefined,
    sortUndefined: c.emptyLast ? 'last' : -1,
    ...(c.compare ? { sortFn: (a, b) => c.compare!(a.original, b.original) } : {}),
    header: c.header,
    cell: (ctx) => (c.cell ? c.cell(ctx.row.original) : formatCell(ctx.row.original[c.key])),
  }));

const sortingBy = (sort: TableSort | null | undefined): SortingState => (sort ? [{ id: sort.key, desc: sort.desc }] : []);

/** Rows in the order a DataTable of `columns` shows them, for a list drawn another way; rows equal in `sort` stand by `then`. */
export function useOrderedRows(rows: Row[], columns: readonly Column[], sort: TableSort, then: TableSort): Row[] {
  const defs = useMemo(() => columnDefs(columns), [columns]);
  const table = useTable({ features, data: rows, columns: defs, state: { sorting: [...sortingBy(sort), ...sortingBy(then)] } });
  return table.getRowModel().rows.map((row) => row.original);
}

const cx = (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(' ');

// Each density's cell padding, and the characters the main column keeps, with that padding round them.
const DENSITY = {
  regular: { padding: 'px-4', mainWidth: '@min-[48rem]:min-w-[calc(40ch+2rem)]' },
  compact: { padding: 'px-2.5', mainWidth: '@min-[48rem]:min-w-[calc(32ch+1.25rem)]' },
} as const;

const cellWidth = (col: Column, mainWidth: string) => {
  if (col.main) return cx('w-full min-w-72 max-w-0', mainWidth, col.truncate ? 'truncate' : 'wrap-anywhere');
  if (col.truncate === 'fill') return 'w-full min-w-32 max-w-0 truncate whitespace-nowrap';
  return cx('whitespace-nowrap', col.truncate && 'max-w-[32rem] truncate');
};

const hideClass = (col?: Column) => col?.hideBelow && HIDE_BELOW[col.hideBelow];

/** A table draws this many rows at first, and as many more each time it is asked for more. */
export const ROWS_AT_A_TIME = 50;

/** How many of a table's `total` rows are drawn: a part at a time, from the first part again in another `view`, and every row on paper. */
function useDrawnRows(total: number, view: string) {
  const [drawn, setDrawn] = useState({ view, count: ROWS_AT_A_TIME });
  if (drawn.view !== view) setDrawn({ view, count: ROWS_AT_A_TIME });
  const [isPrinting, setPrinting] = useState(false);
  useEffect(() => {
    const stopping = new AbortController();
    const heard = { signal: stopping.signal };
    // Drawn at once, as the browser prints the page as it stands when the event ends.
    window.addEventListener('beforeprint', () => flushSync(() => setPrinting(true)), heard);
    window.addEventListener('afterprint', () => setPrinting(false), heard);
    return () => stopping.abort();
  }, []);
  const count = isPrinting ? total : Math.min(drawn.count, total);
  return { count, showMore: count < total ? () => setDrawn({ view, count: drawn.count + ROWS_AT_A_TIME }) : undefined };
}

export function DataTable({
  rows,
  columns,
  filter = true,
  sort,
  onSort,
  empty,
  compact = false,
}: {
  rows: Row[];
  columns: Column[];
  filter?: boolean;
  /** The sort the page keeps, such as in its address; the table keeps its own when left out. */
  sort?: TableSort | null;
  onSort?: (next: TableSort | null) => void;
  /** Shown in place of the table's own empty state when no row shows. */
  empty?: ReactNode;
  /** Narrower cell padding and main column, for a table of many columns. */
  compact?: boolean;
}) {
  const density = DENSITY[compact ? 'compact' : 'regular'];
  const [ownSorting, setOwnSorting] = useState<SortingState>([]);
  const controlled = onSort !== undefined;
  const sorting: SortingState = controlled ? sortingBy(sort) : ownSorting;
  const setSorting = (updater: SortingState | ((old: SortingState) => SortingState)) => {
    const next = typeof updater === 'function' ? updater(sorting) : updater;
    if (!controlled) return setOwnSorting(next);
    const first = next[0];
    onSort(first ? { key: first.id, desc: first.desc } : null);
  };
  const repo = useChosenRepo();
  const [globalFilter, setGlobalFilter] = useState('');
  const defs = useMemo(() => columnDefs(columns), [columns]);
  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);
  const table = useTable({
    features,
    data: rows,
    columns: defs,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    enableSortingRemoval: !controlled,
    onGlobalFilterChange: setGlobalFilter,
  });
  const matching = table.getRowModel().rows;
  const { count, showMore } = useDrawnRows(matching.length, JSON.stringify([sorting, globalFilter, useListParams().toString()]));
  const visible = matching.slice(0, count);
  const body = useRef<HTMLTableSectionElement>(null);
  /** The first row the last press adds, when the button goes with that press. */
  const firstNew = useRef<number | null>(null);
  useLayoutEffect(() => {
    const row = firstNew.current === null ? undefined : body.current?.children[firstNew.current];
    firstNew.current = null;
    if (!(row instanceof HTMLElement)) return;
    row.tabIndex = -1;
    row.focus();
  }, [count]);
  const scroller = useRef<HTMLDivElement>(null);
  const overflow = useOverflow(scroller);

  const renderRow = (row: Row, key: string) => (
    <tr key={key} data-hover-highlight-row="" className="group/row">
      {columns.map((col) => {
        const value = row[col.key];
        return (
          <td
            key={col.key}
            className={cx(
              'tmb-row-cell border-t border-(--tmb-line) py-2 align-top transition-colors group-first/row:border-t-0 max-sm:px-2',
              density.padding,
              cellWidth(col, density.mainWidth),
              col.align === 'end' && 'text-right',
              hideClass(col),
            )}
            title={col.truncate && value !== '' && value !== null && value !== undefined ? String(value) : undefined}
          >
            {col.cell ? col.cell(row) : formatCell(value)}
          </td>
        );
      })}
    </tr>
  );

  return (
    <div className="space-y-3">
      {filter && (
        <ExpandingSearch label="Filter rows" placeholder="Filter…" value={globalFilter} onValueChange={setGlobalFilter} />
      )}
      <div className="relative">
      <Box ref={scroller} className="@container overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-left text-sm">
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((h) => {
                  const dir = h.column.getIsSorted();
                  const colour = byKey.get(h.column.id)?.colour;
                  return (
                    <th
                      key={h.id}
                      scope="col"
                      aria-sort={dir ? ARIA_SORT[dir] : 'none'}
                      className={cx(
                        'whitespace-nowrap p-0 text-(length:--tmb-table-head-text) font-semibold text-fg-muted',
                        hideClass(byKey.get(h.column.id)),
                      )}
                    >
                      <button
                        type="button"
                        data-sort-target=""
                        data-hover-highlight-row=""
                        className={cx(
                          `group flex h-(--tmb-table-head-h) w-full cursor-pointer items-center gap-1 border-b border-(--tmb-line) text-left font-semibold hover:text-fg focus-visible:text-fg max-sm:px-2 ${FOCUS_RING}`,
                          density.padding,
                          byKey.get(h.column.id)?.align === 'end' && 'flex-row-reverse',
                          dir && 'text-fg',
                        )}
                        title={byKey.get(h.column.id)?.title}
                        onClick={h.column.getToggleSortingHandler()}
                      >
                        {colour && <ColourMark colour={colour} />}
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        <SortIcon dir={dir} />
                      </button>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody ref={body}>
            {visible.map((r) => renderRow(r.original, r.id))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={columns.length}>
                  {empty ?? (
                    <Blankslate
                      icon={TableIcon}
                      heading={rows.length === 0 ? inRepo('No Rows Yet', repo) : 'No Matching Rows'}
                      description={rows.length === 0 ? undefined : 'Try a different filter.'}
                    />
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Box>
      <MoreCues overflow={overflow} />
      </div>
      {showMore && (
        <ShowMore
          onMore={() => {
            if (count + ROWS_AT_A_TIME >= matching.length) firstNew.current = count;
            showMore();
          }}
        />
      )}
    </div>
  );
}

function formatCell(value: unknown): ReactNode {
  if (value === null || value === undefined || value === '') return <span className="text-fg-muted">—</span>;
  return String(value);
}
