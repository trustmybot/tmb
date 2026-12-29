// One filter's menu, in the header's Repo menu look: a glass control naming the field and how many of
// its values are chosen in words, opening the values present with how many rows hold each. A chosen
// value is marked by a check and aria-checked, never by colour alone. While the menu is open what is
// ticked is held in it, and closing it applies the choice once; Escape drops it.
import { CheckIcon, ChevronDownIcon } from '@primer/octicons-react';
import { type MouseEvent, type ReactNode, useId, useState } from 'react';
import { anyName, type FacetOption, type FilterField, isNumberField, type ListField, sameValues, valueName } from './facets.ts';
import { FILTER_MENU_WIDTH, IconMenu, MENU_POPOVER } from './IconMenu.tsx';
import { useMenu, usePopoverLeft } from './useMenu.ts';
import { HoverHighlight, MENU_ITEM, useOpened } from '../../ui/index.ts';

export const FILTER_TRIGGER =
  'tmb-control flex h-(--tmb-ctl-h) max-w-[16rem] items-center gap-2 px-3 text-[0.8125rem] text-fg transition-colors hover:border-(--tmb-line-strong) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:border-(--tmb-line-strong)';

export interface FilterMenuProps {
  field: FilterField;
  options: FacetOption[];
  chosen: readonly string[];
  /** Told once as the menu closes, when what is chosen has changed. */
  onChange: (values: string[]) => void;
  /** Draws the button as the field's icon alone, with what is chosen beside it only while something is. */
  iconOnly?: boolean;
  startsOpen?: boolean;
  /** Told each time the menu opens. */
  onOpen?: () => void;
}

export const filterName = (field: Pick<ListField, 'label'>) => `Filter by ${field.label.toLowerCase()}`;

/** Room for a value's mark, empty for a value with none so that the names line up. The name beside it says it. */
export const Mark = ({ children }: { children?: ReactNode }) => (
  <span aria-hidden="true" data-filter-mark="" className="inline-flex w-5 shrink-0 items-center justify-center text-fg-muted">
    {children}
  </span>
);

/** What the rows draw for a value, null for a value with none and for any. */
export const markOf = (field: FilterField, value: string | null): ReactNode => (value === null ? null : (field.mark?.(value) ?? null));

/** What a filter's button says of the values chosen, `inFull` naming each of several; null while none is. */
export function chosenLook(field: ListField, chosen: readonly string[]): { text: string; inFull: string; mark: ReactNode } | null {
  const [first, ...others] = chosen;
  if (first === undefined) return null;
  if (others.length > 0) {
    const text = `${chosen.length} chosen`;
    return { text, inFull: `${text} (${chosen.map((v) => valueName(field, v)).join(', ')})`, mark: null };
  }
  const mark = isNumberField(field) ? null : markOf(field, first);
  return { text: valueName(field, first), inFull: valueName(field, first), mark: mark !== null && <Mark>{mark}</Mark> };
}

export function FilterMenu({ field, options, chosen, onChange, iconOnly = false, startsOpen = false, onOpen }: FilterMenuProps) {
  const role = field.multi ? 'menuitemcheckbox' : 'menuitemradio';
  const [held, setHeld] = useState<readonly string[] | null>(null);
  const ticked = held ?? chosen;
  const apply = (values: readonly string[]) => {
    if (!sameValues(values, chosen)) onChange([...values]);
  };
  const state = useMenu(role, startsOpen, (outcome) => {
    if (outcome === 'kept') apply(ticked);
    setHeld(null);
  });
  const { open, toggle, close, root, trigger, menu, onTriggerKey, onMenuKey } = state;
  const left = usePopoverLeft(open && !iconOnly, trigger, () => menu.current);
  const id = useId();
  useOpened(open, onOpen);
  const pick = (value: string | null) => (e: MouseEvent<HTMLButtonElement>) => {
    if (field.multi && value !== null) {
      // Safari gives a pressed button no focus, and Enter and Escape are heard from the menu's focus.
      e.currentTarget.focus();
      setHeld(ticked.includes(value) ? ticked.filter((v) => v !== value) : [...ticked, value]);
      return;
    }
    close();
    apply(value === null ? [] : [value]);
  };
  const summary = chosenLook(field, chosen);
  const entries: Array<{ key: string; name: string; value: string | null; count?: number; checked: boolean }> = [
    ...(field.multi ? [] : [{ key: '', name: anyName(field), value: null, checked: ticked.length === 0 }]),
    ...options.map((o) => ({ key: o.value, name: o.name, value: o.value, count: o.count, checked: ticked.includes(o.value) })),
  ];
  const isMarked = entries.some((e) => markOf(field, e.value) !== null);
  const choices = (
    <>
      {entries.length === (field.multi ? 0 : 1) && <p className="px-2.5 py-1.5 text-[0.8125rem] text-fg-muted">No values yet</p>}
      {entries.map((e) => (
        <button key={e.key} type="button" role={role} data-hover-highlight-row="" aria-checked={e.checked} title={e.value === null ? undefined : e.name} tabIndex={-1} className={`${MENU_ITEM} ${e.checked ? 'font-semibold' : ''}`} onClick={pick(e.value)}>
          <CheckIcon size={14} aria-hidden="true" className={`shrink-0 ${e.checked ? '' : 'invisible'}`} />
          {isMarked && <Mark>{markOf(field, e.value)}</Mark>}
          <span className="min-w-0 flex-1 truncate">{e.name}</span>
          {e.count !== undefined && <span className="pl-3 text-xs font-normal text-fg-muted tabular-nums">{e.count}</span>}
        </button>
      ))}
    </>
  );
  const menuName = filterName(field);
  const TriggerIcon = field.icon;
  return (
    <div ref={root} className="relative shrink-0" data-filter-menu={field.key} data-tour={`filter-${field.key}`}>
      {iconOnly ? (
        <IconMenu state={state} icon={field.icon} name={summary ? `${menuName}: ${summary.inFull}` : menuName} menuName={menuName} value={summary} widthCap={FILTER_MENU_WIDTH}>
          {choices}
        </IconMenu>
      ) : (
        <>
          <button
            ref={trigger}
            type="button"
            data-hover-highlight-host=""
            className={FILTER_TRIGGER}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={id}
            onClick={toggle}
            onKeyDown={onTriggerKey}
          >
            <TriggerIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
            <span className={`shrink-0 whitespace-nowrap ${summary ? 'text-fg-muted' : ''}`}>{field.label}</span>
            {summary?.mark}
            {summary && <span className="min-w-0 truncate font-semibold">{summary.text}</span>}
            <ChevronDownIcon size={14} aria-hidden="true" className={`shrink-0 text-fg-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
            <HoverHighlight />
          </button>
          <div ref={menu} id={id} role="menu" data-hover-highlight-host="rows" aria-label={menuName} hidden={!open} onKeyDown={onMenuKey} style={{ left }} className={`${MENU_POPOVER} w-max min-w-full ${FILTER_MENU_WIDTH}`}>
            {choices}
            {open && <HoverHighlight />}
          </div>
        </>
      )}
    </div>
  );
}
