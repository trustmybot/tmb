// Forked from Primer React DataTable (github.com/primer/react, MIT), rebuilt on TanStack Table and Primer tokens without @primer/react.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ArrowBothIcon, ArrowDownIcon, ArrowUpIcon, ChevronLeftIcon, ChevronRightIcon, TableIcon } from '@primer/octicons-react';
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
import { Blankslate, Box, ExpandingSearch } from '../ui/index.ts';
import { inRepo, useChosenRepo } from './repo.ts';
import type { Tone } from './status.ts';

export interface TableSort {
  key: string;
  desc: boolean;
}

export interface Column {
  key: string;
  header: string;
  title?: string;
  cell?: (row: Row) => ReactNode;
  truncate?: boolean | 'fill';
  /** The table's main text column: it takes the room left and keeps 40 characters, so the table scrolls inside its card before it squeezes. */
  main?: boolean;
  /** Shows the column only once the table's card is this wide (sm 40rem, md 48rem, lg 70rem, xl 80rem, 2xl 96rem), so a narrow card drops it before squeezing the main column. */
  hideBelow?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  /** What the column sorts by, when not the value it shows, such as a priority's rank. */
  sortValue?: (row: Row) => unknown;
}

// Measured on the card, not the viewport: a section rail, a scrollbar or a narrow pane takes room the viewport still counts.
const HIDE_BELOW = {
  sm: '@max-[40rem]:hidden',
  md: '@max-[48rem]:hidden',
  lg: '@max-[70rem]:hidden',
  xl: '@max-[80rem]:hidden',
  '2xl': '@max-[96rem]:hidden',
} as const;
const FOCUS_RING = 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';
const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const;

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

const cx = (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(' ');

const cellWidth = (col?: Column) => {
  if (col?.main) return cx('w-full min-w-72 max-w-0 @min-[48rem]:min-w-[calc(40ch+2rem)]', col.truncate ? 'truncate' : 'wrap-anywhere');
  if (col?.truncate === 'fill') return 'w-full min-w-32 max-w-0 truncate whitespace-nowrap';
  return cx('whitespace-nowrap', col?.truncate && 'max-w-[32rem] truncate');
};

const hideClass = (col?: Column) => col?.hideBelow && HIDE_BELOW[col.hideBelow];

const SORT_ICON = 'size-(--tmb-table-sort-icon) shrink-0';

function SortIcon({ dir }: { dir: false | 'asc' | 'desc' }) {
  if (dir === 'asc') return <ArrowUpIcon aria-hidden="true" className={SORT_ICON} />;
  if (dir === 'desc') return <ArrowDownIcon aria-hidden="true" className={SORT_ICON} />;
  return <ArrowBothIcon aria-hidden="true" className={`${SORT_ICON} rotate-90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100`} />;
}

type Overflow = { before: boolean; after: boolean };
const NO_OVERFLOW: Overflow = { before: false, after: false };
const EDGE_SLACK_PX = 1;

/** Which sides of a sideways-scrolling box hold content out of view, read again on scroll and resize. */
function useOverflow(ref: RefObject<HTMLElement | null>): Overflow {
  const [overflow, setOverflow] = useState<Overflow>(NO_OVERFLOW);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const room = el.scrollWidth - el.clientWidth;
      const next = { before: el.scrollLeft > EDGE_SLACK_PX, after: room - el.scrollLeft > EDGE_SLACK_PX };
      setOverflow((prev) => (prev.before === next.before && prev.after === next.after ? prev : next));
    };
    read();
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(read);
    resize?.observe(el);
    if (el.firstElementChild) resize?.observe(el.firstElementChild);
    el.addEventListener('scroll', read, { passive: true });
    return () => {
      resize?.disconnect();
      el.removeEventListener('scroll', read);
    };
  }, [ref]);
  return overflow;
}

function MoreCue({ side }: { side: 'before' | 'after' }) {
  const Icon = side === 'before' ? ChevronLeftIcon : ChevronRightIcon;
  return (
    <span aria-hidden="true" data-table-more={side} className={cx('tmb-table-more', side === 'before' ? 'left-0 justify-start' : 'right-0 justify-end')}>
      <Icon size={16} />
    </span>
  );
}

export function DataTable({
  rows,
  columns,
  onRowClick,
  filter = true,
  divider,
  sort,
  onSort,
  empty,
  rowTone,
}: {
  rows: Row[];
  columns: Column[];
  onRowClick?: (row: Row) => void;
  filter?: boolean;
  divider?: (row: Row) => boolean;
  /** The sort the page keeps, such as in its address; the table keeps its own when left out. */
  sort?: TableSort | null;
  onSort?: (next: TableSort | null) => void;
  /** Shown in place of the table's own empty state when no row shows. */
  empty?: ReactNode;
  /** A row's own tone for its spotlight, which wins over the tones of the status badges in it. */
  rowTone?: (row: Row) => Tone | undefined;
}) {
  const [ownSorting, setOwnSorting] = useState<SortingState>([]);
  const controlled = onSort !== undefined;
  const sorting: SortingState = controlled ? (sort ? [{ id: sort.key, desc: sort.desc }] : []) : ownSorting;
  const setSorting = (updater: SortingState | ((old: SortingState) => SortingState)) => {
    const next = typeof updater === 'function' ? updater(sorting) : updater;
    if (!controlled) return setOwnSorting(next);
    const first = next[0];
    onSort(first ? { key: first.id, desc: first.desc } : null);
  };
  const repo = useChosenRepo();
  const [globalFilter, setGlobalFilter] = useState('');
  const defs = useMemo<ColumnDef<typeof features, Row>[]>(
    () =>
      columns.map((c) => ({
        id: c.key,
        // An empty value stays undefined, not '': the 'auto' sort picks the text sort when it sees a
        // string, which would sort a number column's numbers as text. sortUndefined -1 puts empties
        // first ascending and last descending, where an empty value sorted before.
        accessorFn: (r) => (c.sortValue ? c.sortValue(r) : r[c.key]) ?? undefined,
        sortUndefined: -1,
        header: c.header,
        cell: (ctx) => (c.cell ? c.cell(ctx.row.original) : formatCell(ctx.row.original[c.key])),
      })),
    [columns],
  );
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
  const visible = table.getRowModel().rows;
  const scroller = useRef<HTMLDivElement>(null);
  const overflow = useOverflow(scroller);
  const activate = (row: Row) => (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    onRowClick?.(row);
  };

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
                        className={cx(
                          `group flex h-(--tmb-table-head-h) w-full cursor-pointer items-center gap-1 border-b border-(--tmb-line) px-4 text-left font-semibold hover:text-fg focus-visible:text-fg max-sm:px-2 ${FOCUS_RING}`,
                          dir && 'text-fg',
                        )}
                        title={byKey.get(h.column.id)?.title}
                        onClick={h.column.getToggleSortingHandler()}
                      >
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        <SortIcon dir={dir} />
                      </button>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr
                key={r.id}
                data-spot-row=""
                data-spot-tone={rowTone?.(r.original)}
                className={cx('group/row', onRowClick && `cursor-pointer ${FOCUS_RING}`)}
                tabIndex={onRowClick ? 0 : undefined}
                onClick={onRowClick ? () => onRowClick(r.original) : undefined}
                onKeyDown={onRowClick ? activate(r.original) : undefined}
              >
                {r.getVisibleCells().map((cell) => {
                  const col = byKey.get(cell.column.id);
                  const value = col ? r.original[col.key] : cell.getValue();
                  return (
                    <td
                      key={cell.id}
                      className={cx(
                        'tmb-row-cell border-t border-(--tmb-line) px-4 py-2 align-top transition-colors group-first/row:border-t-0 max-sm:px-2',
                        cellWidth(col),
                        hideClass(col),
                        divider?.(r.original) && 'border-t-(--tmb-line-strong)',
                      )}
                      title={col?.truncate && value !== '' && value !== null && value !== undefined ? String(value) : undefined}
                    >
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  );
                })}
              </tr>
            ))}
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
      {overflow.before && <MoreCue side="before" />}
      {overflow.after && <MoreCue side="after" />}
      </div>
    </div>
  );
}

function formatCell(value: unknown): ReactNode {
  if (value === null || value === undefined || value === '') return <span className="text-fg-muted">—</span>;
  return String(value);
}
