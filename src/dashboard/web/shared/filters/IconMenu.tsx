// A button that is an icon alone, named by its tooltip and to a screen reader, with a value in words beside it while there is one to say, and the menu it opens.
import { type ReactNode, useId } from 'react';
import type { FieldIcon } from './facets.ts';
import { type useMenu, usePopoverLeft } from './useMenu.ts';

/** A button on a list's header bar: plain at rest, on a soft surface under the pointer, with the focus and while what it opens is open. */
export const BAR_BUTTON =
  'flex h-(--tmb-bar-control) min-w-(--tmb-bar-control) shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-chip text-[0.8125rem] text-fg-muted transition-colors hover:bg-(--control-transparent-bgColor-hover) hover:text-fg focus-visible:bg-(--control-transparent-bgColor-hover) focus-visible:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:bg-(--control-transparent-bgColor-hover) aria-expanded:text-fg disabled:cursor-not-allowed disabled:bg-transparent disabled:text-fg-muted disabled:opacity-50';

export const MENU_POPOVER = 'absolute top-full z-50 mt-1.5 max-h-[60vh] overflow-y-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) p-1 shadow-(--shadow-floating-small)';

export interface IconMenuProps {
  state: ReturnType<typeof useMenu>;
  icon: FieldIcon;
  /** The button's tooltip and accessible name, with its value in full. */
  name: string;
  menuName: string;
  /** Shown beside the icon, cut when long. */
  value?: string | null;
  /** Drawn before the value, which says it in words. */
  mark?: ReactNode;
  disabled?: boolean;
  children: ReactNode;
}

export function IconMenu({ state: { open, setOpen, trigger, menu, onTriggerKey, onMenuKey }, icon: TriggerIcon, name, menuName, value, mark, disabled, children }: IconMenuProps) {
  const id = useId();
  const left = usePopoverLeft(open, trigger, () => menu.current);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`${BAR_BUTTON} ${value ? 'px-2' : ''}`}
        aria-label={name}
        title={name}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        onKeyDown={onTriggerKey}
      >
        <TriggerIcon size={16} aria-hidden="true" className="shrink-0" />
        {value && mark}
        {value && <span className="max-w-32 truncate font-semibold text-fg in-[[data-list-header=compact]]:max-w-20">{value}</span>}
      </button>
      <div ref={menu} id={id} role="menu" aria-label={menuName} hidden={!open} onKeyDown={onMenuKey} style={{ left }} className={`${MENU_POPOVER} w-max max-w-[calc(100vw-1.5rem)]`}>
        {children}
      </div>
    </>
  );
}
