// One filter by a wheel picker, or two a reader narrows together, behind one button that names each and says what is
// chosen in words. It opens a popover with a wheel picker per filter, which loops past both ends. Two are dependent
// filters: turning one leaves the other only the values that occur with it, at once. While the popover is open the
// choice is held in it: a click outside, Enter, its own button or the focus leaving it applies the choice in one
// change, and Escape drops it. The popover stands under the button's left edge, or under its right edge when the window
// has no room for that; it is placed as it opens and as the window is resized.
import { CheckIcon, ChevronDownIcon } from '@primer/octicons-react';
import { type CSSProperties, useRef, useState, type KeyboardEvent } from 'react';
import type { Row } from '../../api/index.ts';
import { HoverHighlight, loopRows, useLeaving, useOpened, WheelPicker, WheelPickerWindow } from '../../ui/index.ts';
import { ANY_VALUE, anyName, type ChoiceChange, type FilterChoice, type FilterField, type FieldIcon, type ListField, occurringOptions, sameValues, type SharedMark, type WheelFields } from './facets.ts';
import { chosenLook, FILTER_TRIGGER, filterName, Mark, markOf } from './FilterMenu.tsx';
import { IconTrigger } from './IconMenu.tsx';
import { usePopoverLeft } from './useMenu.ts';

export interface FilterPairMenuProps extends SharedMark {
  fields: WheelFields;
  /** The rows the page's search leaves, and every field that narrows them with what is chosen in each. */
  rows: readonly Row[];
  narrowing: readonly ListField[];
  choice: FilterChoice;
  onApply: (changes: readonly ChoiceChange[]) => void;
  /** Draws the button as this one icon alone, with what is chosen in its place while something is. */
  icon?: FieldIcon;
  startsOpen?: boolean;
  /** Told each time the popover opens. */
  onOpen?: () => void;
}

/** A wheel's turned value, null for any; a field not turned keeps what the address holds. */
type Draft = Record<string, string | null>;

const chosenName = (field: FilterField, chosen: readonly string[]) => chosenLook(field, chosen)?.text ?? anyName(field);

export const wheelsName = ([first, second]: WheelFields) => (second ? `${first.label} and ${second.label.toLowerCase()}` : first.label);

export function FilterPairMenu({ fields, rows, narrowing, choice, onApply, icon, markBoth, startsOpen = false, onOpen }: FilterPairMenuProps) {
  const [open, setOpen] = useState(startsOpen);
  const [draft, setDraft] = useState<Draft>({});
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [first, second] = fields;
  const drafted: FilterChoice = { ...choice, ...Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value === null ? [] : [value]])) };
  const valuesOf = (field: FilterField, from: FilterChoice) => from[field.key] ?? [];
  const names = fields.map(({ label }) => label).join(' · ');
  const isChosen = fields.some((field) => valuesOf(field, choice).length > 0);

  useOpened(open, onOpen);

  const apply = () => {
    const changes = fields.filter((field) => !sameValues(valuesOf(field, drafted), valuesOf(field, choice))).map((field): ChoiceChange => [field, valuesOf(field, drafted)]);
    if (changes.length > 0) onApply(changes);
  };
  const left = usePopoverLeft(open, trigger, () => root.current?.querySelector<HTMLElement>('[role="dialog"]'));
  const close = () => {
    setOpen(false);
    setDraft({});
  };
  const keep = () => {
    apply();
    close();
  };
  useLeaving(open, root, keep);
  const onTriggerKey = (e: KeyboardEvent) => {
    if (open && e.key === 'Escape') {
      e.preventDefault();
      close();
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    setOpen(true);
  };

  const wheelOf = (field: FilterField) => {
    const options = occurringOptions(rows, narrowing, drafted, field);
    const chosen = valuesOf(field, drafted);
    const at = chosen.length === 1 ? 1 + options.findIndex(({ value }) => value === chosen[0]) : 0;
    const markFor = (value: string | null) => field.mark && <Mark>{markOf(field, value)}</Mark>;
    const items = [{ key: ANY_VALUE, label: anyName(field), mark: markFor(null), after: false }, ...options.map(({ value, name }) => ({ key: value, label: name, title: name, mark: markFor(value), after: false }))];
    return { field, items, at, onTurn: (to: number) => setDraft({ ...draft, [field.key]: to === 0 ? null : options[to - 1]!.value }) };
  };
  const wheels = open ? fields.map(wheelOf) : [];
  const rowsAtOpening = useRef<number | null>(null);
  rowsAtOpening.current = open ? (rowsAtOpening.current ?? loopRows(wheels.map(({ items }) => items.length))) : null;
  const rowsShown = rowsAtOpening.current ?? undefined;

  const TriggerIcon = first.icon;
  const dialogName = second ? `Filter by ${wheelsName(fields).toLowerCase()}` : filterName(first);
  const inForce = fields.flatMap((field) => {
    const look = chosenLook(field, valuesOf(field, choice));
    return look ? [{ ...look, said: second ? `${field.label}: ${look.inFull}` : look.inFull }] : [];
  });
  const [firstValue, secondValue] = fields.map((field) => {
    const chosen = valuesOf(field, choice);
    return chosen.length === 1 ? chosen[0] : undefined;
  });
  const sharedMark = firstValue !== undefined && secondValue !== undefined ? markBoth?.(firstValue, secondValue) : undefined;
  const buttonName = [dialogName, inForce.map(({ said }) => said).join(', ')].filter(Boolean).join(second ? '. ' : ': ');
  const draftedWords = fields.map((field) => `${field.label}: ${chosenName(field, valuesOf(field, drafted))}`).join(' · ');
  const toggle = () => (open ? keep() : setOpen(true));
  return (
    <div ref={root} className="tmb-filter-pair relative shrink-0" style={{ '--tmb-filter-pair-left': `${left}px` } as CSSProperties} {...(second ? { 'data-filter-pair': `${first.key}+${second.key}` } : { 'data-filter-menu': first.key })} data-tour={`filter-${first.key}`}>
      {icon ? (
        <IconTrigger ref={trigger} icon={icon} name={buttonName} values={inForce} sharedMark={sharedMark && <Mark>{sharedMark}</Mark>} opens="dialog" open={open} tour={second && `filter-${second.key}`} onClick={toggle} onKeyDown={onTriggerKey} />
      ) : (
        <button
          ref={trigger}
          type="button"
          data-hover-highlight-host=""
          className={FILTER_TRIGGER}
          data-tour={second && `filter-${second.key}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={toggle}
          onKeyDown={onTriggerKey}
        >
          <TriggerIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
          <span className={`shrink-0 whitespace-nowrap ${isChosen ? 'text-fg-muted' : ''}`}>{names}</span>
          {isChosen && <span className="min-w-0 truncate font-semibold">{fields.map((field) => chosenName(field, valuesOf(field, choice))).join(' · ')}</span>}
          <ChevronDownIcon size={14} aria-hidden="true" className={`shrink-0 text-fg-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
          <HoverHighlight />
        </button>
      )}
      {open && (
        <WheelPickerWindow
          name={dialogName}
          rows={rowsShown}
          staysOnPress
          onEnter={() => {
            keep();
            trigger.current?.focus();
          }}
          onClose={() => {
            close();
            trigger.current?.focus();
          }}
        >
          {fields.map(({ key, label }) => (
            <span key={key} aria-hidden="true" className="tmb-filter-pair-heading">
              {label}
            </span>
          ))}
          {wheels.map(({ field, ...wheel }) => (
            <WheelPicker key={field.key} label={field.label} rows={rowsShown} takesFocus={field === first} {...wheel} />
          ))}
          <div className="tmb-filter-pair-foot">
            <p role="status" data-filter-pair-chosen="" className="flex min-w-0 items-center gap-1.5">
              <CheckIcon size={12} aria-hidden="true" className="shrink-0" />
              <span className="min-w-0 truncate" title={draftedWords}>
                {draftedWords}
              </span>
            </p>
          </div>
        </WheelPickerWindow>
      )}
    </div>
  );
}
