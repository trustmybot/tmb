// One filter's menu, in the header's Repo menu look: a glass control naming the field and how many of
// its values are chosen in words, opening the values present with how many rows hold each: a wheel picker where one is
// chosen, or a list with a checkbox on every row, with aria-checked, where several are. While the menu is open what is
// chosen is held in it, and closing it applies the choice once; Escape drops it.
import { type ComponentProps, type MouseEvent, type ReactNode, useId, useState } from 'react';
import { ANY_VALUE, anyName, type FacetOption, type FilterField, isNumberField, type ListField, sameValues, valueName } from './facets.ts';
import { FILTER_MENU_WIDTH, IconMenu, IconTrigger, MENU_POPOVER } from './IconMenu.tsx';
import { useMenu } from './useMenu.ts';
import { HoverHighlight, MenuArrow, MenuMark, opensWheel, useOpened, usePopoverPlace, WheelMenu } from '../../ui/index.ts';

const FILTER_TRIGGER =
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

function FilterTrigger({ field, summary, open, ...control }: { field: FilterField; summary: ReturnType<typeof chosenLook>; open: boolean } & ComponentProps<'button'>) {
  const TriggerIcon = field.icon;
  return (
    <button {...control} type="button" data-hover-highlight-host="" className={FILTER_TRIGGER} aria-expanded={open}>
      <TriggerIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
      <span className={`shrink-0 whitespace-nowrap ${summary ? 'text-fg-muted' : ''}`}>{field.label}</span>
      {summary?.mark}
      {summary && <span className="min-w-0 truncate font-semibold">{summary.text}</span>}
      <MenuArrow open={open} />
      <HoverHighlight />
    </button>
  );
}

const buttonName = (field: FilterField, summary: ReturnType<typeof chosenLook>) => (summary ? `${filterName(field)}: ${summary.inFull}` : filterName(field));

export function FilterMenu(props: FilterMenuProps) {
  return opensWheel(props.options, Boolean(props.field.multi)) ? <FilterWheel {...props} /> : <FilterList {...props} />;
}

function FilterWheel({ field, options, chosen, onChange, iconOnly = false, startsOpen, onOpen }: FilterMenuProps) {
  const summary = chosenLook(field, chosen);
  const isMarked = options.some(({ value }) => markOf(field, value) !== null);
  const markFor = (value: string | null) => isMarked && <Mark>{markOf(field, value)}</Mark>;
  const any = { value: ANY_VALUE, name: anyName(field), mark: markFor(null) };
  // A link can choose several values of a field whose menu chooses one.
  const [only, ...others] = chosen;
  const inForce = only === undefined ? any : others.length > 0 ? { value: chosen.join(' '), name: summary!.text, mark: markFor(null) } : { value: only, name: valueName(field, only), mark: markFor(only) };
  return (
    <WheelMenu
      label={field.label}
      name={filterName(field)}
      options={[any, ...options.map(({ value, name, count }) => ({ value, name, count, mark: markFor(value) }))]}
      chosen={inForce}
      onChoose={(value) => onChange(value === ANY_VALUE ? [] : [value])}
      startsOpen={startsOpen}
      onOpen={onOpen}
      attributes={{ 'data-filter-menu': field.key, 'data-tour': `filter-${field.key}` }}
      trigger={(control) =>
        iconOnly ? (
          <IconTrigger {...control} icon={field.icon} name={buttonName(field, summary)} values={summary ? [summary] : []} opens="dialog" />
        ) : (
          <FilterTrigger {...control} field={field} summary={summary} aria-haspopup="dialog" />
        )
      }
    />
  );
}

function FilterList({ field, options, chosen, onChange, iconOnly = false, startsOpen = false, onOpen }: FilterMenuProps) {
  const [held, setHeld] = useState<readonly string[] | null>(null);
  const ticked = held ?? chosen;
  const state = useMenu('menuitemcheckbox', startsOpen, (outcome) => {
    if (outcome === 'kept' && !sameValues(ticked, chosen)) onChange([...ticked]);
    setHeld(null);
  });
  const { open, toggle, root, trigger, menu, onTriggerKey, onMenuKey } = state;
  const left = usePopoverPlace(open && !iconOnly, trigger, () => menu.current);
  const id = useId();
  useOpened(open, onOpen);
  const tick = (value: string) => (e: MouseEvent<HTMLButtonElement>) => {
    // Safari gives a pressed button no focus, and Enter and Escape are heard from the menu's focus.
    e.currentTarget.focus();
    setHeld(ticked.includes(value) ? ticked.filter((v) => v !== value) : [...ticked, value]);
  };
  const summary = chosenLook(field, chosen);
  const isMarked = options.some(({ value }) => markOf(field, value) !== null);
  const choices = (
    <>
      {options.length === 0 && <p className="tmb-menu-note">No values yet</p>}
      {options.map(({ value, name, count }) => {
        const isTicked = ticked.includes(value);
        return (
          <button key={value} type="button" role="menuitemcheckbox" data-hover-highlight-row="" aria-checked={isTicked} title={name} tabIndex={-1} className={`tmb-menu-row whitespace-nowrap ${isTicked ? 'font-semibold' : ''}`} onClick={tick(value)}>
            <MenuMark held={isTicked ? 'all' : 'none'} multi />
            {isMarked && <Mark>{markOf(field, value)}</Mark>}
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {count !== undefined && <span className="tmb-menu-count">{count}</span>}
          </button>
        );
      })}
    </>
  );
  const menuName = filterName(field);
  return (
    <div ref={root} className="relative shrink-0" data-filter-menu={field.key} data-tour={`filter-${field.key}`}>
      {iconOnly ? (
        <IconMenu state={state} icon={field.icon} name={buttonName(field, summary)} menuName={menuName} value={summary} widthCap={FILTER_MENU_WIDTH}>
          {choices}
        </IconMenu>
      ) : (
        <>
          <FilterTrigger ref={trigger} open={open} field={field} summary={summary} aria-haspopup="menu" aria-controls={id} onClick={toggle} onKeyDown={onTriggerKey} />
          <div ref={menu} id={id} role="menu" data-hover-highlight-host="rows" aria-label={menuName} hidden={!open} onKeyDown={onMenuKey} style={{ left }} className={`${MENU_POPOVER} w-max min-w-full ${FILTER_MENU_WIDTH}`}>
            {choices}
            {open && <HoverHighlight />}
          </div>
        </>
      )}
    </div>
  );
}
