// A menu on a list's header that chooses a change for the selected rows, in the look of the filters' menus. One value among plain
// names is chosen by a wheel picker, which starts on a row that says so where the rows hold different ones. In a list a check marks the value
// every row holds, or a checkbox those of several, and a dash what only some hold. One value is taken as it is picked; of several, values are added and removed, and taken together as the menu closes; Escape drops them.
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { MenuMark, opensWheel, WheelMenu } from '../../ui/index.ts';
import type { FieldIcon } from './facets.ts';
import { Mark } from './FilterMenu.tsx';
import { FILTER_MENU_WIDTH, IconMenu, IconTrigger } from './IconMenu.tsx';
import { useMenu } from './useMenu.ts';

/** How many of the selected rows hold a value. */
export type ChangeHeld = 'all' | 'some' | 'none';

export interface ChangeChoice {
  value: string;
  name: string;
  mark?: ReactNode;
  /** Said under the name, such as a label's meaning; empty for one of a described kind with nothing to say. */
  hint?: string;
  held: ChangeHeld;
  /** It can only be taken off, as one the rows still hold and nothing offers any more. */
  onlyRemoved?: boolean;
}

export interface ListEdits {
  add: string[];
  remove: string[];
}

interface ChangeMenuProps {
  /** The key the header knows the button by. */
  buttonKey: string;
  name: string;
  icon: FieldIcon;
  /** Undefined until they are read. */
  choices: readonly ChangeChoice[] | undefined;
  /** Why they could not be read. */
  problem?: string;
  disabled: boolean;
  startsOpen: boolean;
  onOpen: () => void;
  /** Takes the value picked, or a list's edits, told once as the menu closes when there are any. */
  takes: { pick: (value: string) => void } | { apply: (edits: ListEdits) => void };
}

type Edits = ReadonlyMap<string, 'add' | 'remove'>;

const CHECKED = { all: 'true', some: 'mixed', none: 'false' } as const;

/** What a press makes of a value: added, then removed, then as it was, without a step that would change nothing. */
function nextEdit({ held, onlyRemoved }: ChangeChoice, edit: 'add' | 'remove' | undefined): 'add' | 'remove' | undefined {
  if (edit === 'remove') return undefined;
  if (edit === 'add') return held === 'some' ? 'remove' : undefined;
  return held === 'all' || onlyRemoved ? 'remove' : 'add';
}

const DIFFERENT = { value: '~different', name: 'Different values' };

const READING = 'Reading the values…';

export function ChangeMenu(props: ChangeMenuProps) {
  const { takes, choices, startsOpen, onOpen } = props;
  // Before they are read the choices tell no list from a wheel; a list then takes over an open wheel's popover.
  const isWheelOpen = useRef(false);
  if ('pick' in takes && opensWheel(choices ?? [])) {
    const opened = () => {
      isWheelOpen.current = true;
      onOpen();
    };
    return <ChangeWheel {...props} pick={takes.pick} onOpen={opened} onClose={() => (isWheelOpen.current = false)} />;
  }
  const opened = () => {
    isWheelOpen.current = false;
    onOpen();
  };
  return <ChangeList {...props} startsOpen={startsOpen || isWheelOpen.current} onOpen={opened} />;
}

function ChangeWheel({ buttonKey, name, icon, choices, problem, disabled, startsOpen, onOpen, onClose, pick }: Omit<ChangeMenuProps, 'takes'> & { pick: (value: string) => void; onClose: () => void }) {
  const isMarked = choices?.some(({ mark }) => mark);
  const optionOf = ({ value, name: named, mark }: Pick<ChangeChoice, 'value' | 'name' | 'mark'>) => ({ value, name: named, mark: isMarked && <Mark>{mark}</Mark> });
  return (
    <WheelMenu
      label={name}
      options={choices?.map(optionOf)}
      chosen={optionOf(choices?.find(({ held }) => held === 'all') ?? DIFFERENT)}
      note={problem ?? READING}
      onChoose={pick}
      startsOpen={startsOpen}
      onOpen={onOpen}
      onClose={onClose}
      attributes={{ 'data-header-button': buttonKey }}
      trigger={(control) => <IconTrigger {...control} icon={icon} name={name} values={[]} opens="dialog" disabled={disabled} />}
    />
  );
}

function ChangeList({ buttonKey, name, icon, choices, problem, disabled, startsOpen, onOpen, takes }: ChangeMenuProps) {
  const [edits, setEdits] = useState<Edits>(new Map());
  const editedTo = (wanted: 'add' | 'remove') => [...edits].flatMap(([value, edit]) => (edit === wanted ? [value] : []));
  const closeList = (outcome: 'kept' | 'dropped') => {
    if (outcome === 'kept' && 'apply' in takes && edits.size > 0) takes.apply({ add: editedTo('add'), remove: editedTo('remove') });
    setEdits(new Map());
  };
  const state = useMenu('menuitemcheckbox', startsOpen, 'apply' in takes ? closeList : undefined);
  const { open, close, root, trigger, menu } = state;
  useEffect(() => {
    if (open) onOpen();
  }, [open]);
  const isRead = choices !== undefined;
  useEffect(() => {
    // Opened before its choices were read, the menu left the focus on its button.
    if (open && isRead && document.activeElement === trigger.current) menu.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"]')?.focus();
  }, [open, isRead, menu, trigger]);
  const press = (choice: ChangeChoice) => (e: MouseEvent<HTMLButtonElement>) => {
    if ('pick' in takes) {
      close();
      takes.pick(choice.value);
      return;
    }
    // Safari gives a pressed button no focus, and Enter and Escape are heard from the menu's focus.
    e.currentTarget.focus();
    const edit = nextEdit(choice, edits.get(choice.value));
    const others = [...edits].filter(([value]) => value !== choice.value);
    setEdits(new Map(edit === undefined ? others : [...others, [choice.value, edit]]));
  };
  const heldAfter = ({ value, held }: ChangeChoice): ChangeHeld => ({ add: 'all', remove: 'none' } as const)[edits.get(value)!] ?? held;
  const isMarked = choices?.some(({ mark }) => mark !== undefined && mark !== null);
  return (
    <div ref={root} className="relative shrink-0" data-header-button={buttonKey}>
      <IconMenu state={state} icon={icon} name={name} menuName={name} disabled={disabled} widthCap={choices?.some(({ hint }) => hint) ? FILTER_MENU_WIDTH : undefined}>
        {!isRead && <p className="tmb-menu-note">{problem ?? READING}</p>}
        {choices?.length === 0 && <p className="tmb-menu-note">No values yet</p>}
        {choices?.map((choice) => {
          const held = heldAfter(choice);
          return (
            // A checkbox also where one value is picked, as a radio cannot say that only some rows hold it.
            <button key={choice.value} type="button" role="menuitemcheckbox" data-hover-highlight-row="" aria-checked={CHECKED[held]} tabIndex={-1} className={`tmb-menu-row whitespace-nowrap ${held === 'all' ? 'font-semibold' : ''}`} onClick={press(choice)}>
              <MenuMark held={held} multi={'apply' in takes} />
              {isMarked && <Mark>{choice.mark}</Mark>}
              <span className="min-w-0 flex-1">
                <span className="block truncate" title={choice.name}>
                  {choice.name}
                </span>
                {choice.hint && <span className="tmb-menu-hint whitespace-normal">{choice.hint}</span>}
              </span>
            </button>
          );
        })}
      </IconMenu>
    </div>
  );
}
