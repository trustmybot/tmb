// Pinning and unpinning the selected rows of a list: the two buttons every list has, and the selecting of a list whose rows have no other change.
import { PinIcon, PinSlashIcon } from '@primer/octicons-react';
import { type AnyChange, type PinChange, type PinList, type Row, type RowChanges, useBatch, usePinWrite } from '../../api/index.ts';
import { BAR_BUTTON, BAR_ICON_SIZE, type HeaderButton } from '../filters/index.ts';
import { type PinnedRows, pinnedIn, type PinnedShape, type PinShape } from '../pins.ts';
import { type CollectedChanges, useCollected } from './collected.ts';
import type { Places } from './keptPlaces.ts';
import type { RowParts } from './ListRows.tsx';
import { heldBy, rowId, useSelection } from './selection.ts';
import { type Changing, type Selecting, useSelecting } from './useSelecting.tsx';

export const pinWord = (pin: boolean) => (pin ? 'Pin' : 'Unpin');

/** Whether a row is pinned once its changes are saved. */
export const pinnedAfter = (isPinned: boolean, changes: RowChanges<AnyChange> | undefined): boolean => changes?.chosen.find(({ change }) => change.kind === 'pin')?.change.pin ?? isPinned;

interface PinButtonsProps {
  /** The selected rows. */
  rows: readonly Row[];
  /** Whether a row is pinned once its changes are saved. */
  isPinned: (row: Row) => boolean;
  /** Set while changes are saved. */
  isBusy: boolean;
  choose: (pin: boolean) => void;
}

export function pinButtons({ rows, isPinned, isBusy, choose }: PinButtonsProps): HeaderButton[] {
  const pinned = heldBy(rows, isPinned);
  return [true, false].map((pin) => {
    const name = pinWord(pin);
    const PinLook = pin ? PinIcon : PinSlashIcon;
    const disabled = isBusy || rows.length === 0 || pinned === (pin ? 'all' : 'none');
    const onPress = () => choose(pin);
    return {
      key: name,
      label: name,
      icon: PinLook,
      disabled,
      onPress,
      render: () => (
        <button key={name} type="button" data-hover-highlight-row="" data-header-button={name} className={BAR_BUTTON} aria-label={name} title={name} disabled={disabled} onClick={onPress}>
          <PinLook size={BAR_ICON_SIZE} aria-hidden="true" />
        </button>
      ),
    };
  });
}

/** The changes with `pin` chosen for each of `rows`; a row that already is as wanted drops out. */
function collectPin(collected: CollectedChanges<PinChange>, rows: readonly Row[], pin: boolean, isPinned: (row: Row) => boolean): CollectedChanges<PinChange> {
  const next = new Map(collected);
  for (const row of rows) {
    if (isPinned(row) === pin) next.delete(rowId(row));
    else next.set(rowId(row), { row, chosen: [{ change: { kind: 'pin', pin }, over: row }] });
  }
  return next;
}

/** What lets the rows of `list` be pinned and unpinned together, and nothing else of them changed. */
export function usePinChanging(list: PinList, { refOf }: PinnedShape): Changing<PinChange> {
  const { mutateAsync } = usePinWrite(list);
  return {
    selection: useSelection(),
    collected: useCollected(),
    batch: useBatch(({ change, over }) => mutateAsync({ pin: change.pin, ref: refOf(over) })),
  };
}

interface PinSelectingOptions extends Pick<PinShape, 'canPin'> {
  /** Left out, no row can be selected. */
  changing: Changing<PinChange> | undefined;
  pins: PinnedRows | undefined;
  /** What the list calls one row, such as "task". */
  noun: string;
  places: Places;
  rowOf: (row: Row) => Pick<RowParts, 'name' | 'href'>;
}

/** useSelecting for a list whose rows can only be pinned and unpinned. */
export function usePinSelecting({ pins, canPin = () => true, ...list }: PinSelectingOptions): Selecting {
  const isPinned = pinnedIn(pins);
  return useSelecting({
    ...list,
    wordsOf: ({ chosen }) => chosen.map(({ change }) => pinWord(change.pin)),
    whyNot: (row) => (canPin(row) ? null : `${list.rowOf(row).name} cannot be pinned`),
    buttons: ({ rows, collected, batch, focusWords }) =>
      pinButtons({
        rows,
        isPinned: (row) => pinnedAfter(isPinned(row), collected.changes.get(rowId(row))),
        isBusy: batch.progress !== null,
        choose: (pin) => {
          focusWords();
          collected.update((now) => collectPin(now, rows, pin, isPinned));
        },
      }),
  });
}
