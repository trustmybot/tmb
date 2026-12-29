// One number filter in a list's header: an icon alone, with its value in words beside it while in force, which opens a
// popover with the labelled box. The text typed is held until the popover closes; Escape drops it. A text it cannot use
// stays on the button, with its icon and why it filters nothing in the button's name.
import { AlertIcon } from '@primer/octicons-react';
import { useState } from 'react';
import { useOpened } from '../../ui/index.ts';
import { type NumberField, numberRefusal } from './facets.ts';
import { chosenLook, filterName, Mark } from './FilterMenu.tsx';
import { FILTER_MENU_WIDTH, IconMenu } from './IconMenu.tsx';
import { NumberFilter } from './NumberFilter.tsx';
import { useMenu } from './useMenu.ts';

export interface NumberMenuProps {
  field: NumberField;
  /** The text the address holds, refused or not, and the number it stands for. */
  text: string;
  chosen: readonly string[];
  /** Told once as the popover closes, when the text has changed. */
  onChange: (text: string) => void;
  startsOpen?: boolean;
  onOpen?: () => void;
}

export function NumberMenu({ field, text, chosen, onChange, startsOpen = false, onOpen }: NumberMenuProps) {
  const [held, setHeld] = useState<string | null>(null);
  const state = useMenu('textbox', startsOpen, (outcome) => {
    if (outcome === 'kept' && held !== null && held !== text) onChange(held);
    setHeld(null);
  });
  useOpened(state.open, onOpen);
  const name = filterName(field);
  const refusal = numberRefusal(text);
  const refused = refusal === null ? null : { text, inFull: `${text}. ${refusal}`, mark: <Mark><AlertIcon size={14} /></Mark> };
  const value = refused ?? chosenLook(field, chosen);
  return (
    <div ref={state.root} className="relative shrink-0" data-filter-menu={field.key} data-tour={`filter-${field.key}`}>
      <IconMenu state={state} icon={field.icon} name={value ? `${name}: ${value.inFull}` : name} menuName={name} opens="dialog" value={value} widthCap={FILTER_MENU_WIDTH}>
        <NumberFilter field={field} text={held ?? text} onTextChange={setHeld} />
      </IconMenu>
    </div>
  );
}
