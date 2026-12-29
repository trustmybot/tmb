// A button that is an icon alone, named by its tooltip and to a screen reader, with a value in words beside it while there is one to say, and the menu it opens.
import { Fragment, type KeyboardEvent, type ReactNode, type RefObject, useId } from 'react';
import type { FieldIcon } from './facets.ts';
import { type useMenu, usePopoverLeft } from './useMenu.ts';

/** A button on a list's header bar: plain at rest, on a soft surface under the pointer, with the focus and while what it opens is open. */
export const BAR_BUTTON =
  'flex h-(--tmb-bar-control) min-w-(--tmb-bar-control) shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-chip text-[0.8125rem] text-fg-muted transition-colors hover:bg-(--control-transparent-bgColor-hover) hover:text-fg focus-visible:bg-(--control-transparent-bgColor-hover) focus-visible:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:bg-(--control-transparent-bgColor-hover) aria-expanded:text-fg disabled:cursor-not-allowed disabled:bg-transparent disabled:text-fg-muted disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

export const MENU_POPOVER = 'absolute top-full z-50 mt-1.5 max-h-[60vh] overflow-y-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) p-1 shadow-(--shadow-floating-small)';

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
      <TriggerIcon size={16} aria-hidden="true" className="shrink-0" />
    </span>
  );
  return (
    <button
      ref={ref}
      type="button"
      className={`${BAR_BUTTON} ${values.length > 0 ? 'px-2' : ''}`}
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
      <div ref={menu} id={id} role={opens} aria-label={menuName} hidden={!open} onKeyDown={onMenuKey} style={{ left }} className={`${MENU_POPOVER} w-max ${widthCap}`}>
        {children}
      </div>
    </>
  );
}
