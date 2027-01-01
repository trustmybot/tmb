// Forked from Primer React DataTable (github.com/primer/react, MIT), rebuilt on TanStack Table and Primer tokens without @primer/react.
import { type CSSProperties, type ReactNode, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRightIcon, FilterIcon, TableIcon, XIcon } from '@primer/octicons-react';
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
import { ARIA_SORT, Blankslate, Box, Button, ColourMark, ExpandingSearch, MoreCues, SortIcon, useOverflow } from '../ui/index.ts';
import { useListParams } from './list/index.ts';
import { inRepo, useChosenRepo } from './repo.ts';
import { HOLDS_STILL, nothingMeasured, ROWS_NOT_DRAWN, useRowsInView } from './useRowsInView.ts';

export interface TableSort {
  key: string;
  desc: boolean;
}

/** A value that has an order: an array or an object has none, and a sort would compare it as text. */
export type SortValue = string | number | boolean | Date | null | undefined;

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
  sortValue?: (row: Row) => SortValue;
  /** Orders two rows that both have a sort value, when one text or number cannot. */
  compare?: (a: Row, b: Row) => number;
  /** Keeps rows with no sort value last in both directions; without it they count as the lowest. */
  emptyLast?: boolean;
  /** Where a column of numbers stands: at the right with its heading, in digits of equal width. */
  align?: 'end';
}

type PlainKey<R> = { [K in keyof R]-?: R[K] extends SortValue ? K : never }[keyof R] & string;

/** A column of a table whose rows are `R`: one whose field in `R` has no order must say what it sorts by. */
export type ColumnOf<R> = Omit<Column, 'key' | 'sortValue' | 'compare'> &
  (
    | (Pick<Column, 'sortValue' | 'compare'> & { key: PlainKey<R> })
    | (Required<Pick<Column, 'sortValue'>> & Pick<Column, 'key' | 'compare'>)
    | (Required<Pick<Column, 'compare'>> & Pick<Column, 'key' | 'sortValue'>)
  );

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

/** A table of at most this many rows is drawn whole; a longer one draws as many first, to measure its columns, then those near the window. */
const DRAWN_WHOLE = 50;

/** What a table shows under a row once its button, before the row's first cell, opens it. */
export interface RowDetail {
  /** Names the row whatever its place, so that it stays open when the table is sorted or read again. */
  idOf: (row: Row) => string;
  /** The button's name for a screen reader. */
  label: (row: Row) => string;
  render: (row: Row) => ReactNode;
}

/** A row of the table, or the detail under one. */
type TableRow = { id: string; original: Row; isDetail?: true };
const tableRowId = (row: TableRow) => row.id;
const isRowDetail = (row: TableRow) => row.isDetail === true;

const tableGap = (key: string, count: number, height: number) => (
  <tr key={key} aria-hidden="true" {...{ [ROWS_NOT_DRAWN]: count }} style={{ height }}>
    <td className="p-0" />
  </tr>
);

/** The body of a long table, of which only the rows near the window are drawn. */
function RowsNearWindow({ rows, renderRow }: { rows: readonly TableRow[]; renderRow: (row: TableRow, index?: number) => ReactNode }) {
  const [measured] = useState(nothingMeasured);
  const { list, items } = useRowsInView<TableRow, HTMLTableSectionElement>({ rows, idOf: tableRowId, isUnusual: isRowDetail, renderRow, renderGap: tableGap, drawnWhole: DRAWN_WHOLE, drawnFirst: DRAWN_WHOLE, measured });
  return (
    <tbody ref={list} style={HOLDS_STILL}>
      {items}
    </tbody>
  );
}

/**
 * The columns' widths in px while a long table scrolls, as its first rows gave them, so that a row drawn later cannot
 * shift them; null until they are measured. They are measured anew in another `view` and at another width of the card.
 * `drawing` changes when the body is to draw its first rows again to be measured: with each view, and with the card's
 * width unless a row has the focus, which a new body would drop.
 */
function useHeldWidths(table: RefObject<HTMLTableElement | null>, card: RefObject<HTMLElement | null>, view: string, isLong: boolean): { drawing: string; widths: readonly number[] | null } {
  const [resized, setResized] = useState({ times: 0, redrawn: 0 });
  const [held, setHeld] = useState<{ key: string; widths: readonly number[] } | null>(null);
  const measuredAt = useRef(0);
  const key = `${resized.times} ${view}`;
  useLayoutEffect(() => {
    if (!isLong) return;
    measuredAt.current = card.current!.clientWidth;
    const widths = Array.from(table.current!.tHead!.querySelectorAll('th'), (th) => th.getBoundingClientRect().width);
    if (widths.some((width) => width > 0)) setHeld({ key, widths });
  }, [table, card, key, isLong]);
  useEffect(() => {
    if (!isLong || typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(() => {
      if (!card.current || card.current.clientWidth === measuredAt.current) return;
      const hasFocus = table.current!.tBodies[0]!.contains(document.activeElement);
      setResized(({ times, redrawn }) => ({ times: times + 1, redrawn: hasFocus ? redrawn : redrawn + 1 }));
    });
    sizes.observe(card.current!);
    return () => sizes.disconnect();
  }, [table, card, isLong]);
  return { drawing: `${resized.redrawn} ${view}`, widths: isLong && held?.key === key ? held.widths : null };
}

export function DataTable<R extends object>({
  rows: typedRows,
  columns,
  filter = true,
  sort,
  onSort,
  empty,
  compact = false,
  stickyHead = false,
  detail,
}: {
  rows: readonly R[];
  columns: ReadonlyArray<ColumnOf<NoInfer<R>>>;
  filter?: boolean;
  /** The sort the page keeps, such as in its address; the table keeps its own when left out. */
  sort?: TableSort | null;
  onSort?: (next: TableSort | null) => void;
  /** Shown in place of the table's own empty state when it is given no rows. */
  empty?: ReactNode;
  /** Narrower cell padding and main column, for a table of many columns. */
  compact?: boolean;
  /** Keeps the heading row at the top of the window while the page scrolls, as long as the table fits its card's width. */
  stickyHead?: boolean;
  /** Gives each row a button that shows more under it. */
  detail?: RowDetail;
}) {
  const rows = typedRows as readonly object[] as Row[];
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
  const detailId = useId();
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setOpened((now) => (now.has(id) ? new Set([...now].filter((held) => held !== id)) : new Set([...now, id])));
  const isOpen = (row: Row) => detail !== undefined && opened.has(detail.idOf(row));
  const shown = useMemo(
    () => (detail === undefined || opened.size === 0 ? matching : matching.flatMap((row): TableRow[] => (opened.has(detail.idOf(row.original)) ? [row, { id: `${row.id}-detail`, original: row.original, isDetail: true }] : [row]))),
    [matching, opened, detail],
  );
  // By its rows alone, as a detail opened under the last row drawn whole would draw a new body, and drop the focus from its button.
  const isLong = matching.length > DRAWN_WHOLE;
  const root = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLTableElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const overflow = useOverflow(scroller);
  const view = JSON.stringify([columns.map(({ key, header }) => [key, header]), compact, sorting, globalFilter, useListParams().toString()]);
  const { drawing, widths } = useHeldWidths(grid, scroller, view, isLong);
  const heldTable: CSSProperties | undefined = widths ? { tableLayout: 'fixed', width: widths.reduce((sum, width) => sum + width, 0) } : undefined;
  // A box that scrolls sideways holds its sticky children, so a heading follows the page only where the box need not scroll.
  const isHeadStuck = stickyHead && !overflow.before && !overflow.after;

  const clearFilter = () => {
    // The button goes with the text, and would take the focus with it.
    root.current!.querySelector<HTMLInputElement>('[role="search"] input')?.focus();
    setGlobalFilter('');
  };

  const cellOf = (col: Column, row: Row) => (col.cell ? col.cell(row) : formatCell(row[col.key]));

  /** The row's first cell after the button that opens what stands under the row. */
  const withOpener = (row: Row, { idOf, label }: RowDetail, cell: ReactNode) => (
    <span className="flex items-start gap-1">
      <Button variant="invisible" size="small" className="-my-1 shrink-0" aria-label={label(row)} title={label(row)} aria-expanded={isOpen(row)} aria-controls={isOpen(row) ? `${detailId}-${idOf(row)}` : undefined} onClick={() => toggle(idOf(row))}>
        <ChevronRightIcon size={16} aria-hidden="true" className={cx('transition-transform motion-reduce:transition-none', isOpen(row) && 'rotate-90')} />
      </Button>
      <span className="min-w-0">{cell}</span>
    </span>
  );

  const renderDetail = ({ id, original: row }: TableRow, { idOf, render }: RowDetail, index?: number) => (
    <tr key={id} id={`${detailId}-${idOf(row)}`} aria-rowindex={index === undefined ? undefined : index + 2} data-row-detail="">
      <td colSpan={columns.length} className={cx('pb-3 max-sm:px-2', density.padding)}>
        {render(row)}
      </td>
    </tr>
  );

  const renderRow = ({ id, original: row, isDetail }: TableRow, index?: number) => isDetail && detail ? renderDetail({ id, original: row }, detail, index) : (
    <tr key={id} aria-rowindex={index === undefined ? undefined : index + 2} data-hover-highlight-row="" className="group/row">
      {columns.map((col, at) => {
        const value = row[col.key];
        return (
          <td
            key={col.key}
            className={cx(
              'tmb-row-cell border-t border-(--tmb-line) py-2 align-top transition-colors group-first/row:border-t-0 max-sm:px-2',
              density.padding,
              cellWidth(col, density.mainWidth),
              col.align === 'end' && 'text-right tabular-nums',
              hideClass(col),
              widths !== null && (!col.main || col.truncate) && 'truncate',
            )}
            title={col.truncate && value !== '' && value !== null && value !== undefined ? String(value) : undefined}
          >
            {at === 0 && detail ? withOpener(row, detail, cellOf(col, row)) : cellOf(col, row)}
          </td>
        );
      })}
    </tr>
  );

  return (
    <div ref={root} className="space-y-3">
      {filter && (
        <ExpandingSearch label="Filter rows" placeholder="Filter…" value={globalFilter} onValueChange={setGlobalFilter} />
      )}
      <div className="relative">
      <Box ref={scroller} className={cx('@container', isHeadStuck ? 'overflow-x-clip' : 'overflow-x-auto')}>
        <table
          ref={grid}
          aria-rowcount={isLong ? shown.length + 1 : undefined}
          style={heldTable}
          className={cx('w-full border-separate border-spacing-0 text-left text-sm', widths !== null && 'print:w-full! print:table-auto!')}
        >
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} aria-rowindex={isLong ? 1 : undefined}>
                {hg.headers.map((h, at) => {
                  const dir = h.column.getIsSorted();
                  const colour = byKey.get(h.column.id)?.colour;
                  const isEnd = byKey.get(h.column.id)?.align === 'end';
                  const sortIcon = <SortIcon dir={dir} />;
                  return (
                    <th
                      key={h.id}
                      scope="col"
                      aria-sort={dir ? ARIA_SORT[dir] : 'none'}
                      style={widths ? { width: widths[at] } : undefined}
                      className={cx(
                        'whitespace-nowrap p-0 text-(length:--tmb-table-head-text) font-semibold text-fg-muted',
                        widths !== null && 'print:w-auto!',
                        isHeadStuck && 'sticky top-0 z-[1] bg-(--tmb-popover) first:rounded-tl-card last:rounded-tr-card',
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
                          isEnd && 'justify-end',
                          dir && 'text-fg',
                        )}
                        title={byKey.get(h.column.id)?.title}
                        onClick={h.column.getToggleSortingHandler()}
                      >
                        {isEnd && sortIcon}
                        {colour && <ColourMark colour={colour} />}
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        {!isEnd && sortIcon}
                      </button>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          {isLong ? (
            <RowsNearWindow key={drawing} rows={shown} renderRow={renderRow} />
          ) : (
            <tbody>
              {shown.map((row) => renderRow(row))}
              {matching.length === 0 && (
                <tr>
                  <td colSpan={columns.length}>
                    {rows.length === 0 ? (
                      (empty ?? <Blankslate icon={TableIcon} heading={inRepo('No Rows Yet', repo)} />)
                    ) : (
                      <Blankslate
                        icon={FilterIcon}
                        heading="No Matching Rows"
                        description={`Filter in force: “${globalFilter}”.`}
                        action={
                          <Button leadingVisual={XIcon} onClick={clearFilter}>
                            Clear filter
                          </Button>
                        }
                      />
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          )}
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
