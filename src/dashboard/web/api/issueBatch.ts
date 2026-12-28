// The changes chosen for several issues, sent together: each issue goes through its own page's line of writes, a few at a time, and what became of each is told apart.
import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { conflictsIn, isStale, keptIn, refetchRecordReads, type Row, sendRowList, sendRowPin, sendRowValue, type SetValue } from './client.ts';
import { valuesOf } from './issueWrites.ts';

/** What one choice changes: one value set, some of a list's added and removed with the rest left as each issue has it, or the pin. */
export type BatchChange =
  | { kind: 'value'; field: 'type' | 'priority' | 'milestone'; value: string }
  | { kind: 'status'; state: 'open' | 'closed'; status: string }
  | { kind: 'list'; field: 'labels' | 'assignees'; add: readonly string[]; remove: readonly string[] }
  | { kind: 'pin'; pin: boolean };

/** A change chosen for an issue, and the issue as the list showed it then. */
export interface ChosenChange {
  change: BatchChange;
  over: Row;
}

/** Every change chosen for one issue. */
export interface IssueChanges {
  issue: Row;
  chosen: readonly ChosenChange[];
}

/** An issue with those of its changes that were not made, and why. */
export interface BatchFailure extends IssueChanges {
  reasons: string[];
}

/** What the changes came to: how many issues took all of theirs, how many keep some until GitHub takes them, and each that did not take one. */
export interface BatchResult {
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
export const edited = (held: readonly string[], { add, remove }: { add: readonly string[]; remove: readonly string[] }) => [...held.filter((value) => !remove.includes(value)), ...add.filter((value) => !held.includes(value))];

/** Whether the issue, as the list shows it, already is what `change` makes of it. */
export function alreadyHolds(issue: Row, change: BatchChange, isPinned: boolean): boolean {
  if (change.kind === 'pin') return change.pin === isPinned;
  if (change.kind === 'status') return issue['status'] === change.status;
  const held = valuesOf(issue, change.field);
  if (change.kind === 'value') return (held[0] ?? '') === change.value;
  return change.add.every((value) => held.includes(value)) && !change.remove.some((value) => held.includes(value));
}

/** Sends one change of an issue. */
function sendTo(client: QueryClient, { change, over }: ChosenChange): Promise<unknown> {
  const id = String(over['id']);
  if (change.kind === 'pin') return sendRowPin(id, change.pin);
  if (change.kind === 'status') return sendRowValue(client, over, { state: change.state, status: change.status });
  if (change.kind === 'value') return sendRowValue(client, over, { [change.field]: change.value } as SetValue);
  const shown = valuesOf(over, change.field);
  return sendRowList(client, id, change.field, { values: edited(shown, change), shown, base: shown, isList: true });
}

/** Whether a change that was not made is kept and goes out by itself: one that waits for the person's answer is not. */
const isKeptToSend = (error: unknown) => conflictsIn(error).length === 0 && keptIn(error).length > 0 && keptIn(error).every(({ state }) => state === 'waiting');

function reasonOf(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return isStale(error) ? `${reason} Choose the value again to set it over the one held now.` : reason;
}

const pins = ({ chosen }: IssueChanges) => chosen.some(({ change }) => change.kind === 'pin' && change.pin);

/**
 * Runs `send` for every change, an issue's own one after the other and at most MOST_AT_ONCE issues at a time; one that fails stops none of the
 * others. The issues to pin go last, once those unpinned have made room under the cap.
 */
export async function runBatch(issues: readonly IssueChanges[], send: (chosen: ChosenChange) => Promise<unknown>, onProgress: (progress: BatchProgress) => void): Promise<BatchResult> {
  const total = issues.length;
  const failures = new Map<IssueChanges, BatchFailure>();
  let [ended, waiting] = [0, 0];
  const tell = () => onProgress({ at: Math.min(ended + 1, total), total });
  const sendAll = async (each: IssueChanges): Promise<void> => {
    const refused: ChosenChange[] = [];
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
    if (refused.length > 0) failures.set(each, { issue: each.issue, chosen: refused, reasons: [...reasons] });
    else if (isKept) waiting += 1;
    ended += 1;
    tell();
  };
  const sendEvery = async (some: readonly IssueChanges[]) => {
    let next = 0;
    const sendNext = async () => {
      for (let each = some[next++]; each !== undefined; each = some[next++]) await sendAll(each);
    };
    await Promise.all(Array.from({ length: Math.min(MOST_AT_ONCE, some.length) }, sendNext));
  };
  tell();
  await sendEvery(issues.filter((each) => !pins(each)));
  await sendEvery(issues.filter(pins));
  const failed = issues.flatMap((each) => failures.get(each) ?? []);
  return { changed: total - waiting - failed.length, waiting, failed };
}

const askBeforeLeaving = (e: Event) => e.preventDefault();

export interface IssueBatch {
  /** Null while no change is sent. */
  progress: BatchProgress | null;
  /** What the last changes came to, until it is dismissed or others are sent. */
  result: BatchResult | null;
  dismiss: () => void;
  /** Sends every issue's changes, and ends once the record is read again. Pressed again meanwhile, it sends nothing more. */
  apply: (issues: readonly IssueChanges[]) => Promise<BatchResult>;
}

export function useIssueBatch(): IssueBatch {
  const client = useQueryClient();
  const running = useRef<Promise<BatchResult> | null>(null);
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const { mutateAsync, data, reset } = useMutation({
    mutationFn: async (issues: readonly IssueChanges[]) => {
      globalThis.addEventListener('beforeunload', askBeforeLeaving);
      try {
        return await runBatch(issues, (chosen) => sendTo(client, chosen), setProgress);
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
    apply: (issues) => (running.current ??= mutateAsync(issues).finally(() => (running.current = null))),
  };
}
