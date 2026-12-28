// A list's own header, one flat bar at the top of its card: the search and the tabs, then a button per filter, Sort and the page's actions.
// With no room for them in one row, the tabs, the search and the actions stand in a row over the filters and Sort.
// While its own width has no room for every filter, those not in force go from the end into one More menu.
import { KebabHorizontalIcon, XIcon } from '@primer/octicons-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Row } from '../../api/index.ts';
import { ExpandingSearch, MENU_ITEM } from '../../ui/index.ts';
import { facetOptions, type FilterField } from './facets.ts';
import { CLEAR_ALL } from './FilterBar.tsx';
import { FilterMenu } from './FilterMenu.tsx';
import { queryHref } from './hashQuery.ts';
import { type HeaderLayout, headerLayout } from './headerLayout.ts';
import { IconMenu } from './IconMenu.tsx';
import { SortMenu, type SortMenuProps } from './SortMenu.tsx';
import type { ListQuery } from './useListQuery.ts';
import { useMenu } from './useMenu.ts';

export interface ListHeaderProps {
  list: ListQuery;
  /** The filters, in the order their buttons stand. */
  filters: readonly FilterField[];
  /** The rows the search leaves, which the menus count. */
  rows: readonly Row[];
  searchLabel: string;
  searchPlaceholder: string;
  tabs: ReactNode;
  sort: Omit<SortMenuProps, 'onSort'>;
  actions?: ReactNode;
}

const widthOf = (el: Element | null | undefined) => Math.ceil(el?.getBoundingClientRect().width ?? 0);

function MoreFilters({ fields, onPick }: { fields: readonly FilterField[]; onPick: (key: string) => void }) {
  const state = useMenu('menuitem');
  const pick = (key: string) => () => {
    state.setOpen(false);
    onPick(key);
  };
  return (
    <div ref={state.root} className="relative shrink-0" data-more-filters="">
      <IconMenu state={state} icon={KebabHorizontalIcon} name="More" menuName="More filters">
        {fields.map(({ key, label, icon: FieldIcon }) => (
          <button key={key} type="button" role="menuitem" tabIndex={-1} className={MENU_ITEM} onClick={pick(key)}>
            <FieldIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
            <span className="min-w-0 flex-1 truncate">{label}</span>
          </button>
        ))}
      </IconMenu>
    </div>
  );
}

/** The filter in use, by its key: it stays in the header from when its menu opens until the focus has left it. */
function useFilterInUse(buttons: { current: HTMLElement | null }) {
  const [inUse, setInUse] = useState<string | null>(null);
  useEffect(() => {
    if (inUse === null) return;
    // Told by the end of a press or a key: were the buttons to move as a press starts, it would end beside its button.
    const release = () => {
      const filter = buttons.current?.querySelector(`[data-filter-menu="${inUse}"]`);
      if (!filter?.contains(document.activeElement)) setInUse(null);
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

export function ListHeader({ list, filters, rows, searchLabel, searchPlaceholder, tabs, sort, actions }: ListHeaderProps) {
  const row = useRef<HTMLDivElement>(null);
  const tabsBox = useRef<HTMLDivElement>(null);
  const buttons = useRef<HTMLDivElement>(null);
  const actionsBox = useRef<HTMLDivElement>(null);
  const [inUse, setInUse] = useFilterInUse(buttons);
  const [layout, setLayout] = useState<HeaderLayout>({ compact: false, stacked: false, shown: filters.length });
  const isKept = ({ key }: FilterField) => key === inUse || (list.choice[key] ?? []).length > 0;
  const loose = filters.filter((field) => !isKept(field));
  const folded = loose.slice(layout.shown);

  const fit = () => {
    const header = widthOf(row.current);
    if (header === 0 || !row.current || !buttons.current) return;
    const each = [...buttons.current.children];
    const filterButton = (key: string) => each.find((el) => el.getAttribute('data-filter-menu') === key);
    const iconAlone = loose.map(({ key }) => filterButton(key)).find((el) => el !== undefined) ?? each.find((el) => el.hasAttribute('data-more-filters'));
    const next = headerLayout(
      {
        header,
        gap: parseFloat(getComputedStyle(row.current).columnGap) || 0,
        search: widthOf(row.current.querySelector('[role="search"]')),
        tabs: widthOf(tabsBox.current),
        kept: filters.filter(isKept).map(({ key }) => widthOf(filterButton(key))),
        after: each.filter((el) => el.hasAttribute('data-after-filters')).map(widthOf),
        actions: widthOf(actionsBox.current),
        button: widthOf(iconAlone),
      },
      loose.length,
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
        <ExpandingSearch label={searchLabel} placeholder={searchPlaceholder} value={list.search} onValueChange={list.setSearch} openWidth="24rem" className={`min-w-0 ${layout.stacked ? 'order-2 data-[open=true]:flex-1 data-[open=true]:basis-40' : ''}`} />
        <div ref={tabsBox} className={`max-w-full ${layout.stacked ? 'order-1' : ''}`}>
          {tabs}
        </div>
        <div ref={buttons} className={`flex max-w-full flex-wrap items-center gap-y-1 ${gap} ${layout.stacked ? 'order-4 basis-full' : 'ml-auto justify-end'}`}>
          {filters
            .filter((field) => !folded.includes(field))
            .map((field) => (
              <FilterMenu
                key={field.key}
                iconOnly
                field={field}
                options={facetOptions(rows, list.narrowing, list.choice, field)}
                chosen={list.choice[field.key] ?? []}
                onChange={(values) => list.setValues(field, values)}
                startsOpen={field.key === inUse}
                onOpen={() => setInUse(field.key)}
              />
            ))}
          {folded.length > 0 && <MoreFilters fields={folded} onPick={setInUse} />}
          {list.active && (
            <a href={queryHref(list.clearChanges)} className={`${CLEAR_ALL} min-h-[28px] min-w-[28px] shrink-0 justify-center whitespace-nowrap`} title="Clear filters" data-after-filters="">
              <XIcon size={layout.compact ? 16 : 12} aria-hidden="true" />
              <span className={layout.compact ? 'sr-only' : undefined}>Clear filters</span>
            </a>
          )}
          <div className="shrink-0" data-after-filters="">
            <SortMenu {...sort} onSort={list.setSort} />
          </div>
        </div>
        {actions && (
          <div ref={actionsBox} className={`flex shrink-0 items-center ${gap} ${layout.stacked ? 'order-3 ml-auto' : ''}`} data-header-actions="">
            {actions}
          </div>
        )}
      </div>
    </header>
  );
}
