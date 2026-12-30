// A list's own header, one flat bar at the top of its card with its controls on glass of one height: the search and the tabs, then a group with a button per filter or pair of filters and Sort, and a group of the page's actions.
// With no room for them in one row, the tabs and the actions stand in a row over the search, the filters and Sort.
// While its own width has no room for every filter, those not in force go from the end into one More menu.
// While rows are being selected, buttons that choose changes for them stand in place of the filters, Sort and the page's actions.
import { CpuIcon, KebabHorizontalIcon, XIcon } from '@primer/octicons-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Row } from '../../api/index.ts';
import { Button, ExpandingSearch, HOVER_HIGHLIGHT_ROW, HoverHighlight, SWALLOWED_CLICK } from '../../ui/index.ts';
import { facetOptions, type FieldIcon, type FilterField, type FilterWheels, isNumberField, type ListField, type NumberField, type SharedMark, valueName, type WheelFields } from './facets.ts';
import { FilterMenu } from './FilterMenu.tsx';
import { FilterPairMenu, wheelsName } from './FilterPairMenu.tsx';
import { queryHref } from './hashQuery.ts';
import { type HeaderLayout, headerLayout } from './headerLayout.ts';
import { BAR_GAP, BAR_GROUP, IconMenu } from './IconMenu.tsx';
import { MODEL_FIELDS } from './modelFilters.ts';
import { MODEL_MENU_KEY, ModelMenu, type ModelMenuProps } from './ModelMenu.tsx';
import { NumberMenu } from './NumberMenu.tsx';
import { SortMenu, type SortMenuProps } from './SortMenu.tsx';
import type { ListQuery } from './useListQuery.ts';
import { useMenu } from './useMenu.ts';

/** One button of the bar that may go into More. */
export interface HeaderButton {
  key: string;
  label: string;
  icon: FieldIcon;
  /** It always stands in the header, as a filter in force does. */
  isKept?: boolean;
  disabled?: boolean;
  /** Why it is disabled, in words: its tooltip in More. */
  disabledReason?: string;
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
}

export interface ListHeaderProps {
  list: ListQuery;
  /** The filters, in the order their buttons stand: a number by its box, a field only a link sets by a button only while in force, and any other by a drop-down list or, named in `wheels`, a wheel picker. */
  filters: readonly ListField[];
  /** Draws the filters on a run's model as the one Model menu, in the place of the first of them. */
  model?: Pick<ModelMenuProps, 'useOptions' | 'disabledReason'>;
  /** The filters chosen by wheel picker, each pair in the place of whichever of its two stands first; the others are drop-down lists. */
  wheels?: readonly FilterWheels[];
  /** The rows the search leaves, which the menus count. */
  rows: readonly Row[];
  searchLabel: string;
  searchPlaceholder: string;
  tabs: ReactNode;
  sort: Omit<SortMenuProps, 'onSort'>;
  actions?: ReactNode;
  /** Stands first in the bar: the checkbox that turns on selecting and then selects every row, with what saves and ends it. */
  select?: ReactNode;
  selecting?: HeaderSelecting | null;
}

const pixels = (length: string) => parseFloat(length) || 0;

const widthOf = (el: Element | null | undefined) => Math.ceil(el?.getBoundingClientRect().width ?? 0);

/** How wide the search's open field grows where it has the room, and the least it keeps in the second row, in rem. */
const OPEN_SEARCH = { most: 24, least: 10 };

/** What the row insets its parts by at each side while the header is not compact, in rem, as its class `px-1` does. */
const WIDE_INSET = 0.25;

/** What an element's own border and padding take of its width. */
function frameOf(el: Element): number {
  const { paddingLeft, paddingRight, borderLeftWidth, borderRightWidth } = getComputedStyle(el);
  return [paddingLeft, paddingRight, borderLeftWidth, borderRightWidth].reduce((sum, side) => sum + pixels(side), 0);
}

/** The tabs' own width, read from what scrolls in them: their glass is cut or stretched with the place each layout gives them. */
function tabsWidth(tabs: Element | null | undefined): number {
  const content = tabs?.firstElementChild?.firstElementChild;
  return tabs && content ? Math.ceil(content.getBoundingClientRect().width + frameOf(tabs)) : 0;
}

const keyOf = (el: Element) => el.getAttribute('data-filter-menu') ?? el.getAttribute('data-filter-pair') ?? el.getAttribute('data-header-button');

function More({ buttons, menuName, onPick }: { buttons: readonly HeaderButton[]; menuName: string; onPick: (key: string) => void }) {
  const state = useMenu('menuitem');
  const pick = ({ key, onPress }: HeaderButton) => () => {
    state.setOpen(false);
    if (onPress) onPress();
    else onPick(key);
  };
  return (
    <div ref={state.root} className="relative shrink-0" data-more-filters="">
      <IconMenu state={state} icon={KebabHorizontalIcon} name="More" menuName={menuName} disabled={buttons.every(({ disabled }) => disabled)}>
        {buttons.map((button) => (
          <button key={button.key} type="button" role="menuitem" data-hover-highlight-row="" tabIndex={-1} title={button.disabledReason} className="tmb-menu-row whitespace-nowrap" disabled={button.disabled} onClick={pick(button)}>
            <button.icon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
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
      // A menu may draw its panel outside its button's place, which the button names.
      const panelId = button?.querySelector('[aria-controls]')?.getAttribute('aria-controls');
      const panel = panelId ? document.getElementById(panelId) : null;
      if (![button, panel].some((part) => part?.contains(document.activeElement))) setInUse(null);
    };
    const ends = ['click', SWALLOWED_CLICK, 'keyup'];
    for (const type of ends) document.addEventListener(type, release);
    return () => {
      for (const type of ends) document.removeEventListener(type, release);
    };
  }, [inUse, buttons]);
  return [inUse, setInUse] as const;
}

export function ListHeader({ list, filters, model, wheels = [], rows, searchLabel, searchPlaceholder, tabs, sort, actions, select, selecting = null }: ListHeaderProps) {
  const row = useRef<HTMLDivElement>(null);
  const selectBox = useRef<HTMLDivElement>(null);
  const tabsBox = useRef<HTMLDivElement>(null);
  const buttons = useRef<HTMLDivElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const actionsBox = useRef<HTMLDivElement>(null);
  const [inUse, setInUse] = useButtonInUse(group);
  const [layout, setLayout] = useState<HeaderLayout>({ compact: false, stacked: false, shown: filters.length });
  const isInForce = ({ key }: ListField) => (list.choice[key] ?? []).length > 0;
  const menuButton = (field: FilterField): HeaderButton => ({
    key: field.key,
    label: field.label,
    icon: field.icon,
    isKept: isInForce(field),
    render: (menu) => <FilterMenu key={field.key} iconOnly field={field} options={facetOptions(rows, list.narrowing, list.choice, field)} chosen={list.choice[field.key] ?? []} onChange={(values) => list.setValues(field, values)} {...menu} />,
  });
  /** Offers what is chosen alone, to untick: only a link sets the field. */
  const linkedButton = (field: FilterField): HeaderButton => {
    const chosen = list.choice[field.key] ?? [];
    return {
      ...menuButton(field),
      render: (menu) => <FilterMenu key={field.key} iconOnly field={{ ...field, multi: 'any' }} options={chosen.map((value) => ({ value, name: valueName(field, value) }))} chosen={chosen} onChange={(values) => list.setValues(field, values)} {...menu} />,
    };
  };
  const numberButton = (field: NumberField): HeaderButton => ({
    key: field.key,
    label: field.label,
    icon: field.icon,
    isKept: list.typed(field) !== '',
    render: (menu) => <NumberMenu key={field.key} field={field} text={list.typed(field)} chosen={list.choice[field.key] ?? []} onChange={(text) => list.setValues(field, text.trim() === '' ? [] : [text])} {...menu} />,
  });
  const modelButton = (props: NonNullable<typeof model>): HeaderButton => ({
    key: MODEL_MENU_KEY,
    label: 'Model',
    icon: CpuIcon,
    isKept: MODEL_FIELDS.some(isInForce),
    disabled: props.disabledReason !== undefined,
    disabledReason: props.disabledReason,
    render: (menu) => <ModelMenu key={MODEL_MENU_KEY} iconOnly filters={list.choice} onApply={list.setChoices} {...props} {...menu} />,
  });
  const isModelField = ({ key }: ListField) => MODEL_FIELDS.some((field) => field.key === key);
  const wheelButton = (fields: WheelFields, icon: FieldIcon, markBoth?: SharedMark['markBoth']): HeaderButton => {
    const key = fields.map((field) => field.key).join('+');
    return {
      key,
      label: wheelsName(fields),
      icon,
      isKept: fields.some(isInForce),
      render: (menu) => <FilterPairMenu key={key} icon={icon} markBoth={markBoth} fields={fields} rows={rows} narrowing={list.narrowing} choice={list.choice} onApply={list.setChoices} {...menu} />,
    };
  };
  const filterButtons = filters.flatMap((field) => {
    if (model && isModelField(field)) return field === filters.find(isModelField) ? [modelButton(model)] : [];
    if (isNumberField(field)) return [numberButton(field)];
    if (field.chipOnly) return isInForce(field) ? [linkedButton(field)] : [];
    const declared = wheels.find(({ keys }) => keys.some((key) => key === field.key));
    if (!declared) return [menuButton(field)];
    const [first, second] = declared.keys.flatMap((key) => filters.filter((other): other is FilterField => other.key === key && !isNumberField(other)));
    if (!first || field !== filters.find((other) => other === first || other === second)) return [];
    return [second && 'icon' in declared ? wheelButton([first, second], declared.icon, declared.markBoth) : wheelButton([first], 'icon' in declared ? declared.icon : first.icon)];
  });
  const offered = selecting?.buttons ?? filterButtons;
  const isKept = (button: HeaderButton) => button.key === inUse || button.isKept === true;
  const loose = offered.filter((button) => !isKept(button));
  const folded = loose.slice(layout.shown);
  /** The last width read of a button that is an icon alone: a folded button has none to read. */
  const iconWidth = useRef(0);

  const fit = () => {
    const headerCompact = widthOf(row.current);
    if (headerCompact === 0 || !row.current || !buttons.current || !group.current) return;
    const each = [...group.current.children];
    const buttonOf = (key: string) => each.find((el) => keyOf(el) === key);
    const button = widthOf(loose.map(({ key }) => buttonOf(key)).find((el) => el !== undefined)) || widthOf(each.find((el) => el.hasAttribute('data-more-filters'))) || iconWidth.current;
    iconWidth.current = button;
    const searchSlot = row.current.querySelector('[role="search"]');
    const isSearchOpen = searchSlot?.getAttribute('data-open') === 'true';
    const rem = pixels(getComputedStyle(document.documentElement).fontSize);
    const next = headerLayout(
      {
        header: Math.ceil(row.current.getBoundingClientRect().width - 2 * WIDE_INSET * rem),
        headerCompact,
        gap: pixels(getComputedStyle(row.current).columnGap),
        lead: widthOf(selectBox.current),
        // An open field grows and shrinks with the room, so its own width would turn the layout back and forth.
        search: isSearchOpen ? OPEN_SEARCH.most * rem : widthOf(searchSlot),
        searchStacked: isSearchOpen ? OPEN_SEARCH.least * rem : widthOf(searchSlot),
        tabs: tabsWidth(tabsBox.current?.querySelector('[role="radiogroup"]')),
        kept: offered.filter(isKept).map(({ key }) => widthOf(buttonOf(key))),
        after: each.filter((el) => el.hasAttribute('data-after-filters')).map(widthOf),
        buttonGap: pixels(getComputedStyle(group.current).columnGap),
        frame: frameOf(group.current),
        beside: [...buttons.current.children].filter((el) => el.hasAttribute('data-beside-group')).map(widthOf),
        actions: widthOf(actionsBox.current),
        button,
      },
      loose.map(() => button),
    );
    if (next.compact !== layout.compact || next.stacked !== layout.stacked || next.shown !== layout.shown) setLayout(next);
  };
  const latest = useRef(fit);
  latest.current = fit;
  useLayoutEffect(fit);
  // The page draws its own actions, so the bar marks each as a row of the group's highlight.
  useLayoutEffect(() => actionsBox.current?.querySelectorAll('button, a').forEach((action) => action.setAttribute(HOVER_HIGHLIGHT_ROW, '')));
  useEffect(() => {
    if (!row.current || typeof ResizeObserver === 'undefined') return;
    // Drawn at once, so that no frame shows the buttons wrapped.
    const resize = new ResizeObserver(() => flushSync(() => latest.current()));
    for (const el of [row.current, ...row.current.children]) resize.observe(el);
    return () => resize.disconnect();
  }, []);

  return (
    <header className="rounded-t-card border-b border-(--tmb-line) bg-canvas-muted px-2 py-(--tmb-bar-pad)" data-list-header={layout.compact ? 'compact' : ''} data-stacked={layout.stacked ? '' : undefined}>
      {/* The inset that a compact header drops is the row's own, so that the row is as wide in both. */}
      <div ref={row} className={`flex flex-wrap items-center gap-y-1 ${BAR_GAP} ${layout.compact ? '' : 'px-1'}`}>
        {select && (
          <div ref={selectBox} className="shrink-0">
            {select}
          </div>
        )}
        <ExpandingSearch label={searchLabel} placeholder={searchPlaceholder} value={list.search} onValueChange={list.setSearch} openWidth={`${OPEN_SEARCH.most}rem`} className={`min-w-0 ${layout.stacked ? 'order-4 data-[open=true]:flex-1 data-[open=true]:basis-40' : ''}`} />
        <div ref={tabsBox} className={layout.stacked ? 'order-1 flex min-w-0 flex-1 basis-0' : 'max-w-full'}>
          {tabs}
        </div>
        {layout.stacked && <span aria-hidden="true" className="order-3 -mt-1 h-0 basis-full" />}
        <div ref={buttons} className={`flex max-w-full flex-wrap items-center gap-y-1 ${BAR_GAP} ${layout.stacked ? 'order-5' : 'ml-auto justify-end'}`}>
          {selecting && (
            <div className="shrink-0" data-beside-group="">
              {selecting.words}
            </div>
          )}
          <div ref={group} className={BAR_GROUP} data-hover-highlight-host="rows" data-button-group="">
            {offered.filter((button) => !folded.includes(button)).map((button) => button.render({ startsOpen: button.key === inUse, onOpen: () => setInUse(button.key) }))}
            {folded.length > 0 && <More buttons={folded} menuName={selecting ? 'More changes' : 'More filters'} onPick={setInUse} />}
            {!selecting && (
              <div className="shrink-0" data-after-filters="">
                <SortMenu {...sort} onSort={list.setSort} />
              </div>
            )}
            <HoverHighlight />
          </div>
          {!selecting && list.active && (
            <Button href={queryHref(list.clearChanges)} size="small" leadingVisual={XIcon} className="h-(--tmb-bar-control) min-w-(--tmb-bar-control) shrink-0 no-underline" title="Clear filters" data-beside-group="">
              <span className={layout.compact ? 'sr-only' : undefined}>Clear filters</span>
            </Button>
          )}
        </div>
        {!selecting && actions && (
          <div ref={actionsBox} className={`${BAR_GROUP} shrink-0 ${layout.stacked ? 'order-2' : ''}`} data-hover-highlight-host="rows" data-header-actions="">
            <HoverHighlight />
            {actions}
          </div>
        )}
      </div>
    </header>
  );
}
