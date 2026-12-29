import { useMemo } from 'react';
import { type ListPins, type PinList, type PinRef, type Row, usePinWrite } from '../api/index.ts';
import { useRepoRead } from './repo.ts';

/** The pinned rows a list draws above its own. */
export interface PinnedRows {
  /** The pinned rows, newest pin first, in the list's own row shape. */
  rows: Row[];
  /** The key a row and its pinned copy share. */
  keyOf: (row: Row) => string;
}

/** The pins a DataTable draws: the pinned rows above the list, and a pin button on every row. */
export interface TablePins extends PinnedRows {
  /** The row's name, for its pin button's accessible name. */
  nameOf: (row: Row) => string;
  /** Whether a row can be pinned, every row when left out; one that cannot has no pin button. */
  canPin?: (row: Row) => boolean;
  toggle: (row: Row, pinned: boolean) => void;
  busy: boolean;
  /** Why the last pin or unpin was refused, such as a pin past the cap. */
  error: string | null;
}

/** How a list's rows map to the rows pinned on it. */
export interface PinnedShape {
  /** What a row's pin names. */
  refOf: (row: Row) => PinRef;
  /** A pinned row as the list shows it, when the list reshapes the rows it reads. */
  rowOf?: (pin: ListPins['pins'][number]) => Row;
}

/** How a list's rows map to their pins and pin buttons. */
export interface PinShape extends PinnedShape {
  nameOf: (row: Row) => string;
  canPin?: (row: Row) => boolean;
}

const keyOfRef = (ref: PinRef) => `${ref.kind}:${ref.id}`;

/** A list's pinned rows, read for the chosen repo. */
export function usePinnedRows(list: PinList, { refOf, rowOf }: PinnedShape): PinnedRows {
  const read = useRepoRead<ListPins>(`pins/${list}`);
  return useMemo(() => ({ rows: (read.data?.pins ?? []).map((pin) => (rowOf ? rowOf(pin) : pin.row)), keyOf: (row: Row) => keyOfRef(refOf(row)) }), [read.data, refOf, rowOf]);
}

/** A list's pins for its DataTable, read for the chosen repo, with the user's pin and unpin. */
export function useListPins(list: PinList, shape: PinShape): TablePins {
  const pinned = usePinnedRows(list, shape);
  const write = usePinWrite(list);
  const { refOf, nameOf, canPin } = shape;
  const { mutate, isPending, error } = write;
  return useMemo(
    () => ({
      ...pinned,
      nameOf,
      canPin,
      toggle: (row: Row, pinned: boolean) => mutate({ pin: !pinned, ref: refOf(row) }),
      busy: isPending,
      error: error?.message ?? null,
    }),
    [pinned, refOf, nameOf, canPin, mutate, isPending, error],
  );
}

/** Tells whether a row is pinned. */
export function pinnedIn(pins: PinnedRows | undefined): (row: Row) => boolean {
  const keys = new Set(pins?.rows.map(pins.keyOf));
  return (row) => pins !== undefined && keys.has(pins.keyOf(row));
}

/** The rows of `rows` that are not pinned, which a list counts as its results. */
export function unpinned(rows: readonly Row[], pins: PinnedRows | undefined): Row[] {
  const isPinned = pinnedIn(pins);
  return rows.filter((row) => !isPinned(row));
}
