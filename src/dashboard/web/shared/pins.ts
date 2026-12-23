import { useMemo } from 'react';
import { type ListPins, type PinList, type PinRef, type Row, usePinWrite } from '../api/index.ts';
import { useRepoRead } from './repo.ts';

/** The pins a DataTable draws: the pinned rows above the list, and a pin button on every row. */
export interface TablePins {
  /** The pinned rows, newest pin first, in the list's own row shape. */
  rows: Row[];
  /** The key a row and its pinned copy share. */
  keyOf: (row: Row) => string;
  /** The row's name, for its pin button's accessible name. */
  nameOf: (row: Row) => string;
  /** Whether a row can be pinned, every row when left out; one that cannot has no pin button. */
  canPin?: (row: Row) => boolean;
  toggle: (row: Row, pinned: boolean) => void;
  busy: boolean;
  /** Why the last pin or unpin was refused, such as a pin past the cap. */
  error: string | null;
}

/** How a list's rows map to their pins. */
export interface PinShape {
  /** What a row's pin names. */
  refOf: (row: Row) => PinRef;
  /** A pinned row as the list shows it, when the list reshapes the rows it reads. */
  rowOf?: (pin: ListPins['pins'][number]) => Row;
  nameOf: (row: Row) => string;
  canPin?: (row: Row) => boolean;
}

const keyOfRef = (ref: PinRef) => `${ref.kind}:${ref.id}`;

/** A list's pins for its DataTable, read for the chosen repo, with the Human's pin and unpin. */
export function useListPins(list: PinList, shape: PinShape): TablePins {
  const read = useRepoRead<ListPins>(`pins/${list}`);
  const write = usePinWrite(list);
  const { refOf, rowOf, nameOf, canPin } = shape;
  const rows = useMemo(() => (read.data?.pins ?? []).map((pin) => (rowOf ? rowOf(pin) : pin.row)), [read.data, rowOf]);
  const { mutate, isPending, error } = write;
  return useMemo(
    () => ({
      rows,
      keyOf: (row: Row) => keyOfRef(refOf(row)),
      nameOf,
      canPin,
      toggle: (row: Row, pinned: boolean) => mutate({ pin: !pinned, ref: refOf(row) }),
      busy: isPending,
      error: error?.message ?? null,
    }),
    [rows, refOf, nameOf, canPin, mutate, isPending, error],
  );
}

/** The rows of `rows` that are not pinned, which a list counts as its results. */
export function unpinned(rows: readonly Row[], pins: TablePins | undefined): Row[] {
  if (pins === undefined) return [...rows];
  const keys = new Set(pins.rows.map(pins.keyOf));
  return rows.filter((row) => !keys.has(pins.keyOf(row)));
}
