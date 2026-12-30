// A button that is an icon alone, named by its tooltip and to a screen reader, with a value in words beside it while there is one to say, and the menu it opens.
import { Fragment, type KeyboardEvent, type ReactNode, type RefObject, useId } from 'react';
import { HoverHighlight, usePopoverLeft } from '../../ui/index.ts';
import type { FieldIcon } from './facets.ts';
import type { useMenu } from './useMenu.ts';

/** The side in pixels of every icon on a list's header bar, and of the checkboxes in it and on the rows under it. */
export const BAR_ICON_SIZE = 16;

/** The space between the parts of a list's header bar. */
export const BAR_GAP = 'gap-x-1.5';

/** A group of buttons on a list's header bar, on one piece of glass as high as the bar's other controls. It is a highlight's host, whose stacking context would leave an open popover under what follows the group, so it rises then. */
export const BAR_GROUP = 'tmb-control flex min-h-(--tmb-bar-control) max-w-full flex-wrap items-center gap-0.5 p-0.5 has-[[aria-expanded=true]]:z-10';

const BAR_BUTTON_SHAPE =
  'flex h-(--tmb-bar-button) min-w-(--tmb-bar-button) shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-inner border text-[0.8125rem] transition-colors hover:text-fg focus-visible:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:bg-(--control-transparent-bgColor-hover) aria-expanded:text-fg disabled:cursor-not-allowed disabled:bg-transparent disabled:text-fg-muted disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

/** A button in a BAR_GROUP: the group's glass alone at rest, lit by the group's highlight under the pointer and with the focus, and on a soft surface while what it opens is open. */
export const BAR_BUTTON = `${BAR_BUTTON_SHAPE} border-transparent text-fg-muted`;

/** The same button while it holds a value in force, which stands beside its icon. */
const BAR_BUTTON_IN_FORCE = `${BAR_BUTTON_SHAPE} tmb-selected px-2 text-fg`;

export const MENU_POPOVER = 'tmb-menu absolute top-full z-50 mt-1.5 max-h-[60vh] overflow-y-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) shadow-(--shadow-floating-small)';

/** The one width every filter's menu is cut to. */
export const FILTER_MENU_WIDTH = 'max-w-[min(var(--tmb-filter-menu-width),calc(100vw-2rem))]';

/** A value in force, cut when long, with what is drawn before it; one with no mark keeps the button's icon before it. */
export interface ShownValue {
  text: string;
  mark?: ReactNode;
}

interface IconTriggerProps {
  ref: RefObject<HTMLButtonElement | null>;
  icon: FieldIcon;
  /** The tooltip and accessible name, with the values in full. */
  name: string;
  values: readonly ShownValue[];
  /** Drawn once before all the values, in place of their own marks. */
  sharedMark?: ReactNode;
  opens: 'menu' | 'dialog';
  open: boolean;
  controls?: string;
  disabled?: boolean;
  /** Why it opens nothing, in words: its tooltip then, the button still taking the focus so that a screen reader reads it. */
  disabledReason?: string;
  tour?: string;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

export function IconTrigger({ ref, icon: TriggerIcon, name, values, sharedMark, opens, open, controls, disabled, disabledReason, tour, onClick, onKeyDown }: IconTriggerProps) {
  const width = values.length > 1 ? 'max-w-24 in-[[data-list-header=compact]]:max-w-14' : 'max-w-32 in-[[data-list-header=compact]]:max-w-20';
  const iconAt = Math.max(0, values.findIndex(({ mark }) => !mark));
  const hasIcon = values.length === 0 || values.some(({ mark }) => !mark);
  const triggerIcon = hasIcon && (
    <span aria-hidden="true" data-trigger-icon="" className="inline-flex shrink-0 items-center">
      <TriggerIcon size={BAR_ICON_SIZE} aria-hidden="true" className="shrink-0" />
    </span>
  );
  return (
    <button
      ref={ref}
      type="button"
      data-hover-highlight-row=""
      className={values.length > 0 ? BAR_BUTTON_IN_FORCE : BAR_BUTTON}
      aria-label={name}
      title={disabledReason ?? name}
      disabled={disabled}
      aria-disabled={disabledReason === undefined ? undefined : true}
      data-tour={tour}
      aria-haspopup={opens}
      aria-expanded={open}
      aria-controls={controls}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {values.length === 0 && triggerIcon}
      {sharedMark}
      {values.map(({ text, mark }, i) => (
        <Fragment key={i}>
          {i > 0 && <span aria-hidden="true">·</span>}
          {!sharedMark && mark}
          {!sharedMark && i === iconAt && triggerIcon}
          <span className={`${width} truncate font-semibold text-fg`}>{text}</span>
        </Fragment>
      ))}
    </button>
  );
}

export interface IconMenuProps {
  state: ReturnType<typeof useMenu>;
  icon: FieldIcon;
  /** The button's tooltip and accessible name, with its value in full. */
  name: string;
  menuName: string;
  /** What the popover is: a menu of items when left out. */
  opens?: 'menu' | 'dialog';
  value?: ShownValue | null;
  disabled?: boolean;
  /** The class that caps how wide the menu grows; the window alone when left out. */
  widthCap?: string;
  children: ReactNode;
}

export function IconMenu({ state: { open, toggle, trigger, menu, onTriggerKey, onMenuKey }, icon, name, menuName, opens = 'menu', value, disabled, widthCap = 'max-w-[calc(100vw-1.5rem)]', children }: IconMenuProps) {
  const id = useId();
  const left = usePopoverLeft(open, trigger, () => menu.current);
  return (
    <>
      <IconTrigger ref={trigger} icon={icon} name={name} values={value ? [value] : []} opens={opens} open={open} controls={id} disabled={disabled} onClick={toggle} onKeyDown={onTriggerKey} />
      <div ref={menu} id={id} role={opens} data-hover-highlight-host="rows" aria-label={menuName} hidden={!open} onKeyDown={onMenuKey} style={{ left }} className={`${MENU_POPOVER} w-max ${widthCap}`}>
        {children}
        {open && <HoverHighlight />}
      </div>
    </>
  );
}
