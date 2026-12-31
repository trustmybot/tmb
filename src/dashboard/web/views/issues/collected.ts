// How the changes chosen for the selected issues of the Issues list add up for each issue, what they make of it, and what each is called.
import { alreadyHolds, type BatchChange, type ChosenChange, edited, type IssueChanges, type Row, valuesOf } from '../../api/index.ts';
import { type CollectedChanges, pinWord, rowId } from '../../shared/index.ts';
import { capitalized, words } from './issueWords.ts';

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
export function collect(collected: CollectedChanges<BatchChange>, issues: readonly Row[], change: BatchChange, isPinned: (issue: Row) => boolean): CollectedChanges<BatchChange> {
  const next = new Map(collected);
  for (const issue of issues) {
    const id = rowId(issue);
    const before = next.get(id)?.chosen ?? [];
    const isSameField = (chosen: ChosenChange<BatchChange>) => fieldOf(chosen.change) === fieldOf(change);
    const wanted = change.kind === 'list' ? mergedLists(issue, before.find(isSameField)?.change as ListChange | undefined, change) : change;
    const chosen = before.filter((other) => !isSameField(other));
    if (!alreadyHolds(issue, wanted, isPinned(issue))) chosen.push({ change: wanted, over: issue });
    if (chosen.length === 0) next.delete(id);
    else next.set(id, { row: issue, chosen: chosen.sort((a, b) => FIELDS.indexOf(fieldOf(a.change)) - FIELDS.indexOf(fieldOf(b.change))) });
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

export type SingleField = 'priority' | 'type' | 'milestone' | 'status';

const valueIn = (issue: Row, field: SingleField) => String(issue[field] ?? '');

/** The value an issue has with its changes in place; undefined where the change was chosen over another value than the issue holds now, so that it has to be chosen again. */
export function chosenValue(issue: Row, changes: IssueChanges | undefined, field: SingleField): string | undefined {
  const isOutdated = changes?.chosen.some(({ change, over }) => fieldOf(change) === field && valueIn(over, field) !== valueIn(issue, field));
  return isOutdated ? undefined : valueIn(withChanges(issue, changes), field);
}

/** A change in short words, such as "Low → High", "Pin" or "+area/dashboard". */
function wordsOf({ change, over }: ChosenChange<BatchChange>): string[] {
  if (change.kind === 'pin') return [pinWord(change.pin)];
  if (change.kind === 'list') return [...change.add.map((value) => `+${value}`), ...change.remove.map((value) => `−${value}`)];
  const [field, wanted] = change.kind === 'status' ? (['status', change.status] as const) : ([change.field, change.value] as const);
  const named = (value: string) => (value === '' ? `No ${field}` : field === 'status' ? words(value) : field === 'priority' ? capitalized(value) : value);
  return [`${named(String(over[field] ?? ''))} → ${named(wanted)}`];
}

export const changeWords = ({ chosen }: IssueChanges): string[] => chosen.flatMap(wordsOf);
