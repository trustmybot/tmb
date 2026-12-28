// Forked from Primer React DataTable (github.com/primer/react, MIT), rebuilt on TanStack Table and Primer tokens without @primer/react.
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { PinFillIcon, PinIcon, TableIcon } from '@primer/octicons-react';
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
import { ARIA_SORT, Blankslate, Box, ColourMark, ExpandingSearch, Flash, MoreCues, SortIcon, useOverflow } from '../ui/index.ts';
import type { TablePins } from './pins.ts';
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
/** For what a cell shows only while the columns with `hideBelow: 'md'` are hidden. */
export const ONLY_BELOW_MD = '@min-[48rem]:hidden';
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

/** What makes a whole row open its page, by a click or by Enter or Space while the row itself has the focus. */
export const opensOnRow = (open: () => void) => ({
  tabIndex: 0,
  onClick: open,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    open();
  },
});

export const PINNED_LABEL = (
  <span className="inline-flex items-center gap-1.5">
    <PinFillIcon size={12} aria-hidden="true" />
    Pinned
  </span>
);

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

export function PinButton({ row, pinned, pins }: { row: Row; pinned: boolean; pins: TablePins }) {
  const Icon = pinned ? PinFillIcon : PinIcon;
  return (
    <button
      type="button"
      data-tour="pin"
      data-pin={pinned ? 'pinned' : 'unpinned'}
      aria-label={`${pinned ? 'Unpin' : 'Pin'} ${pins.nameOf(row)}`}
      aria-pressed={pinned}
      title={pinned ? 'Unpin' : 'Pin'}
      disabled={pins.busy}
      className={cx('tmb-pin-button', pinned && 'tmb-pin-button-on', FOCUS_RING)}
      onClick={(e) => {
        e.stopPropagation();
        pins.toggle(row, pinned);
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <Icon size={16} aria-hidden="true" />
    </button>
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
  pins,
  compact = false,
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
  /** A row's own tone for its hover highlight, which wins over the tones of the status badges in it. */
  rowTone?: (row: Row) => Tone | undefined;
  /** Pinned rows drawn above the list whatever its filters and sort, and a pin button on each row. */
  pins?: TablePins;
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
  const pinnedKeys = useMemo(() => new Set(pins ? pins.rows.map(pins.keyOf) : []), [pins]);
  const listed = useMemo(() => (pins ? rows.filter((r) => !pinnedKeys.has(pins.keyOf(r))) : rows), [rows, pins, pinnedKeys]);
  const table = useTable({
    features,
    data: listed,
    columns: defs,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    enableSortingRemoval: !controlled,
    onGlobalFilterChange: setGlobalFilter,
  });
  const visible = table.getRowModel().rows;
  const scroller = useRef<HTMLDivElement>(null);
  const overflow = useOverflow(scroller);

  // The first row under the pinned rows keeps its top border, drawn strong, to part the list from them.
  const rowBorder = (row: Row, afterPins: boolean) =>
    cx('border-t border-(--tmb-line)', !afterPins && 'group-first/row:border-t-0', (afterPins || divider?.(row)) && 'border-t-(--tmb-line-strong)');
  const renderRow = (row: Row, key: string, pinned: boolean, afterPins: boolean) => (
    <tr
      key={key}
      data-hover-highlight-row=""
      data-pinned-row={pinned ? '' : undefined}
      data-hover-highlight-tone={rowTone?.(row)}
      className={cx('group/row', onRowClick && `cursor-pointer ${FOCUS_RING}`)}
      {...(onRowClick && opensOnRow(() => onRowClick(row)))}
    >
      {pins && (
        <td className={cx('tmb-row-cell tmb-pin-cell align-top transition-colors', rowBorder(row, afterPins))}>
          {(pins.canPin?.(row) ?? true) && <PinButton row={row} pinned={pinned} pins={pins} />}
          {pinned && <span className="sr-only">Pinned</span>}
        </td>
      )}
      {columns.map((col) => {
        const value = row[col.key];
        return (
          <td
            key={col.key}
            className={cx(
              'tmb-row-cell py-2 align-top transition-colors max-sm:px-2',
              density.padding,
              rowBorder(row, afterPins),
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
      {pins?.error && <Flash variant="danger">{pins.error}</Flash>}
      {filter && (
        <ExpandingSearch label="Filter rows" placeholder="Filter…" value={globalFilter} onValueChange={setGlobalFilter} />
      )}
      <div className="relative">
      <Box ref={scroller} className="@container overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-left text-sm">
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {pins && (
                  <th scope="col" className="w-px p-0">
                    <span className="tmb-pin-head">
                      <span className="sr-only">Pin</span>
                    </span>
                  </th>
                )}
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
          {pins && pins.rows.length > 0 && (
            <tbody data-pinned-rows="">
              <tr>
                <td colSpan={columns.length + 1} className="tmb-pinned-label">
                  {PINNED_LABEL}
                </td>
              </tr>
              {pins.rows.map((row) => renderRow(row, `pinned:${pins.keyOf(row)}`, true, false))}
            </tbody>
          )}
          <tbody>
            {visible.map((r, at) => renderRow(r.original, r.id, false, at === 0 && pins !== undefined && pins.rows.length > 0))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={columns.length + (pins ? 1 : 0)}>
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
    </div>
  );
}

function formatCell(value: unknown): ReactNode {
  if (value === null || value === undefined || value === '') return <span className="text-fg-muted">—</span>;
  return String(value);
}
