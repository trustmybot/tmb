import { useMemo } from 'react';
import { type ListPins, type PinList, type PinRef, type Row } from '../api/index.ts';
import { useRepoRead } from './repo.ts';

/** The pinned rows a list draws above its own. */
export interface PinnedRows {
  /** The pinned rows, newest pin first, in the list's own row shape. */
  rows: Row[];
  /** The key a row and its pinned copy share. */
  keyOf: (row: Row) => string;
}

/** How a list's rows map to the rows pinned on it. */
export interface PinnedShape {
  /** What a row's pin names. */
  refOf: (row: Row) => PinRef;
  /** A pinned row as the list shows it, when the list reshapes the rows it reads. */
  rowOf?: (pin: ListPins['pins'][number]) => Row;
}

/** Which of a list's rows can be pinned. */
export interface PinShape {
  /** Every row when left out. */
  canPin?: (row: Row) => boolean;
}

const keyOfRef = (ref: PinRef) => `${ref.kind}:${ref.id}`;

/** A list's pinned rows, read for the chosen repo. */
export function usePinnedRows(list: PinList, { refOf, rowOf }: PinnedShape): PinnedRows {
  const read = useRepoRead<ListPins>(`pins/${list}`);
  return useMemo(() => ({ rows: (read.data?.pins ?? []).map((pin) => (rowOf ? rowOf(pin) : pin.row)), keyOf: (row: Row) => keyOfRef(refOf(row)) }), [read.data, refOf, rowOf]);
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
