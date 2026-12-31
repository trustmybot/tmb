import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { popoverLeft, popoverSide } from './popoverAlign.ts';
import { POPOVER_EDGE } from './tourPlacement.ts';

/** The room over and under `trigger` for a popover, whose scroll margins in skin.css hold its gap to the trigger and what the page dock covers. */
function roomAround(trigger: HTMLElement, popover: HTMLElement): { above: number; below: number } {
  const { scrollMarginTop, scrollMarginBottom } = getComputedStyle(popover);
  const gap = parseFloat(scrollMarginTop) || 0;
  const covered = parseFloat(scrollMarginBottom) || 0;
  const button = trigger.getBoundingClientRect();
  return { above: button.top - gap - POPOVER_EDGE, below: window.innerHeight - Math.max(covered, POPOVER_EDGE) - button.bottom - gap };
}

/** Written on the popover itself: neither changes what React draws. */
function placeUpright(trigger: HTMLElement, popover: HTMLElement): void {
  const room = roomAround(trigger, popover);
  const given = parseFloat(popover.style.getPropertyValue('--tmb-popover-room'));
  const isCut = popover.offsetHeight >= given && popover.scrollHeight > popover.clientHeight;
  const side = popoverSide({ height: popover.offsetHeight, isCut }, room, popover.dataset['side'] === 'above' ? 'above' : 'below');
  popover.dataset['side'] = side;
  popover.style.setProperty('--tmb-popover-room', `${Math.max(0, Math.floor(room[side]))}px`);
}

/**
 * Keeps a popover that hangs on its button, a `.tmb-popover`, inside the window and off the page dock, as the page draws,
 * scrolls or is resized: under the button, or over it when only there is more room, and no taller than its room.
 * Returns how far its left edge stands from the button's.
 */
export function usePopoverPlace(open: boolean, trigger: RefObject<HTMLElement | null>, popover: () => HTMLElement | null | undefined): number {
  const [left, setLeft] = useState(0);
  const place = () => {
    const shown = popover();
    if (!open || !shown || !trigger.current) return;
    setLeft(popoverLeft(trigger.current.getBoundingClientRect(), shown.offsetWidth, window.innerWidth));
    placeUpright(trigger.current, shown);
  };
  const latest = useRef(place);
  latest.current = place;
  useLayoutEffect(place);
  useEffect(() => {
    if (!open) return;
    const shown = popover();
    const again = () => latest.current();
    const onScroll = (e: Event) => {
      if (!popover()?.contains(e.target as Node)) again();
    };
    window.addEventListener('resize', again);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener('resize', again);
      window.removeEventListener('scroll', onScroll, { capture: true });
      shown?.removeAttribute('data-side');
      shown?.style.removeProperty('--tmb-popover-room');
    };
  }, [open]);
  return left;
}
