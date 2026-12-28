import { type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { popoverLeft } from '../../ui/index.ts';

/** How far a popover's left edge stands from its button's, so that it stays inside the window; read again as the page draws or is resized. */
export function usePopoverLeft(open: boolean, trigger: RefObject<HTMLElement | null>, popover: () => HTMLElement | null | undefined): number {
  const [left, setLeft] = useState(0);
  const place = () => {
    const shown = popover();
    if (open && shown && trigger.current) setLeft(popoverLeft(trigger.current.getBoundingClientRect(), shown.offsetWidth, window.innerWidth));
  };
  const latest = useRef(place);
  latest.current = place;
  useLayoutEffect(place);
  useEffect(() => {
    if (!open) return;
    const resized = () => latest.current();
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, [open]);
  return left;
}

export type MenuItemRole = 'menuitem' | 'menuitemradio' | 'menuitemcheckbox';

/** A button's menu of items of `role`, and any plain `menuitem` beside them: it opens with the focus on the item checked, or the first; the arrow keys, Home and End move in it, and Escape, Tab or a press outside closes it. */
export function useMenu(role: MenuItemRole, startsOpen = false) {
  const [open, setOpen] = useState(startsOpen);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const items = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>(`[role="${role}"]:not(:disabled), [role="menuitem"]:not(:disabled)`) ?? [])];
  useEffect(() => {
    if (!open) return;
    (items().find((el) => el.getAttribute('aria-checked') === 'true') ?? items()[0] ?? trigger.current)?.focus();
    const closeOutside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
    }
  };
  const onMenuKey = (e: KeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') {
      setOpen(false);
    } else if (move !== undefined && all.length > 0) {
      e.preventDefault();
      all[(move + all.length) % all.length]?.focus();
    }
  };
  return { open, setOpen, close, root, trigger, menu, onTriggerKey, onMenuKey };
}
