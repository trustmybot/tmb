// A button that is an icon alone, named by its tooltip and to a screen reader, with a value in words beside it while there is one to say, and the menu it opens.
import type { Icon } from '@primer/octicons-react';
import { type ReactNode, useId } from 'react';
import { type useMenu, usePopoverLeft } from './useMenu.ts';

const ICON_TRIGGER =
  'tmb-control flex h-(--tmb-ctl-h) min-w-(--tmb-ctl-h) cursor-pointer items-center justify-center gap-1.5 text-[0.8125rem] text-fg-muted transition-colors hover:border-(--tmb-line-strong) hover:bg-(--tmb-surface-hover) hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:border-(--tmb-line-strong) aria-expanded:text-fg';

export const MENU_POPOVER = 'absolute top-full z-50 mt-1.5 max-h-[60vh] overflow-y-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) p-1 shadow-(--shadow-floating-small)';

export interface IconMenuProps {
  state: ReturnType<typeof useMenu>;
  icon: Icon;
  /** The button's tooltip and accessible name, with its value in full. */
  name: string;
  menuName: string;
  /** Shown beside the icon, cut when long. */
  value?: string | null;
  children: ReactNode;
}

export function IconMenu({ state: { open, setOpen, trigger, menu, onTriggerKey, onMenuKey }, icon: TriggerIcon, name, menuName, value, children }: IconMenuProps) {
  const id = useId();
  const left = usePopoverLeft(open, trigger, () => menu.current);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`${ICON_TRIGGER} ${value ? 'px-2.5' : ''}`}
        aria-label={name}
        title={name}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        onKeyDown={onTriggerKey}
      >
        <TriggerIcon size={16} aria-hidden="true" className="shrink-0" />
        {value && <span className="max-w-32 truncate font-semibold text-fg">{value}</span>}
      </button>
      <div ref={menu} id={id} role="menu" aria-label={menuName} hidden={!open} onKeyDown={onMenuKey} style={{ left }} className={`${MENU_POPOVER} w-max max-w-[calc(100vw-1.5rem)]`}>
        {children}
      </div>
    </>
  );
}
