// The changes chosen for the selected rows of a list and not saved yet, for each row its own. They live in the page's memory only.
import { useState } from 'react';
import type { AnyChange, RowChanges } from '../../api/index.ts';
import { useUnsavedWork } from '../newBuild.ts';
import { rowId } from './selection.ts';

/** Each changed row's changes, by the row's id. */
export type CollectedChanges<Change extends AnyChange> = ReadonlyMap<string, RowChanges<Change>>;

export interface Collected<Change extends AnyChange> {
  changes: CollectedChanges<Change>;
  update: (next: (now: CollectedChanges<Change>) => CollectedChanges<Change>) => void;
  /** Keeps these changes and no others. */
  keep: (rows: readonly RowChanges<Change>[]) => void;
}

export function useCollected<Change extends AnyChange>(): Collected<Change> {
  const [changes, setChanges] = useState<CollectedChanges<Change>>(new Map());
  useUnsavedWork(changes.size > 0);
  return {
    changes,
    update: setChanges,
    keep: (rows) => setChanges(new Map(rows.map(({ row, chosen }) => [rowId(row), { row, chosen }]))),
  };
}
