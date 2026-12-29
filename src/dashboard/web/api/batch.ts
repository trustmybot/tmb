// The changes chosen for several rows of a list, sent together, a few rows at a time, and what became of each is told apart.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { Row } from '../../answers/index.ts';
import { conflictsIn, isStale, keptIn, refetchRecordReads } from './client.ts';

/** A pin or unpin of one row. */
export interface PinChange {
  kind: 'pin';
  pin: boolean;
}

/** A change of any list: each list has kinds of its own, and every list means the same by a pin. */
export interface AnyChange {
  kind: string;
  pin?: boolean;
}

/** A change chosen for a row, and the row as the list showed it then. */
export interface ChosenChange<Change extends AnyChange> {
  change: Change;
  over: Row;
}

/** Every change chosen for one row. */
export interface RowChanges<Change extends AnyChange> {
  row: Row;
  chosen: readonly ChosenChange<Change>[];
}

/** A row with those of its changes that were not made, and why. */
export interface BatchFailure<Change extends AnyChange> extends RowChanges<Change> {
  reasons: string[];
}

/** What the changes came to: how many rows took all of theirs, how many keep some until GitHub takes them, and each that did not take one. */
export interface BatchResult<Change extends AnyChange> {
  changed: number;
  waiting: number;
  failed: BatchFailure<Change>[];
}

export interface BatchProgress {
  /** The row being changed, from 1. */
  at: number;
  total: number;
}

const MOST_AT_ONCE = 4;

/** Whether a change that was not made is kept and goes out by itself: one that waits for the person's answer is not. */
const isKeptToSend = (error: unknown) => conflictsIn(error).length === 0 && keptIn(error).length > 0 && keptIn(error).every(({ state }) => state === 'waiting');

function reasonOf(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return isStale(error) ? `${reason} Choose the value again to set it over the one held now.` : reason;
}

const pins = ({ chosen }: RowChanges<AnyChange>) => chosen.some(({ change }) => change.kind === 'pin' && change.pin);

/**
 * Runs `send` for every change, a row's own one after the other and at most MOST_AT_ONCE rows at a time; one that fails stops none of the
 * others. The rows to pin go last, once those unpinned have made room under the cap.
 */
export async function runBatch<Change extends AnyChange>(rows: readonly RowChanges<Change>[], send: (chosen: ChosenChange<Change>) => Promise<unknown>, onProgress: (progress: BatchProgress) => void): Promise<BatchResult<Change>> {
  const total = rows.length;
  const failures = new Map<RowChanges<Change>, BatchFailure<Change>>();
  let [ended, waiting] = [0, 0];
  const tell = () => onProgress({ at: Math.min(ended + 1, total), total });
  const sendAll = async (each: RowChanges<Change>): Promise<void> => {
    const refused: ChosenChange<Change>[] = [];
    const reasons = new Set<string>();
    let isKept = false;
    for (const chosen of each.chosen) {
      try {
        await send(chosen);
      } catch (error) {
        if (isKeptToSend(error)) isKept = true;
        else {
          refused.push(chosen);
          reasons.add(reasonOf(error));
        }
      }
    }
    if (refused.length > 0) failures.set(each, { row: each.row, chosen: refused, reasons: [...reasons] });
    else if (isKept) waiting += 1;
    ended += 1;
    tell();
  };
  const sendEvery = async (some: readonly RowChanges<Change>[]) => {
    let next = 0;
    const sendNext = async () => {
      for (let each = some[next++]; each !== undefined; each = some[next++]) await sendAll(each);
    };
    await Promise.all(Array.from({ length: Math.min(MOST_AT_ONCE, some.length) }, sendNext));
  };
  tell();
  await sendEvery(rows.filter((each) => !pins(each)));
  await sendEvery(rows.filter(pins));
  const failed = rows.flatMap((each) => failures.get(each) ?? []);
  return { changed: total - waiting - failed.length, waiting, failed };
}

const askBeforeLeaving = (e: Event) => e.preventDefault();

export interface Batch<Change extends AnyChange> {
  /** Null while no change is sent. */
  progress: BatchProgress | null;
  /** What the last changes came to, until it is dismissed or others are sent. */
  result: BatchResult<Change> | null;
  dismiss: () => void;
  /** Sends every row's changes, and ends once the record is read again. Pressed again meanwhile, it sends nothing more. */
  apply: (rows: readonly RowChanges<Change>[]) => Promise<BatchResult<Change>>;
}

/** The changes of a list's rows, each made by `send`. */
export function useBatch<Change extends AnyChange>(send: (chosen: ChosenChange<Change>) => Promise<unknown>): Batch<Change> {
  const client = useQueryClient();
  const running = useRef<Promise<BatchResult<Change>> | null>(null);
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const { mutateAsync, data, reset } = useMutation({
    mutationFn: async (rows: readonly RowChanges<Change>[]) => {
      globalThis.addEventListener('beforeunload', askBeforeLeaving);
      try {
        return await runBatch(rows, send, setProgress);
      } finally {
        globalThis.removeEventListener('beforeunload', askBeforeLeaving);
        await refetchRecordReads(client);
        setProgress(null);
      }
    },
  });
  return {
    progress,
    result: data ?? null,
    dismiss: reset,
    apply: (rows) => (running.current ??= mutateAsync(rows).finally(() => (running.current = null))),
  };
}
