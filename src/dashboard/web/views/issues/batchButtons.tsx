// The buttons that change the selected issues, in place of the filters on the Issues list's head and with their icons.
import { IssueOpenedIcon, MilestoneIcon, PeopleIcon, PinIcon, PinSlashIcon, TagIcon } from '@primer/octicons-react';
import { type BatchChange, type Row, valuesOf } from '../../api/index.ts';
import { BAR_BUTTON, type ChangeChoice, ChangeMenu, type HeaderButton, NO_VALUE } from '../../shared/index.ts';
import { assigneeMark, milestoneMark, priorityMark, statusMark, typeMark } from './filterMarks.tsx';
import { PriorityIcon } from './IssueStatusCircle.tsx';
import { capitalized, ISSUE_STATUS_ORDER, PRIORITIES, words } from './issueWords.ts';
import { type OfferedField, useRepoChoices } from './repoChoices.ts';
import { heldBy } from './selection.ts';
import { OTHER_TYPE_ICON } from './TypeIcon.tsx';

/** Every status but Duplicate, which needs the other issue named. */
const SETTABLE_STATUSES = ISSUE_STATUS_ORDER.filter((status) => status !== 'duplicate');
const CLOSING_STATUSES: readonly string[] = ['done', 'not_planned'];

interface Batch {
  issues: readonly Row[];
  isPinned: (issue: Row) => boolean;
  /** Set while a change runs. */
  isBusy: boolean;
  apply: (change: BatchChange) => void;
}

type MenuProps = Pick<Batch, 'issues' | 'apply'> & { buttonKey: string; name: string; icon: HeaderButton['icon']; disabled: boolean; startsOpen: boolean; onOpen: () => void };

const fieldValue = (value: string) => (value === NO_VALUE ? '' : value);

/** A choice of a field that holds one value, with NO_VALUE for none. */
const singleChoice = (issues: readonly Row[], field: 'type' | 'priority' | 'milestone', value: string, name: string, mark: ChangeChoice['mark']): ChangeChoice => ({
  value,
  name,
  mark,
  held: heldBy(issues, (issue) => (valuesOf(issue, field)[0] ?? '') === fieldValue(value)),
});

function StatusMenu({ issues, apply, ...menu }: MenuProps) {
  const markOf = statusMark(issues);
  const choices = SETTABLE_STATUSES.map((status): ChangeChoice => ({ value: status, name: words(status), mark: markOf(status), held: heldBy(issues, (issue) => issue['status'] === status) }));
  return <ChangeMenu {...menu} choices={choices} takes={{ pick: (status) => apply({ kind: 'status', status, state: CLOSING_STATUSES.includes(status) ? 'closed' : 'open' }) }} />;
}

function PriorityMenu({ issues, apply, ...menu }: MenuProps) {
  const choices = [NO_VALUE, ...PRIORITIES].map((value) => singleChoice(issues, 'priority', value, value === NO_VALUE ? 'No priority' : capitalized(value), priorityMark(value)));
  return <ChangeMenu {...menu} choices={choices} takes={{ pick: (value) => apply({ kind: 'value', field: 'priority', value: fieldValue(value) }) }} />;
}

const SINGLE = { type: { none: 'No type', markOf: typeMark }, milestone: { none: 'No milestone', markOf: milestoneMark } };

function OfferedMenu({ field, issues, apply, ...menu }: MenuProps & { field: keyof typeof SINGLE }) {
  const { none, markOf } = SINGLE[field];
  const { choices, problem } = useRepoChoices(field, issues);
  const offered = choices && [{ value: NO_VALUE, name: none }, ...choices].map(({ value, name }) => singleChoice(issues, field, value, name, markOf(value)));
  return <ChangeMenu {...menu} choices={offered} problem={problem} takes={{ pick: (value) => apply({ kind: 'value', field, value: fieldValue(value) }) }} />;
}

function ListMenu({ field, issues, apply, ...menu }: MenuProps & { field: Extract<OfferedField, 'labels' | 'assignees'> }) {
  const { choices, problem } = useRepoChoices(field, issues);
  const choiceOf = (value: string) => ({ value, name: value, mark: field === 'assignees' ? assigneeMark(value) : undefined, held: heldBy(issues, (issue) => valuesOf(issue, field).includes(value)) });
  const others = [...new Set(issues.flatMap((issue) => valuesOf(issue, field)))].filter((value) => !choices?.some((choice) => choice.value === value));
  const offered = choices && [...choices.map((choice): ChangeChoice => ({ ...choiceOf(choice.value), hint: choice.hint })), ...others.map((value): ChangeChoice => ({ ...choiceOf(value), onlyRemoved: true }))];
  const applyWords = `Apply to ${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}`;
  return <ChangeMenu {...menu} choices={offered} problem={problem} takes={{ applyWords, apply: ({ add, remove }) => apply({ kind: 'list', field, add, remove }) }} />;
}

/** The buttons in the order they stand. */
export function batchButtons({ issues, isPinned, isBusy, apply }: Batch): HeaderButton[] {
  const isIdle = isBusy || issues.length === 0;
  const pinned = heldBy(issues, isPinned);
  const menu = (key: string, label: string, icon: HeaderButton['icon'], draw: (props: MenuProps) => ReturnType<HeaderButton['render']>): HeaderButton => ({
    key: `set-${key}`,
    label,
    icon,
    disabled: isIdle,
    render: (opening) => draw({ buttonKey: `set-${key}`, name: label, icon, disabled: isIdle, issues, apply, ...opening }),
  });
  const pin = (name: string, PinLook: typeof PinIcon, pins: boolean, disabled: boolean): HeaderButton => {
    const onPress = () => apply({ kind: 'pin', pin: pins });
    return {
      key: name,
      label: name,
      icon: PinLook,
      disabled,
      onPress,
      render: () => (
        <button key={name} type="button" data-header-button={name} className={BAR_BUTTON} aria-label={name} title={name} disabled={disabled} onClick={onPress}>
          <PinLook size={16} aria-hidden="true" />
        </button>
      ),
    };
  };
  return [
    menu('status', 'Mark as', IssueOpenedIcon, (props) => <StatusMenu key={props.buttonKey} {...props} />),
    menu('priority', 'Set priority', PriorityIcon, (props) => <PriorityMenu key={props.buttonKey} {...props} />),
    menu('type', 'Set type', OTHER_TYPE_ICON, (props) => <OfferedMenu key={props.buttonKey} field="type" {...props} />),
    menu('labels', 'Change labels', TagIcon, (props) => <ListMenu key={props.buttonKey} field="labels" {...props} />),
    menu('milestone', 'Set milestone', MilestoneIcon, (props) => <OfferedMenu key={props.buttonKey} field="milestone" {...props} />),
    menu('assignees', 'Change assignees', PeopleIcon, (props) => <ListMenu key={props.buttonKey} field="assignees" {...props} />),
    pin('Pin', PinIcon, true, isIdle || pinned === 'all'),
    pin('Unpin', PinSlashIcon, false, isIdle || pinned === 'none'),
  ];
}
