// Selecting rows from a list's head: the one checkbox that turns it on, the buttons that save and drop the changes chosen, and what stands in place of the filters.
import { CheckIcon, XIcon } from '@primer/octicons-react';
import { type ReactNode, type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import type { AnyChange, Batch, Row, RowChanges } from '../../api/index.ts';
import { HoverHighlight } from '../../ui/index.ts';
import { BAR_BUTTON, BAR_GAP, BAR_GROUP, BAR_ICON_SIZE, type HeaderButton, type HeaderSelecting } from '../filters/index.ts';
import { BatchReport } from './BatchReport.tsx';
import { applyName, selectedWords } from './batchWords.ts';
import type { Collected } from './collected.ts';
import type { Places } from './keptPlaces.ts';
import type { RowParts, RowsSelection } from './ListRows.tsx';
import { SelectBox } from './SelectBox.tsx';
import { heldBy, rowId, type Selection } from './selection.ts';

/** What lets several rows of a list be changed at once. A page holds it above the list, so that it outlasts a read that fails. */
export interface Changing<Change extends AnyChange> {
  selection: Selection;
  collected: Collected<Change>;
  batch: Batch<Change>;
}

/** What takes Escape before the selection does: an open menu or dialog, and the search, which it closes. */
const TAKES_ESCAPE = '[role="menu"]:not([hidden]), [role="dialog"]:not([hidden], [inert])';

const focusBox = (box: RefObject<HTMLElement | null>) => box.current?.querySelector('input')?.focus();

const BOX_AREA = 'flex size-(--tmb-bar-control) cursor-pointer items-center justify-center has-disabled:cursor-not-allowed';

/** Takes the press area's room beside the box out of the head's left padding, so that the box stands over the rows' boxes. */
const BOX_AREA_OFFSET = { marginLeft: `calc((${BAR_ICON_SIZE}px - var(--tmb-bar-control)) / 2)` };

/** Ends selecting and drops every change not saved. */
function leaveSelecting<Change extends AnyChange>({ selection, collected }: Changing<Change>): void {
  collected.keep([]);
  selection.leave();
}

/** Rows that no longer show leave the selection, and Escape ends it with its changes. */
function useSelectionUpkeep<Change extends AnyChange>(changing: Changing<Change> | undefined, showing: readonly Row[], box: RefObject<HTMLElement | null>): void {
  const isOn = changing?.selection.isOn ?? false;
  const ids = showing.map(rowId);
  useLayoutEffect(() => {
    if (changing && isOn) changing.selection.keepShown(ids);
  }, [isOn, ids.join()]);
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Escape' || changing?.batch.progress !== null) return;
    if (document.querySelector(TAKES_ESCAPE) !== null || (e.target as Element).closest?.('[role="search"]')) return;
    leaveSelecting(changing);
    focusBox(box);
  });
  useEffect(() => {
    if (!isOn) return;
    // Before the page's own handlers, so that a menu this Escape closes still counts as open.
    const keyed = (e: KeyboardEvent) => onKey(e);
    document.addEventListener('keydown', keyed, true);
    return () => document.removeEventListener('keydown', keyed, true);
  }, [isOn]);
}

interface SelectRowsProps<Change extends AnyChange> extends Changing<Change> {
  noun: string;
  /** The rows shown that can be selected. */
  showing: readonly Row[];
  box: RefObject<HTMLLabelElement | null>;
}

/** The head's checkbox, with Apply and Cancel while rows are being selected. */
export function SelectRows<Change extends AnyChange>({ noun, showing, box, ...changing }: SelectRowsProps<Change>) {
  const { selection, collected, batch } = changing;
  const { isOn } = selection;
  const isBusy = batch.progress !== null;
  const held = isOn ? heldBy(showing, (row) => selection.ids.has(rowId(row))) : 'none';
  const wasOn = useRef(isOn);
  useLayoutEffect(() => {
    // The button pressed is gone with the mode, and the focus with it.
    if (wasOn.current && !isOn && (document.activeElement ?? document.body) === document.body) focusBox(box);
    wasOn.current = isOn;
  }, [isOn, box]);
  const press = () => {
    if (!isOn) selection.start();
    else selection.set(held === 'all' ? [] : showing.map(rowId));
  };
  const name = applyName(collected.changes.size, noun);
  const cannotApply = isBusy || collected.changes.size === 0;
  const apply = async () => {
    const { failed } = await batch.apply([...collected.changes.values()]);
    if (failed.length === 0) return leaveSelecting(changing);
    collected.keep(failed);
    selection.set(failed.map(({ row }) => rowId(row)));
  };
  return (
    <div className={`flex items-center in-data-[list-header=compact]:pl-1 ${BAR_GAP}`}>
      <label ref={box} data-tour={`select-${noun}s`} className={BOX_AREA} style={BOX_AREA_OFFSET}>
        <SelectBox name={isOn ? `Select all ${noun}s shown` : `Select ${noun}s`} held={held} disabled={isBusy} onPress={press} />
      </label>
      {isOn && (
        <div data-hover-highlight-host="rows" className={BAR_GROUP}>
          <button type="button" data-hover-highlight-row="" className={`${BAR_BUTTON} ${cannotApply ? '' : 'text-fg!'}`} aria-label={name} title={name} aria-disabled={cannotApply || undefined} onClick={() => !cannotApply && void apply()}>
            <CheckIcon size={BAR_ICON_SIZE} aria-hidden="true" />
          </button>
          <button type="button" data-hover-highlight-row="" className={BAR_BUTTON} aria-label="Cancel" title="Cancel" disabled={isBusy} onClick={() => leaveSelecting(changing)}>
            <XIcon size={BAR_ICON_SIZE} aria-hidden="true" />
          </button>
          <HoverHighlight />
        </div>
      )}
    </div>
  );
}

/** The selected rows, for the buttons that choose changes for them. */
export interface SelectedRows<Change extends AnyChange> extends Changing<Change> {
  rows: readonly Row[];
  /** Moves the focus to the words that say how many are selected, for a button that its own press disables. */
  focusWords: () => void;
}

interface SelectingOptions<Change extends AnyChange> {
  /** Left out, no row can be selected. */
  changing: Changing<Change> | undefined;
  /** What the list calls one row, such as "issue"; more take an s. */
  noun: string;
  /** The rows as the list shows them. */
  places: Places;
  rowOf: (row: Row) => Pick<RowParts, 'name' | 'href'>;
  /** The changes chosen for a row, each in short words. */
  wordsOf: (changes: RowChanges<Change>) => readonly string[];
  /** The buttons in place of the filters. */
  buttons: (selected: SelectedRows<Change>) => readonly HeaderButton[];
  /** Why a row cannot be selected, in words; null for one that can. */
  whyNot?: (row: Row) => string | null;
}

/** What selecting puts in a list: `header` goes to its ListHeader, `report` under that, and `selection` to its ListRows. */
export interface Selecting {
  header: { select?: ReactNode; selecting: HeaderSelecting | null };
  report: ReactNode;
  selection: RowsSelection | null;
}

const canAlways = () => null;

export function useSelecting<Change extends AnyChange>({ changing, noun, places, rowOf, wordsOf, buttons, whyNot = canAlways }: SelectingOptions<Change>): Selecting {
  const box = useRef<HTMLLabelElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  const showing = [...places.pinned, ...places.listed].filter((row) => whyNot(row) === null);
  useSelectionUpkeep(changing, showing, box);
  if (!changing) return { header: { selecting: null }, report: null, selection: null };
  const { selection, collected, batch } = changing;
  const { progress } = batch;
  const select = <SelectRows {...changing} noun={noun} showing={showing} box={box} />;
  const report = <BatchReport result={progress === null ? batch.result : null} noun={noun} rowOf={rowOf} onDismiss={batch.dismiss} />;
  if (!selection.isOn) return { header: { select, selecting: null }, report, selection: null };
  const rows = showing.filter((row) => selection.ids.has(rowId(row)));
  return {
    header: {
      select,
      selecting: {
        words: (
          <span ref={words} tabIndex={-1} aria-live="polite" data-selected-count="" className="px-1 text-[0.8125rem] whitespace-nowrap text-fg-muted tabular-nums outline-none">
            {progress === null ? selectedWords(rows.length, collected.changes.size) : `Changing ${progress.at} of ${progress.total}`}
          </span>
        ),
        buttons: buttons({ ...changing, rows, focusWords: () => words.current?.focus() }),
      },
    },
    report,
    selection: {
      ids: selection.ids,
      isBusy: progress !== null,
      press: selection.press,
      whyNot,
      waitingOn: (row) => {
        const changes = collected.changes.get(rowId(row));
        return changes ? wordsOf(changes) : [];
      },
    },
  };
}
