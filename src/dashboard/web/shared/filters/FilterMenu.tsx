// One filter's menu, in the header's Repo menu look: a glass control naming the field and how many of
// its values are chosen in words, opening the values present with how many rows hold each. A chosen
// value is marked by a check and aria-checked, never by colour alone.
import { CheckIcon, ChevronDownIcon } from '@primer/octicons-react';
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { type FacetOption, type FilterField, valueName } from './facets.ts';
import { IconMenu, MENU_POPOVER } from './IconMenu.tsx';
import { useMenu } from './useMenu.ts';
import { MENU_ITEM } from '../../ui/index.ts';

export const FILTER_TRIGGER =
  'tmb-control flex h-(--tmb-ctl-h) max-w-[16rem] items-center gap-2 px-3 text-[0.8125rem] text-fg transition-colors hover:border-(--tmb-line-strong) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:border-(--tmb-line-strong)';

export interface FilterMenuProps {
  field: FilterField;
  options: FacetOption[];
  chosen: readonly string[];
  onChange: (values: string[]) => void;
  /** Draws the button as the field's icon alone, with what is chosen beside it only while something is. */
  iconOnly?: boolean;
  startsOpen?: boolean;
  /** Told each time the menu opens. */
  onOpen?: () => void;
}

export const filterName = (field: FilterField) => `Filter by ${field.label.toLowerCase()}`;

/** Room for a value's mark, empty for a value with none so that the names line up. The name beside it says it. */
export const Mark = ({ children }: { children?: ReactNode }) => (
  <span aria-hidden="true" data-filter-mark="" className="inline-flex w-5 shrink-0 items-center justify-center text-fg-muted">
    {children}
  </span>
);

export function FilterMenu({ field, options, chosen, onChange, iconOnly = false, startsOpen = false, onOpen }: FilterMenuProps) {
  const role = field.multi ? 'menuitemcheckbox' : 'menuitemradio';
  const state = useMenu(role, startsOpen);
  const { open, setOpen, close, root, trigger, menu, onTriggerKey, onMenuKey } = state;
  const id = useId();
  const opened = useRef(onOpen);
  opened.current = onOpen;
  useEffect(() => {
    if (open) opened.current?.();
  }, [open]);
  const pick = (value: string | null) => () => {
    if (field.multi && value !== null) {
      onChange(chosen.includes(value) ? chosen.filter((v) => v !== value) : [...chosen, value]);
      return;
    }
    close();
    onChange(value === null ? [] : [value]);
  };
  const summary = chosen.length === 0 ? null : chosen.length === 1 ? valueName(field, chosen[0]!) : `${chosen.length} chosen`;
  const entries: Array<{ key: string; name: string; value: string | null; count?: number; checked: boolean }> = [
    ...(field.multi ? [] : [{ key: '', name: `Any ${field.label.toLowerCase()}`, value: null, checked: chosen.length === 0 }]),
    ...options.map((o) => ({ key: o.value, name: o.name, value: o.value, count: o.count, checked: chosen.includes(o.value) })),
  ];
  const markOf = (value: string | null) => (value === null ? null : (field.mark?.(value) ?? null));
  const isMarked = entries.some((e) => markOf(e.value) !== null);
  const chosenMark = chosen.length === 1 ? markOf(chosen[0]!) : null;
  const summaryMark = chosenMark !== null && <Mark>{chosenMark}</Mark>;
  const choices = (
    <>
      {entries.length === (field.multi ? 0 : 1) && <p className="px-2.5 py-1.5 text-[0.8125rem] text-fg-muted">No values yet</p>}
      {entries.map((e) => (
        <button key={e.key} type="button" role={role} aria-checked={e.checked} tabIndex={-1} className={`${MENU_ITEM} ${e.checked ? 'font-semibold' : ''}`} onClick={pick(e.value)}>
          <CheckIcon size={14} aria-hidden="true" className={`shrink-0 ${e.checked ? '' : 'invisible'}`} />
          {isMarked && <Mark>{markOf(e.value)}</Mark>}
          <span className="min-w-0 flex-1 truncate">{e.name}</span>
          {e.count !== undefined && <span className="pl-3 text-xs font-normal text-fg-muted tabular-nums">{e.count}</span>}
        </button>
      ))}
    </>
  );
  const menuName = filterName(field);
  const TriggerIcon = field.icon;
  const inFull = chosen.length > 1 ? `${summary} (${chosen.map((v) => valueName(field, v)).join(', ')})` : summary;
  return (
    <div ref={root} className="relative shrink-0" data-filter-menu={field.key} data-tour={`filter-${field.key}`}>
      {iconOnly ? (
        <IconMenu state={state} icon={field.icon} name={inFull ? `${menuName}: ${inFull}` : menuName} menuName={menuName} value={summary} mark={summaryMark}>
          {choices}
        </IconMenu>
      ) : (
        <>
          <button
            ref={trigger}
            type="button"
            className={FILTER_TRIGGER}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
            onKeyDown={onTriggerKey}
          >
            <TriggerIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
            <span className={`shrink-0 whitespace-nowrap ${summary ? 'text-fg-muted' : ''}`}>{field.label}</span>
            {summaryMark}
            {summary && <span className="min-w-0 truncate font-semibold">{summary}</span>}
            <ChevronDownIcon size={14} aria-hidden="true" className={`shrink-0 text-fg-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
          </button>
          <div ref={menu} id={id} role="menu" aria-label={menuName} hidden={!open} onKeyDown={onMenuKey} className={`${MENU_POPOVER} left-0 min-w-full`}>
            {choices}
          </div>
        </>
      )}
    </div>
  );
}
