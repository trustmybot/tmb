// Two filters a reader narrows together, behind one button that names both and says what is chosen in words.
// It opens a popover with a wheel picker per filter. The two are dependent filters: turning one leaves the
// other only the values that occur with it, at once. The choice is applied in one change once the wheel pickers
// have rested for the calendar's settle time, with the popover still open, or as the popover closes before that:
// by a click outside, Escape, Enter or its own button. The popover stands under the button's left edge, or under
// its right edge when the window has no room for that; it is placed as it opens and as the window is resized.
import { CheckIcon, ChevronDownIcon } from '@primer/octicons-react';
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Row } from '../../api/index.ts';
import { popoverLeft, SETTLE_MS, WheelPicker, WheelPickerWindow } from '../../ui/index.ts';
import { ANY_VALUE, type ChoiceChange, type FilterChoice, type FilterField, type ListField, occurringOptions, valueName } from './facets.ts';
import { FILTER_TRIGGER } from './FilterMenu.tsx';

export interface FilterPairMenuProps {
  fields: readonly [FilterField, FilterField];
  /** The rows the page's search leaves, and every field that narrows them with what is chosen in each. */
  rows: readonly Row[];
  narrowing: readonly ListField[];
  choice: FilterChoice;
  onApply: (changes: readonly ChoiceChange[]) => void;
}

/** A wheel's turned value, null for any; a field not turned keeps what the address holds. */
type Draft = Record<string, string | null>;

const anyName = (field: FilterField) => `Any ${field.label.toLowerCase()}`;

const chosenName = (field: FilterField, chosen: readonly string[]) => (chosen.length === 0 ? anyName(field) : chosen.length === 1 ? valueName(field, chosen[0]!) : `${chosen.length} chosen`);

const sameValues = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v) => b.includes(v));

export function FilterPairMenu({ fields, rows, narrowing, choice, onApply }: FilterPairMenuProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>({});
  const [left, setLeft] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [first, second] = fields;
  const drafted: FilterChoice = { ...choice, ...Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value === null ? [] : [value]])) };
  const valuesOf = (field: FilterField, from: FilterChoice) => from[field.key] ?? [];
  const names = fields.map(({ label }) => label).join(' · ');
  const isChosen = fields.some((field) => valuesOf(field, choice).length > 0);

  const rest = useRef(() => {});
  rest.current = () => {
    const changes = fields.filter((field) => !sameValues(valuesOf(field, drafted), valuesOf(field, choice))).map((field): ChoiceChange => [field, valuesOf(field, drafted)]);
    if (changes.length > 0) onApply(changes);
  };
  useEffect(() => {
    const settle = setTimeout(() => rest.current(), SETTLE_MS);
    return () => clearTimeout(settle);
  }, [draft]);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const popover = root.current?.querySelector<HTMLElement>('[role="dialog"]');
      if (popover && trigger.current) setLeft(popoverLeft(trigger.current.getBoundingClientRect(), popover.offsetWidth, window.innerWidth));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);
  const close = (returnFocus: boolean) => {
    rest.current();
    setOpen(false);
    setDraft({});
    if (returnFocus) trigger.current?.focus();
  };
  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    setOpen(true);
  };

  const wheel = (field: FilterField, takesFocus: boolean) => {
    const options = occurringOptions(rows, narrowing, drafted, field);
    const chosen = valuesOf(field, drafted);
    const at = chosen.length === 1 ? 1 + options.findIndex(({ value }) => value === chosen[0]) : 0;
    const items = [{ key: ANY_VALUE, label: anyName(field), after: false }, ...options.map(({ value, name }) => ({ key: value, label: name, title: name, after: false }))];
    return <WheelPicker key={field.key} label={field.label} takesFocus={takesFocus} items={items} at={at} onTurn={(to) => setDraft({ ...draft, [field.key]: to === 0 ? null : options[to - 1]!.value })} />;
  };

  const TriggerIcon = first.icon;
  return (
    <div ref={root} className="tmb-filter-pair relative shrink-0" style={{ '--tmb-filter-pair-left': `${left}px` } as CSSProperties} data-filter-pair={`${first.key}+${second.key}`} data-tour={`filter-${first.key}`}>
      <button
        ref={trigger}
        type="button"
        className={FILTER_TRIGGER}
        data-tour={`filter-${second.key}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={onTriggerKey}
      >
        <TriggerIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
        <span className={`shrink-0 whitespace-nowrap ${isChosen ? 'text-fg-muted' : ''}`}>{names}</span>
        {isChosen && <span className="min-w-0 truncate font-semibold">{fields.map((field) => chosenName(field, valuesOf(field, choice))).join(' · ')}</span>}
        <ChevronDownIcon size={14} aria-hidden="true" className={`shrink-0 text-fg-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <WheelPickerWindow name={`Filter by ${first.label.toLowerCase()} and ${second.label.toLowerCase()}`} onEnter={() => close(true)} onClose={close}>
          {fields.map(({ key, label }) => (
            <span key={key} aria-hidden="true" className="tmb-filter-pair-heading">
              {label}
            </span>
          ))}
          {wheel(first, true)}
          {wheel(second, false)}
          <div className="tmb-filter-pair-foot">
            <p role="status" data-filter-pair-chosen="" className="flex min-w-0 items-center gap-1.5">
              <CheckIcon size={12} aria-hidden="true" className="shrink-0" />
              <span className="min-w-0 truncate">{fields.map((field) => `${field.label}: ${chosenName(field, valuesOf(field, drafted))}`).join(' · ')}</span>
            </p>
          </div>
        </WheelPickerWindow>
      )}
    </div>
  );
}
