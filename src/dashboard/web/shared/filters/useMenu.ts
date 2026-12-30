import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useLeaving } from '../../ui/index.ts';

export type MenuItemRole = 'menuitem' | 'menuitemcheckbox';

/**
 * A button's menu of items of `role`, and any plain `menuitem` beside them: it opens with the focus on the item checked, or the first; the arrow keys, Home and End move in it, and Escape, Tab or a click outside closes it.
 * With `onClose` the menu holds a choice until it closes: a click outside, Tab, Enter on a checkbox or in a text box, or its own button keeps the choice, and Escape drops it.
 * As a `textbox` it is a popover around one text box, which takes the focus and keeps the arrow keys, Home and End. */
export function useMenu(role: MenuItemRole | 'textbox', startsOpen = false, onClose?: (outcome: 'kept' | 'dropped') => void) {
  const [open, setOpen] = useState(startsOpen);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const isTextBox = role === 'textbox';
  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>(isTextBox ? 'input' : `[role="${role}"]:not(:disabled), [role="menuitem"]:not(:disabled)`) ?? [])];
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
    const at = all.indexOf(document.activeElement as HTMLElement);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (e.key === 'Escape') {
      e.preventDefault();
      close('dropped');
    } else if (e.key === 'Tab') {
      shut();
    } else if (e.key === 'Enter' && holdsChoice && (isTextBox || role === 'menuitemcheckbox')) {
      e.preventDefault();
      close();
    } else if (!isTextBox && move !== undefined && all.length > 0) {
      e.preventDefault();
      all[(move + all.length) % all.length]?.focus();
    }
  };
  return { open, setOpen, toggle, close, root, trigger, menu, onTriggerKey, onMenuKey };
}
