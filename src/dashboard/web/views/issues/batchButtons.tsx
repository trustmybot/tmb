// The buttons that choose changes for the selected issues, in place of the filters on the Issues list's head and with their icons.
import { IssueOpenedIcon, MilestoneIcon, PeopleIcon, TagIcon } from '@primer/octicons-react';
import { type BatchChange, type Row, valuesOf } from '../../api/index.ts';
import { type ChangeChoice, type ChangeHeld, ChangeMenu, type HeaderButton, heldBy, NO_VALUE, pinButtons, pinnedAfter, pinnedIn, type PinnedRows, rowId, type SelectedRows } from '../../shared/index.ts';
import { chosenValue, collect, type SingleField, withChanges } from './collected.ts';
import { assigneeMark, milestoneMark, priorityMark, statusMark, typeMark } from './filterMarks.tsx';
import { PriorityIcon } from './IssueStatusCircle.tsx';
import { capitalized, ISSUE_STATUS_ORDER, PRIORITIES, words } from './issueWords.ts';
import { type OfferedChoice, type OfferedField, useRepoChoices } from './repoChoices.ts';
import { OTHER_TYPE_ICON } from './TypeIcon.tsx';

/** Every status but Duplicate, which needs the other issue named. */
const SETTABLE_STATUSES = ISSUE_STATUS_ORDER.filter((status) => status !== 'duplicate');
const CLOSING_STATUSES: readonly string[] = ['done', 'not_planned'];

type MenuProps = {
  /** The selected issues, with the changes chosen for them in place. */
  issues: readonly Row[];
  /** The same issues as the record holds them. */
  saved: readonly Row[];
  /** How many of the issues have the value, with the changes chosen for them in place. */
  heldIn: (field: SingleField, value: string) => ChangeHeld;
  choose: (change: BatchChange) => void;
  buttonKey: string;
  name: string;
  icon: HeaderButton['icon'];
  disabled: boolean;
  startsOpen: boolean;
  onOpen: () => void;
};

const fieldValue = (value: string) => (value === NO_VALUE ? '' : value);

/** A choice of a field that holds one value, with NO_VALUE for none. */
const singleChoice = (heldIn: MenuProps['heldIn'], field: SingleField, { value, name, hint }: OfferedChoice, mark: ChangeChoice['mark']): ChangeChoice => ({
  value,
  name,
  hint,
  mark,
  held: heldIn(field, fieldValue(value)),
});

/** The value every saved issue holds, so that a change can be taken back to it where nothing offers it. */
function valueOfAll(saved: readonly Row[], field: 'type' | 'milestone' | 'status'): string | undefined {
  const value = saved[0]?.[field];
  return value && heldBy(saved, (issue) => issue[field] === value) === 'all' ? String(value) : undefined;
}

function StatusMenu({ issues: _, heldIn, saved, choose, ...menu }: MenuProps) {
  const markOf = statusMark(saved);
  const choices = [...SETTABLE_STATUSES, ...(valueOfAll(saved, 'status') === 'duplicate' ? ['duplicate'] : [])].map((status): ChangeChoice => singleChoice(heldIn, 'status', { value: status, name: words(status) }, markOf(status)));
  return <ChangeMenu {...menu} choices={choices} takes={{ pick: (status) => choose({ kind: 'status', status, state: CLOSING_STATUSES.includes(status) ? 'closed' : 'open' }) }} />;
}

function PriorityMenu({ issues: _, heldIn, choose, saved: __, ...menu }: MenuProps) {
  const choices = [NO_VALUE, ...PRIORITIES].map((value) => singleChoice(heldIn, 'priority', { value, name: value === NO_VALUE ? 'No priority' : capitalized(value) }, priorityMark(value)));
  return <ChangeMenu {...menu} choices={choices} takes={{ pick: (value) => choose({ kind: 'value', field: 'priority', value: fieldValue(value) }) }} />;
}

const SINGLE = { type: { none: 'No type', markOf: typeMark }, milestone: { none: 'No milestone', markOf: milestoneMark } };

function OfferedMenu({ field, issues, heldIn, saved, choose, ...menu }: MenuProps & { field: keyof typeof SINGLE }) {
  const { none, markOf } = SINGLE[field];
  const { choices, problem } = useRepoChoices(field, issues);
  const held = valueOfAll(saved, field);
  const others = held === undefined || choices?.some(({ value }) => value === held) ? [] : [{ value: held, name: held }];
  const offered = choices && [{ value: NO_VALUE, name: none }, ...choices, ...others].map((choice) => singleChoice(heldIn, field, choice, markOf(choice.value)));
  return <ChangeMenu {...menu} choices={offered} problem={problem} takes={{ pick: (value) => choose({ kind: 'value', field, value: fieldValue(value) }) }} />;
}

function ListMenu({ field, issues, heldIn: _, saved, choose, ...menu }: MenuProps & { field: Extract<OfferedField, 'labels' | 'assignees'> }) {
  const { choices, problem } = useRepoChoices(field, issues);
  const choiceOf = (value: string) => ({ value, name: value, mark: field === 'assignees' ? assigneeMark(value) : undefined, held: heldBy(issues, (issue) => valuesOf(issue, field).includes(value)) });
  const others = [...new Set([...saved, ...issues].flatMap((issue) => valuesOf(issue, field)))].filter((value) => !choices?.some((choice) => choice.value === value));
  const offered = choices && [...choices.map((choice): ChangeChoice => ({ ...choiceOf(choice.value), hint: choice.hint })), ...others.map((value): ChangeChoice => ({ ...choiceOf(value), onlyRemoved: heldBy(saved, (issue) => valuesOf(issue, field).includes(value)) !== 'all' }))];
  return <ChangeMenu {...menu} choices={offered} problem={problem} takes={{ apply: ({ add, remove }) => choose({ kind: 'list', field, add, remove }) }} />;
}

/** The buttons in the order they stand. */
export function batchButtons(pins: PinnedRows | undefined, { rows: saved, collected, batch, focusWords }: SelectedRows<BatchChange>): HeaderButton[] {
  const isBusy = batch.progress !== null;
  const isPinned = pinnedIn(pins);
  const changesOf = (issue: Row) => collected.changes.get(rowId(issue));
  const issues = saved.map((issue) => withChanges(issue, changesOf(issue)));
  const heldIn: MenuProps['heldIn'] = (field, value) => heldBy(saved, (issue) => chosenValue(issue, changesOf(issue), field) === value);
  const choose = (change: BatchChange) => collected.update((now) => collect(now, saved, change, isPinned));
  const disabled = isBusy || saved.length === 0;
  const menu = (key: string, label: string, icon: HeaderButton['icon'], draw: (props: MenuProps) => ReturnType<HeaderButton['render']>): HeaderButton => ({
    key: `set-${key}`,
    label,
    icon,
    disabled,
    render: (opening) => draw({ buttonKey: `set-${key}`, name: label, icon, disabled, issues, heldIn, saved, choose, ...opening }),
  });
  return [
    menu('status', 'Mark as', IssueOpenedIcon, (props) => <StatusMenu key={props.buttonKey} {...props} />),
    menu('priority', 'Set priority', PriorityIcon, (props) => <PriorityMenu key={props.buttonKey} {...props} />),
    menu('type', 'Set type', OTHER_TYPE_ICON, (props) => <OfferedMenu key={props.buttonKey} field="type" {...props} />),
    menu('labels', 'Change labels', TagIcon, (props) => <ListMenu key={props.buttonKey} field="labels" {...props} />),
    menu('milestone', 'Set milestone', MilestoneIcon, (props) => <OfferedMenu key={props.buttonKey} field="milestone" {...props} />),
    menu('assignees', 'Change assignees', PeopleIcon, (props) => <ListMenu key={props.buttonKey} field="assignees" {...props} />),
    ...pinButtons({
      rows: saved,
      isPinned: (issue) => pinnedAfter(isPinned(issue), changesOf(issue)),
      isBusy,
      choose: (pin) => {
        focusWords();
        choose({ kind: 'pin', pin });
      },
    }),
  ];
}
