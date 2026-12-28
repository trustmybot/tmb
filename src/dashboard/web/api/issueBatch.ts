// One change made to several issues: each issue goes through its own page's line of writes, a few at a time, and what became of each is told apart.
import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { conflictsIn, keptIn, refetchRecordReads, type Row, sendRowList, sendRowPin, sendRowValue, type SetValue } from './client.ts';
import { valuesOf } from './issueWrites.ts';

/** What is changed: one value set, some of a list's added and removed with the rest left as each issue has it, or the pin. */
export type BatchChange =
  | { kind: 'value'; field: 'type' | 'priority' | 'milestone'; value: string }
  | { kind: 'status'; state: 'open' | 'closed'; status: string }
  | { kind: 'list'; field: 'labels' | 'assignees'; add: readonly string[]; remove: readonly string[] }
  | { kind: 'pin'; pin: boolean };

export interface BatchFailure {
  issue: Row;
  reason: string;
}

/** What a change came to: how many issues took it, how many keep it until GitHub does, and each that did not take it. */
export interface BatchResult {
  change: BatchChange;
  changed: number;
  waiting: number;
  failed: BatchFailure[];
}

export interface BatchProgress {
  /** The issue being changed, from 1. */
  at: number;
  total: number;
}

const MOST_AT_ONCE = 4;

/** The list as it is once `add` and `remove` are applied, every other value kept. */
const edited = (held: readonly string[], { add, remove }: { add: readonly string[]; remove: readonly string[] }) => [...held.filter((value) => !remove.includes(value)), ...add.filter((value) => !held.includes(value))];

/** Whether the issue, as the list shows it, already is what `change` makes of it. */
export function alreadyHolds(issue: Row, change: BatchChange, isPinned: boolean): boolean {
  if (change.kind === 'pin') return change.pin === isPinned;
  if (change.kind === 'status') return issue['status'] === change.status;
  const held = valuesOf(issue, change.field);
  if (change.kind === 'value') return (held[0] ?? '') === change.value;
  return change.add.every((value) => held.includes(value)) && !change.remove.some((value) => held.includes(value));
}

/** Sends one issue's part of the change. */
function sendTo(client: QueryClient, issue: Row, change: BatchChange): Promise<unknown> {
  const id = String(issue['id']);
  if (change.kind === 'pin') return sendRowPin(id, change.pin);
  if (change.kind === 'status') return sendRowValue(client, issue, { state: change.state, status: change.status });
  if (change.kind === 'value') return sendRowValue(client, issue, { [change.field]: change.value } as SetValue);
  const shown = valuesOf(issue, change.field);
  return sendRowList(client, id, change.field, { values: edited(shown, change), shown, base: shown, isList: true });
}

/** Whether a change that was not made is kept and goes out by itself: one that waits for the person's answer is not. */
const isKeptToSend = (error: unknown) => conflictsIn(error).length === 0 && keptIn(error).length > 0 && keptIn(error).every(({ state }) => state === 'waiting');

/** Runs `send` for every issue, at most MOST_AT_ONCE at a time; one that fails stops none of the others. */
export async function runBatch(issues: readonly Row[], change: BatchChange, send: (issue: Row) => Promise<unknown>, onProgress: (progress: BatchProgress) => void): Promise<BatchResult> {
  const total = issues.length;
  const failures = new Map<Row, string>();
  let [next, ended, waiting] = [0, 0, 0];
  const tell = () => onProgress({ at: Math.min(ended + 1, total), total });
  const sendNext = async (): Promise<void> => {
    for (let issue = issues[next++]; issue !== undefined; issue = issues[next++]) {
      try {
        await send(issue);
      } catch (error) {
        if (isKeptToSend(error)) waiting += 1;
        else failures.set(issue, error instanceof Error ? error.message : String(error));
      }
      ended += 1;
      tell();
    }
  };
  tell();
  await Promise.all(Array.from({ length: Math.min(MOST_AT_ONCE, total) }, sendNext));
  const failed = issues.flatMap((issue) => (failures.has(issue) ? [{ issue, reason: failures.get(issue)! }] : []));
  return { change, changed: total - waiting - failed.length, waiting, failed };
}

const askBeforeLeaving = (e: Event) => e.preventDefault();

export interface IssueBatch {
  /** Null while no change runs. */
  progress: BatchProgress | null;
  /** What the last change came to, until it is dismissed or another one starts. */
  result: BatchResult | null;
  dismiss: () => void;
  /** Changes those of `issues` that do not hold the change yet, and ends once the record is read again. */
  apply: (issues: readonly Row[], change: BatchChange, isPinned: (issue: Row) => boolean) => Promise<BatchResult>;
}

export function useIssueBatch(): IssueBatch {
  const client = useQueryClient();
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const { mutateAsync, data, reset } = useMutation({
    mutationFn: async ({ issues, change }: { issues: readonly Row[]; change: BatchChange }) => {
      globalThis.addEventListener('beforeunload', askBeforeLeaving);
      try {
        return await runBatch(issues, change, (issue) => sendTo(client, issue, change), setProgress);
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
    apply: (issues, change, isPinned) => mutateAsync({ issues: issues.filter((issue) => !alreadyHolds(issue, change, isPinned(issue))), change }),
  };
}
