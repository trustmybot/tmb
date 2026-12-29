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

/** Told on the document in place of a click that only closed a popover of a list's head, once the focus has left the popover. */
export const SWALLOWED_CLICK = 'tmb:swallowed-click';

/**
 * Calls `onLeave` when a click ends outside `root`, or the keyboard takes the focus out of it. Not as the press starts: what
 * leaving applies can widen a button beside it, and the click would then miss what was pressed.
 * In a list's head that press does nothing else: what is under it neither hears it nor takes the focus.
 */
export function useLeaving(open: boolean, root: RefObject<HTMLElement | null>, onLeave: () => void): void {
  const latest = useRef(onLeave);
  latest.current = onLeave;
  useEffect(() => {
    if (!open) return;
    const isInHead = root.current?.closest('[data-list-header]') != null;
    let isPressing = false;
    const isOutside = (e: Event) => !root.current?.contains(e.target as Node);
    const swallow = (e: Event) => {
      if (!isInHead || !isOutside(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onPress = (e: Event) => {
      isPressing = true;
      // Its default stays: cancelled, a browser sends no mousedown, whose own default is what moves the focus.
      if (isInHead && isOutside(e)) e.stopPropagation();
    };
    const onRelease = () => {
      isPressing = false;
    };
    const onClick = (e: Event) => {
      if (!isOutside(e)) return;
      swallow(e);
      latest.current();
      if (!isInHead) return;
      if (root.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      document.dispatchEvent(new Event(SWALLOWED_CLICK));
    };
    // A middle click, which would open a link in a new tab.
    const onAuxClick = (e: Event) => {
      if (isInHead && (e as MouseEvent).button === 1) onClick(e);
    };
    const onFocus = (e: Event) => {
      if (!isPressing && isOutside(e)) latest.current();
    };
    const listeners = [['pointerdown', onPress], ['mousedown', swallow], ['pointerup', onRelease], ['pointercancel', onRelease], ['click', onClick], ['auxclick', onAuxClick], ['focusin', onFocus]] as const;
    for (const [type, listener] of listeners) document.addEventListener(type, listener, true);
    return () => {
      for (const [type, listener] of listeners) document.removeEventListener(type, listener, true);
    };
  }, [open, root]);
}

export type MenuItemRole = 'menuitem' | 'menuitemradio' | 'menuitemcheckbox';

/**
 * A button's menu of items of `role`, and any plain `menuitem` beside them: it opens with the focus on the item checked, or the first; the arrow keys, Home and End move in it, and Escape, Tab or a click outside closes it.
 * With `onClose` the menu holds a choice until it closes: a click outside, Tab, Enter on a checkbox or its own button keeps the choice, and Escape drops it. */
export function useMenu(role: MenuItemRole, startsOpen = false, onClose?: (outcome: 'kept' | 'dropped') => void) {
  const [open, setOpen] = useState(startsOpen);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const items = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>(`[role="${role}"]:not(:disabled), [role="menuitem"]:not(:disabled)`) ?? [])];
  const holdsChoice = onClose !== undefined;
  const shut = (outcome: 'kept' | 'dropped' = 'kept') => {
    onClose?.(outcome);
    setOpen(false);
  };
  useLeaving(open, root, () => shut());
  useEffect(() => {
    if (!open) return;
    (items().find((el) => el.getAttribute('aria-checked') === 'true') ?? items()[0] ?? trigger.current)?.focus();
  }, [open]);
  const close = (outcome?: 'kept' | 'dropped') => {
    shut(outcome);
    trigger.current?.focus();
  };
  const toggle = () => (open ? shut() : setOpen(true));
  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
    } else if (open && e.key === 'Escape') {
      // A menu with no item leaves the focus on its button.
      e.preventDefault();
      close('dropped');
    }
  };
  const onMenuKey = (e: KeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (e.key === 'Escape') {
      e.preventDefault();
      close('dropped');
    } else if (e.key === 'Tab') {
      shut();
    } else if (e.key === 'Enter' && holdsChoice && role === 'menuitemcheckbox') {
      e.preventDefault();
      close();
    } else if (move !== undefined && all.length > 0) {
      e.preventDefault();
      all[(move + all.length) % all.length]?.focus();
    }
  };
  return { open, setOpen, toggle, close, root, trigger, menu, onTriggerKey, onMenuKey };
}
