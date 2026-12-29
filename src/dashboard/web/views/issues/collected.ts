// The changes chosen for the selected issues of the Issues list and not saved yet, for each issue its own. They live in the page's memory only.
import { useState } from 'react';
import { alreadyHolds, type BatchChange, type ChosenChange, edited, type IssueChanges, type Row, valuesOf } from '../../api/index.ts';
import { capitalized, words } from './issueWords.ts';

export type CollectedChanges = ReadonlyMap<string, IssueChanges>;

const NOTHING_COLLECTED: CollectedChanges = new Map();

/** In the order an issue's changes are sent: a status goes last but the pin, as it may close the issue. */
const FIELDS = ['priority', 'type', 'milestone', 'labels', 'assignees', 'status', 'pin'] as const;

const fieldOf = (change: BatchChange): (typeof FIELDS)[number] => ('field' in change ? change.field : change.kind);

type ListChange = Extract<BatchChange, { kind: 'list' }>;

/** `next` on top of what was chosen for the same list before, less what the issue holds as wanted already. */
function mergedLists(issue: Row, before: ListChange | undefined, next: ListChange): ListChange {
  const held = valuesOf(issue, next.field);
  const both = (earlier: readonly string[] = [], undone: readonly string[], later: readonly string[]) => [...new Set([...earlier.filter((value) => !undone.includes(value)), ...later])];
  return {
    ...next,
    add: both(before?.add, next.remove, next.add).filter((value) => !held.includes(value)),
    remove: both(before?.remove, next.add, next.remove).filter((value) => held.includes(value)),
  };
}

/** The changes with `change` chosen for each of `issues`, as the list shows them now; one that leaves an issue as it is drops out. */
export function collect(collected: CollectedChanges, issues: readonly Row[], change: BatchChange, isPinned: (issue: Row) => boolean): CollectedChanges {
  const next = new Map(collected);
  for (const issue of issues) {
    const id = String(issue['id']);
    const before = next.get(id)?.chosen ?? [];
    const isSameField = (chosen: ChosenChange) => fieldOf(chosen.change) === fieldOf(change);
    const wanted = change.kind === 'list' ? mergedLists(issue, before.find(isSameField)?.change as ListChange | undefined, change) : change;
    const chosen = before.filter((other) => !isSameField(other));
    if (!alreadyHolds(issue, wanted, isPinned(issue))) chosen.push({ change: wanted, over: issue });
    if (chosen.length === 0) next.delete(id);
    else next.set(id, { issue, chosen: chosen.sort((a, b) => FIELDS.indexOf(fieldOf(a.change)) - FIELDS.indexOf(fieldOf(b.change))) });
  }
  return next;
}

function valuesSet(issue: Row, change: BatchChange): Row {
  if (change.kind === 'pin') return {};
  if (change.kind === 'status') return { state: change.state, status: change.status };
  if (change.kind === 'value') return { [change.field]: change.value || null };
  return { [change.field]: edited(valuesOf(issue, change.field), change) };
}

/** The issue with its changes in place. */
export const withChanges = (issue: Row, changes: IssueChanges | undefined): Row => (changes?.chosen ?? []).reduce<Row>((row, { change }) => ({ ...row, ...valuesSet(row, change) }), issue);

/** Whether the issue is pinned once its changes are saved. */
export function pinnedAfter(isPinned: boolean, changes: IssueChanges | undefined): boolean {
  const pin = changes?.chosen.find(({ change }) => change.kind === 'pin')?.change;
  return pin?.kind === 'pin' ? pin.pin : isPinned;
}

/** A change in short words, such as "Low → High", "Pin" or "+area/dashboard". */
function wordsOf({ change, over }: ChosenChange): string[] {
  if (change.kind === 'pin') return [change.pin ? 'Pin' : 'Unpin'];
  if (change.kind === 'list') return [...change.add.map((value) => `+${value}`), ...change.remove.map((value) => `−${value}`)];
  const [field, wanted] = change.kind === 'status' ? (['status', change.status] as const) : ([change.field, change.value] as const);
  const named = (value: string) => (value === '' ? `No ${field}` : field === 'status' ? words(value) : field === 'priority' ? capitalized(value) : value);
  return [`${named(String(over[field] ?? ''))} → ${named(wanted)}`];
}

export const changeWords = ({ chosen }: IssueChanges): string[] => chosen.flatMap(wordsOf);

export interface Collected {
  changes: CollectedChanges;
  choose: (issues: readonly Row[], change: BatchChange, isPinned: (issue: Row) => boolean) => void;
  /** Keeps these changes and no others. */
  keep: (issues: readonly IssueChanges[]) => void;
}

export function useCollected(): Collected {
  const [changes, setChanges] = useState(NOTHING_COLLECTED);
  return {
    changes,
    choose: (issues, change, isPinned) => setChanges((now) => collect(now, issues, change, isPinned)),
    keep: (issues) => setChanges(new Map(issues.map(({ issue, chosen }) => [String(issue['id']), { issue, chosen }]))),
  };
}
