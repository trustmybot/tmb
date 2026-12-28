// A list's own header, one flat bar at the top of its card: the search and the tabs, then a button per filter or pair of filters, Sort and the page's actions.
// With no room for them in one row, the tabs, the search and the actions stand in a row over the filters and Sort.
// While its own width has no room for every filter, those not in force go from the end into one More menu.
// While rows are being selected, buttons that change them stand in place of the filters, Sort and the page's actions.
import { KebabHorizontalIcon, XIcon } from '@primer/octicons-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Row } from '../../api/index.ts';
import { ExpandingSearch, MENU_ITEM } from '../../ui/index.ts';
import { facetOptions, type FieldIcon, type FilterField, type FilterPair, type PairedFields, pairedFields } from './facets.ts';
import { CLEAR_ALL } from './FilterBar.tsx';
import { FilterMenu } from './FilterMenu.tsx';
import { FilterPairMenu, pairName } from './FilterPairMenu.tsx';
import { queryHref } from './hashQuery.ts';
import { type HeaderLayout, headerLayout } from './headerLayout.ts';
import { IconMenu } from './IconMenu.tsx';
import { SortMenu, type SortMenuProps } from './SortMenu.tsx';
import type { ListQuery } from './useListQuery.ts';
import { useMenu } from './useMenu.ts';

/** One button of the bar that may go into More. */
export interface HeaderButton {
  key: string;
  label: string;
  icon: FieldIcon;
  /** The second filter's icon, for a button two filters share. */
  pairIcon?: FieldIcon;
  /** It always stands in the header, as a filter in force does. */
  isKept?: boolean;
  disabled?: boolean;
  /** What choosing it in More does, for one that opens no menu; left out, its menu opens in the bar. */
  onPress?: () => void;
  /** The button, whose root says its key as `data-header-button` or, a filter's, as `data-filter-menu`, or a pair's, as `data-filter-pair`. */
  render: (menu: { startsOpen: boolean; onOpen: () => void }) => ReactNode;
}

/** What the bar holds while rows are being selected. */
export interface HeaderSelecting {
  /** Says how many are selected. */
  words: ReactNode;
  buttons: readonly HeaderButton[];
  cancel: ReactNode;
}

export interface ListHeaderProps {
  list: ListQuery;
  /** The filters, in the order their buttons stand. */
  filters: readonly FilterField[];
  /** The filters that share one button, in the place of whichever of the two stands first. */
  pairs?: readonly FilterPair[];
  /** The rows the search leaves, which the menus count. */
  rows: readonly Row[];
  searchLabel: string;
  searchPlaceholder: string;
  tabs: ReactNode;
  sort: Omit<SortMenuProps, 'onSort'>;
  actions?: ReactNode;
  /** Stands first in the bar: the checkbox that turns on selecting and then selects every row. */
  select?: ReactNode;
  selecting?: HeaderSelecting | null;
}

const widthOf = (el: Element | null | undefined) => Math.ceil(el?.getBoundingClientRect().width ?? 0);

const keyOf = (el: Element) => el.getAttribute('data-filter-menu') ?? el.getAttribute('data-filter-pair') ?? el.getAttribute('data-header-button');

function More({ buttons, menuName, onPick }: { buttons: readonly HeaderButton[]; menuName: string; onPick: (key: string) => void }) {
  const state = useMenu('menuitem');
  const pick = ({ key, onPress }: HeaderButton) => () => {
    state.setOpen(false);
    if (onPress) onPress();
    else onPick(key);
  };
  const hasPair = buttons.some(({ pairIcon }) => pairIcon);
  return (
    <div ref={state.root} className="relative shrink-0" data-more-filters="">
      <IconMenu state={state} icon={KebabHorizontalIcon} name="More" menuName={menuName} disabled={buttons.every(({ disabled }) => disabled)}>
        {buttons.map((button) => (
          <button key={button.key} type="button" role="menuitem" tabIndex={-1} className={`${MENU_ITEM} disabled:cursor-not-allowed disabled:opacity-50`} disabled={button.disabled} onClick={pick(button)}>
            <span aria-hidden="true" className={`inline-flex shrink-0 items-center gap-0.5 text-fg-muted ${hasPair ? 'w-7.5' : ''}`}>
              <button.icon size={14} aria-hidden="true" className="shrink-0" />
              {button.pairIcon && <button.pairIcon size={14} aria-hidden="true" className="shrink-0" />}
            </span>
            <span className="min-w-0 flex-1 truncate">{button.label}</span>
          </button>
        ))}
      </IconMenu>
    </div>
  );
}

/** The filter or other button in use, by its key: it stays in the header from when its menu opens until the focus has left it. */
function useButtonInUse(buttons: { current: HTMLElement | null }) {
  const [inUse, setInUse] = useState<string | null>(null);
  useEffect(() => {
    if (inUse === null) return;
    // Told by the end of a press or a key: were the buttons to move as a press starts, it would end beside its button.
    const release = () => {
      const button = [...(buttons.current?.children ?? [])].find((el) => keyOf(el) === inUse);
      if (!button?.contains(document.activeElement)) setInUse(null);
    };
    document.addEventListener('click', release);
    document.addEventListener('keyup', release);
    return () => {
      document.removeEventListener('click', release);
      document.removeEventListener('keyup', release);
    };
  }, [inUse, buttons]);
  return [inUse, setInUse] as const;
}

export function ListHeader({ list, filters, pairs = [], rows, searchLabel, searchPlaceholder, tabs, sort, actions, select, selecting = null }: ListHeaderProps) {
  const row = useRef<HTMLDivElement>(null);
  const selectBox = useRef<HTMLDivElement>(null);
  const tabsBox = useRef<HTMLDivElement>(null);
  const buttons = useRef<HTMLDivElement>(null);
  const actionsBox = useRef<HTMLDivElement>(null);
  const [inUse, setInUse] = useButtonInUse(buttons);
  const [layout, setLayout] = useState<HeaderLayout>({ compact: false, stacked: false, shown: filters.length });
  const isInForce = ({ key }: FilterField) => (list.choice[key] ?? []).length > 0;
  const menuButton = (field: FilterField): HeaderButton => ({
    key: field.key,
    label: field.label,
    icon: field.icon,
    isKept: isInForce(field),
    render: (menu) => <FilterMenu key={field.key} iconOnly field={field} options={facetOptions(rows, list.narrowing, list.choice, field)} chosen={list.choice[field.key] ?? []} onChange={(values) => list.setValues(field, values)} {...menu} />,
  });
  const pairButton = (fields: PairedFields): HeaderButton => {
    const key = fields.map((field) => field.key).join('+');
    return {
      key,
      label: pairName(fields),
      icon: fields[0].icon,
      pairIcon: fields[1].icon,
      isKept: fields.some(isInForce),
      render: (menu) => <FilterPairMenu key={key} iconOnly fields={fields} rows={rows} narrowing={list.narrowing} choice={list.choice} onApply={list.setChoices} {...menu} />,
    };
  };
  const paired = pairedFields(filters, pairs);
  const filterButtons = filters.flatMap((field) => {
    const pair = paired.find((fields) => fields.includes(field));
    if (!pair) return [menuButton(field)];
    return field === filters.find((other) => pair.includes(other)) ? [pairButton(pair)] : [];
  });
  const offered = selecting?.buttons ?? filterButtons;
  const isKept = (button: HeaderButton) => button.key === inUse || button.isKept === true;
  const loose = offered.filter((button) => !isKept(button));
  const folded = loose.slice(layout.shown);
  /** The last widths read of a button that is one icon alone, and of one that is two: a folded button has none to read. */
  const iconWidths = useRef({ one: 0, two: 0 });

  const fit = () => {
    const header = widthOf(row.current);
    if (header === 0 || !row.current || !buttons.current) return;
    const each = [...buttons.current.children];
    const buttonOf = (key: string) => each.find((el) => keyOf(el) === key);
    const looseWidth = (hasTwo: boolean) => widthOf(loose.filter(({ pairIcon }) => (pairIcon !== undefined) === hasTwo).map(({ key }) => buttonOf(key)).find((el) => el !== undefined));
    const one = looseWidth(false) || widthOf(each.find((el) => el.hasAttribute('data-more-filters'))) || iconWidths.current.one;
    const two = looseWidth(true) || iconWidths.current.two || one;
    iconWidths.current = { one, two };
    const next = headerLayout(
      {
        header,
        gap: parseFloat(getComputedStyle(row.current).columnGap) || 0,
        lead: widthOf(selectBox.current),
        search: widthOf(row.current.querySelector('[role="search"]')),
        tabs: widthOf(tabsBox.current),
        kept: offered.filter(isKept).map(({ key }) => widthOf(buttonOf(key))),
        after: each.filter((el) => el.hasAttribute('data-after-filters')).map(widthOf),
        actions: widthOf(actionsBox.current),
        button: one,
      },
      loose.map(({ pairIcon }) => (pairIcon ? two : one)),
    );
    if (next.compact !== layout.compact || next.stacked !== layout.stacked || next.shown !== layout.shown) setLayout(next);
  };
  const latest = useRef(fit);
  latest.current = fit;
  useLayoutEffect(fit);
  useEffect(() => {
    if (!row.current || typeof ResizeObserver === 'undefined') return;
    // Drawn at once, so that no frame shows the buttons wrapped.
    const resize = new ResizeObserver(() => flushSync(() => latest.current()));
    for (const el of [row.current, ...row.current.children]) resize.observe(el);
    return () => resize.disconnect();
  }, []);

  const gap = layout.compact ? 'gap-x-0.5' : 'gap-x-1.5';
  return (
    <header className="rounded-t-card border-b border-(--tmb-line) bg-canvas-muted px-3 py-(--tmb-bar-pad) data-[list-header=compact]:px-2" data-list-header={layout.compact ? 'compact' : ''} data-stacked={layout.stacked ? '' : undefined}>
      <div ref={row} className={`flex flex-wrap items-center gap-y-1 ${gap}`}>
        {select && (
          <div ref={selectBox} className="shrink-0">
            {select}
          </div>
        )}
        <ExpandingSearch label={searchLabel} placeholder={searchPlaceholder} value={list.search} onValueChange={list.setSearch} openWidth="24rem" className={`min-w-0 ${layout.stacked ? 'order-2 data-[open=true]:flex-1 data-[open=true]:basis-40' : ''}`} />
        <div ref={tabsBox} className={`max-w-full ${layout.stacked ? 'order-1' : ''}`}>
          {tabs}
        </div>
        <div ref={buttons} className={`flex max-w-full flex-wrap items-center gap-y-1 ${gap} ${layout.stacked ? 'order-4 basis-full' : 'ml-auto justify-end'}`}>
          {selecting && (
            <div className="shrink-0" data-after-filters="">
              {selecting.words}
            </div>
          )}
          {offered.filter((button) => !folded.includes(button)).map((button) => button.render({ startsOpen: button.key === inUse, onOpen: () => setInUse(button.key) }))}
          {folded.length > 0 && <More buttons={folded} menuName={selecting ? 'More changes' : 'More filters'} onPick={setInUse} />}
          {selecting && (
            <div className="shrink-0" data-after-filters="">
              {selecting.cancel}
            </div>
          )}
          {!selecting && list.active && (
            <a href={queryHref(list.clearChanges)} className={`${CLEAR_ALL} min-h-[28px] min-w-[28px] shrink-0 justify-center whitespace-nowrap`} title="Clear filters" data-after-filters="">
              <XIcon size={layout.compact ? 16 : 12} aria-hidden="true" />
              <span className={layout.compact ? 'sr-only' : undefined}>Clear filters</span>
            </a>
          )}
          {!selecting && (
            <div className="shrink-0" data-after-filters="">
              <SortMenu {...sort} onSort={list.setSort} />
            </div>
          )}
        </div>
        {!selecting && actions && (
          <div ref={actionsBox} className={`flex shrink-0 items-center ${gap} ${layout.stacked ? 'order-3 ml-auto' : ''}`} data-header-actions="">
            {actions}
          </div>
        )}
      </div>
    </header>
  );
}
