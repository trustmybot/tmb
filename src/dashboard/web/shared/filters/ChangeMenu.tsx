// A menu on a list's header that chooses a change for the selected rows, in the look of the filters' menus: a check marks what every row holds, a dash what
// only some hold. One value is taken as it is picked; of a list, values are added and removed, and taken together by the menu's last button.
import { CheckIcon, DashIcon } from '@primer/octicons-react';
import { type ReactNode, useEffect, useState } from 'react';
import { MENU_ITEM } from '../../ui/index.ts';
import type { FieldIcon } from './facets.ts';
import { Mark } from './FilterMenu.tsx';
import { IconMenu } from './IconMenu.tsx';
import { useMenu } from './useMenu.ts';

/** How many of the selected rows hold a value. */
export type ChangeHeld = 'all' | 'some' | 'none';

export interface ChangeChoice {
  value: string;
  name: string;
  mark?: ReactNode;
  /** Shown on hover, such as a label's meaning. */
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
  /** Takes the value picked, or a list's edits, taken by a button with these words. */
  takes: { pick: (value: string) => void } | { applyWords: string; apply: (edits: ListEdits) => void };
}

type Edits = ReadonlyMap<string, 'add' | 'remove'>;

const CHECKED = { all: 'true', some: 'mixed', none: 'false' } as const;

/** What a press makes of a value: added, then removed, then as it was, without a step that would change nothing. */
function nextEdit({ held, onlyRemoved }: ChangeChoice, edit: 'add' | 'remove' | undefined): 'add' | 'remove' | undefined {
  if (edit === 'remove') return undefined;
  if (edit === 'add') return held === 'some' ? 'remove' : undefined;
  return held === 'all' || onlyRemoved ? 'remove' : 'add';
}

export function ChangeMenu({ buttonKey, name, icon, choices, problem, disabled, startsOpen, onOpen, takes }: ChangeMenuProps) {
  const state = useMenu('menuitemcheckbox', startsOpen);
  const { open, close, root, trigger, menu } = state;
  const [edits, setEdits] = useState<Edits>(new Map());
  useEffect(() => {
    if (!open) return;
    setEdits(new Map());
    onOpen();
  }, [open]);
  const isRead = choices !== undefined;
  useEffect(() => {
    // Opened before its choices were read, the menu left the focus on its button.
    if (open && isRead && document.activeElement === trigger.current) menu.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"]')?.focus();
  }, [open, isRead, menu, trigger]);
  const press = (choice: ChangeChoice) => () => {
    if ('pick' in takes) {
      close();
      takes.pick(choice.value);
      return;
    }
    const edit = nextEdit(choice, edits.get(choice.value));
    const others = [...edits].filter(([value]) => value !== choice.value);
    setEdits(new Map(edit === undefined ? others : [...others, [choice.value, edit]]));
  };
  const editedTo = (wanted: 'add' | 'remove') => [...edits].flatMap(([value, edit]) => (edit === wanted ? [value] : []));
  const heldAfter = ({ value, held }: ChangeChoice): ChangeHeld => ({ add: 'all', remove: 'none' } as const)[edits.get(value)!] ?? held;
  const isMarked = choices?.some(({ mark }) => mark !== undefined && mark !== null);
  return (
    <div ref={root} className="relative shrink-0" data-header-button={buttonKey}>
      <IconMenu state={state} icon={icon} name={name} menuName={name} disabled={disabled}>
        {!isRead && <p className="px-2.5 py-1.5 text-[0.8125rem] text-fg-muted">{problem ?? 'Reading the values…'}</p>}
        {choices?.length === 0 && <p className="px-2.5 py-1.5 text-[0.8125rem] text-fg-muted">No values yet</p>}
        {choices?.map((choice) => {
          const held = heldAfter(choice);
          const HeldIcon = held === 'some' ? DashIcon : CheckIcon;
          return (
            // A checkbox also where one value is picked, as a radio cannot say that only some rows hold it.
            <button key={choice.value} type="button" role="menuitemcheckbox" aria-checked={CHECKED[held]} title={choice.hint} tabIndex={-1} className={`${MENU_ITEM} ${held === 'all' ? 'font-semibold' : ''}`} onClick={press(choice)}>
              <HeldIcon size={14} aria-hidden="true" className={`shrink-0 ${held === 'none' ? 'invisible' : ''}`} />
              {isMarked && <Mark>{choice.mark}</Mark>}
              <span className="min-w-0 flex-1 truncate">{choice.name}</span>
            </button>
          );
        })}
        {'apply' in takes && choices !== undefined && choices.length > 0 && (
          <div className="sticky -bottom-1 -mx-1 mt-1 -mb-1 border-t border-(--tmb-line) bg-(--tmb-popover) p-1">
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={edits.size === 0}
              className={`${MENU_ITEM} justify-center font-semibold disabled:cursor-not-allowed disabled:opacity-50`}
              onClick={() => {
                close();
                takes.apply({ add: editedTo('add'), remove: editedTo('remove') });
              }}
            >
              {takes.applyWords}
            </button>
          </div>
        )}
      </IconMenu>
    </div>
  );
}
