// What keeps the reader's place on the Live page: the items they opened, an opened item at the top of its group, and the keyboard focus when a refresh moves or removes what held it.
import { type FocusEvent, type RefObject, useLayoutEffect, useRef, useState } from 'react';

const ITEM = '[data-live-item]';
const GROUP = '[data-live-group], [data-live-needs-you]';
const CHOSEN_PROJECT = '[data-live-project][aria-current]';

export type OpenItems = { isOpen: (id: string) => boolean; toggle: (id: string) => void };

/** Which items are open, held over their groups so that one moved to another group stays open. */
export function useOpenItems(): OpenItems {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  return {
    isOpen: (id) => open.has(id),
    toggle: (id) =>
      setOpen((held) => {
        const next = new Set(held);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
  };
}

const itemIdOf = (element: Element | null): string | null => element?.closest<HTMLElement>(ITEM)?.dataset['liveItem'] ?? null;

/** The item that holds the keyboard focus, if any. */
export const focusedItemId = (): string | null => (typeof document === 'undefined' ? null : itemIdOf(document.activeElement));

/** Puts an item at the top of the group it scrolls in, and as much of that group in view as fits, moving the pane and the window no more than that takes. */
export function bringToTop(item: HTMLElement): void {
  const rows = item.closest<HTMLElement>('[data-wide] .tmb-live-rows');
  if (rows === null) return;
  const edge = parseFloat(getComputedStyle(rows).scrollPaddingTop) || 0;
  rows.scrollTop += item.getBoundingClientRect().top - rows.getBoundingClientRect().top - edge;
  rows.closest(GROUP)?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
}

const buttonOf = (within: Element, id: string) => within.querySelector<HTMLElement>(`[data-live-item="${CSS.escape(id)}"] button`);

/** Focuses a card that takes no focus of its own, for as long as it holds it. */
function focusCard(card: HTMLElement): void {
  card.tabIndex = -1;
  card.addEventListener('blur', () => card.removeAttribute('tabindex'), { once: true });
  card.focus({ preventScroll: true });
}

/** Gives back the focus that a refresh took with its element: to the same item where it now stands, else to its group's card, else to the chosen project's. */
export function useKeptFocus(root: RefObject<HTMLElement | null>) {
  const held = useRef<{ element: Element; itemId: string | null; group: HTMLElement | null } | null>(null);
  useLayoutEffect(() => {
    const page = root.current;
    if (page === null || held.current === null || held.current.element.isConnected) return;
    const { itemId, group } = held.current;
    held.current = null;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const standing = group?.isConnected ? group : null;
    const control = (itemId === null ? null : ((standing && buttonOf(standing, itemId)) ?? buttonOf(page, itemId))) ?? (standing === null ? page.querySelector<HTMLElement>(CHOSEN_PROJECT) : null);
    if (control === null) focusCard(standing ?? page);
    else control.focus({ preventScroll: true });
  });
  return {
    onFocus: ({ target }: FocusEvent<HTMLElement>) => {
      held.current = { element: target, itemId: itemIdOf(target), group: target.closest<HTMLElement>(GROUP) };
    },
    onBlur: ({ target }: FocusEvent<HTMLElement>) => {
      // When the whole window loses the focus, its element keeps it within the page.
      if (document.activeElement !== target) held.current = null;
    },
  };
}
