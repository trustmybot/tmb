// A list of work as one card: its head, the pinned rows, then a two-line row for each of the others.
import { PencilIcon, PinFillIcon } from '@primer/octicons-react';
import { Fragment, type KeyboardEvent, type MouseEvent, type ReactNode, useId } from 'react';
import type { Row } from '../../api/index.ts';
import { Box } from '../../ui/index.ts';
import { FOCUS_RING } from '../DataTable.tsx';
import type { Tone } from '../status.ts';
import type { Places } from './keptPlaces.ts';
import { type RowPlace, RowsInView } from './RowsInView.tsx';
import { SelectBox } from './SelectBox.tsx';
import { rowId } from './selection.ts';

/** What a page draws of one row, and what the row opens. */
export interface RowParts {
  /** The icon before the first line, such as the row's status. */
  mark: ReactNode;
  title: ReactNode;
  /** The quieter second line's parts. */
  facts: ReactNode;
  /** What stands at the row's right-hand side; null for nothing. */
  side?: ReactNode;
  /** Set for a side of two parts whose first has no room at the right of a narrow list, and stands there under the facts. */
  isSideParted?: boolean;
  /** The tone of the hover highlight. */
  tone: Tone;
  /** The row in words, for its checkbox and for the report of a change refused. */
  name: string;
  /** The page a press on the row opens; left out for a row with no page of its own. */
  href?: string;
}

/** The rows' checkboxes and unsaved changes, while rows are being selected. */
export interface RowsSelection {
  ids: ReadonlySet<string>;
  /** Set while the changes are saved. */
  isBusy: boolean;
  /** A press on a row, with the id of every row that can be selected in the order shown. */
  press: (id: string, press: { isRange: boolean; shown: readonly string[] }) => void;
  /** Why a row cannot be selected, in words; null for one that can. */
  whyNot: (row: Row) => string | null;
  /** What waits to be saved on a row, in words. */
  waitingOn: (row: Row) => readonly string[];
}

interface ListRowsProps extends Places {
  /** The list's own header, over the rows in the same card. */
  header?: ReactNode;
  rowOf: (row: Row) => RowParts;
  selection?: RowsSelection | null;
  /** Shown in place of the rows when none is left. */
  empty: ReactNode;
}

const NotSaved = ({ changes }: { changes: readonly string[] }) => (
  <span data-row-changes="" title="Not saved yet" className="inline-flex min-w-0 items-center gap-2 font-semibold text-fg">
    <PencilIcon size={14} aria-hidden="true" className="shrink-0" />
    <span className="sr-only">Not saved yet: </span>
    <span className="min-w-0 wrap-anywhere">
      {changes.map((change, i) => (
        <Fragment key={change}>
          {i > 0 && ', '}
          <span data-row-change="">{change}</span>
        </Fragment>
      ))}
    </span>
  </span>
);

/** What makes a whole row open its page, by a click or by Enter or Space while the row itself has the focus. */
const opensOnRow = (open: () => void) => ({
  tabIndex: 0,
  onClick: open,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    open();
  },
});

const PINNED_LABEL = (
  <span className="inline-flex items-center gap-1.5">
    <PinFillIcon size={12} aria-hidden="true" />
    Pinned
  </span>
);

/** What makes a whole row turn its checkbox over, by a click or Space, and select a range with Shift; Enter still opens its page. */
const selectsOnRow = (press: ((isRange: boolean) => void) | undefined, open: (() => void) | undefined) => ({
  tabIndex: 0,
  // Shift and a click would mark the text between the two rows.
  onMouseDown: (e: MouseEvent) => {
    if (e.shiftKey) e.preventDefault();
  },
  onClick: (e: MouseEvent) => press?.(e.shiftKey),
  onKeyDown: (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    if (e.key === ' ') press?.(e.shiftKey);
    else open?.();
  },
});

export function ListRows({ pinned, listed, header, rowOf, selection = null, empty }: ListRowsProps) {
  const pinnedLabel = useId();
  const selectable = selection ? [...pinned, ...listed].filter((row) => selection.whyNot(row) === null).map(rowId) : [];
  const renderRow = (row: Row, isPinned: boolean, place?: RowPlace) => {
    const id = rowId(row);
    const { mark, title, facts, side, isSideParted = false, tone, name, href } = rowOf(row);
    const isSelected = selection?.ids.has(id) ?? false;
    const whyNot = selection?.whyNot(row) ?? null;
    const waiting = selection?.waitingOn(row) ?? [];
    const open = href === undefined ? undefined : () => (window.location.hash = href);
    const press =
      selection && whyNot === null
        ? (isRange: boolean) => {
            if (!selection.isBusy) selection.press(id, { isRange, shown: selectable });
          }
        : undefined;
    const acts = selection ? (press || open) && selectsOnRow(press, open) : open && opensOnRow(open);
    const content = (
      <div className={`min-w-0 space-y-1 ${isSideParted ? '' : 'flex-1'}`}>
        <div data-row-title="" className="text-base leading-6 wrap-anywhere">
          {title}
        </div>
        <div data-row-facts="" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
          {facts}
          {waiting.length > 0 && <NotSaved changes={waiting} />}
        </div>
      </div>
    );
    const isPressable = selection ? press !== undefined : open !== undefined;
    return (
      <li
        key={id}
        data-hover-highlight-row=""
        data-hover-highlight-tone={tone}
        data-pinned-row={isPinned ? '' : undefined}
        data-selected-row={isSelected ? '' : undefined}
        {...place}
        className={`tmb-row-hover flex ${isPressable ? 'cursor-pointer' : ''} items-start gap-2 border-t border-(--tmb-line) px-3 py-2 transition-colors first:border-t-0 ${isSelected ? 'bg-(--control-transparent-bgColor-selected)' : ''} ${FOCUS_RING}`}
        {...acts}
      >
        {selection && (
          <span className="flex h-6 shrink-0 items-center">
            <SelectBox name={whyNot ?? `Select ${name}`} held={isSelected ? 'all' : 'none'} disabled={selection.isBusy || whyNot !== null} />
          </span>
        )}
        {isPinned && <span className="sr-only">Pinned</span>}
        <span className="flex h-6 shrink-0 items-center">{mark}</span>
        {isSideParted ? (
          <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1">
            {content}
            <div data-row-side="" className="contents items-center justify-end gap-1 text-xs *:first:col-start-1 *:first:row-start-2 *:last:col-start-2 *:last:row-start-1 @min-[48rem]:flex @min-[48rem]:items-start @min-[48rem]:gap-x-3">
              {side}
            </div>
          </div>
        ) : (
          <>
            {content}
            {side && (
              <div data-row-side="" className="flex max-w-20 shrink-0 flex-wrap items-center justify-end gap-1 text-xs @min-[40rem]:max-w-none">
                {side}
              </div>
            )}
          </>
        )}
      </li>
    );
  };
  return (
    <Box className="text-sm">
      {header}
      <div className="@container overflow-hidden rounded-b-card">
        {pinned.length > 0 && (
          <>
            <p id={pinnedLabel} className="tmb-pinned-label">
              {PINNED_LABEL}
            </p>
            <ul role="list" aria-labelledby={pinnedLabel} data-pinned-rows="" className="border-b border-(--tmb-line-strong)">
              {pinned.map((row) => renderRow(row, true))}
            </ul>
          </>
        )}
        {listed.length > 0 ? <RowsInView rows={listed} renderRow={(row, place) => renderRow(row, false, place)} /> : empty}
      </div>
    </Box>
  );
}
