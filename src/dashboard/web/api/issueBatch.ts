// The changes chosen for several issues: each goes through its issue's own page's line of writes.
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { type Batch, type ChosenChange, type PinChange, type RowChanges, useBatch } from './batch.ts';
import type { Row } from '../../answers/index.ts';
import { sendRowList, sendRowPin, sendRowValue, type SetValue } from './client.ts';
import { valuesOf } from './issueWrites.ts';

/** What one choice changes: one value set, some of a list's added and removed with the rest left as each issue has it, or the pin. */
export type BatchChange =
  | { kind: 'value'; field: 'type' | 'priority' | 'milestone'; value: string }
  | { kind: 'status'; state: 'open' | 'closed'; status: string }
  | { kind: 'list'; field: 'labels' | 'assignees'; add: readonly string[]; remove: readonly string[] }
  | PinChange;

/** Every change chosen for one issue. */
export type IssueChanges = RowChanges<BatchChange>;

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
function sendTo(client: QueryClient, { change, over }: ChosenChange<BatchChange>): Promise<unknown> {
  const id = String(over['id']);
  if (change.kind === 'pin') return sendRowPin(id, change.pin);
  if (change.kind === 'status') return sendRowValue(client, over, { state: change.state, status: change.status });
  if (change.kind === 'value') return sendRowValue(client, over, { [change.field]: change.value } as SetValue);
  const shown = valuesOf(over, change.field);
  return sendRowList(client, id, change.field, { values: edited(shown, change), shown, base: shown, isList: true });
}

export function useIssueBatch(): Batch<BatchChange> {
  const client = useQueryClient();
  return useBatch((chosen) => sendTo(client, chosen));
}
