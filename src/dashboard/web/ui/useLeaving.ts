// What closes an open popover: a click outside it, or the focus leaving it.
import { type RefObject, useEffect, useRef } from 'react';

/** Told on the document in place of a click that only closed a popover of a list's head, once the focus has left the popover. */
export const SWALLOWED_CLICK = 'tmb:swallowed-click';

/**
 * Calls `onLeave` when a click ends outside `root`, or the keyboard takes the focus out of it. Not as the press starts: what
 * leaving applies can widen a button beside it, and the click would then miss what was pressed.
 * In a list's head that press does nothing else: what is under it neither hears it nor takes the focus.
 * `portal` is what the popover draws outside `root`, which counts as inside it.
 */
export function useLeaving(open: boolean, root: RefObject<HTMLElement | null>, onLeave: () => void, portal?: RefObject<HTMLElement | null>): void {
  const latest = useRef(onLeave);
  latest.current = onLeave;
  useEffect(() => {
    if (!open) return;
    const isInHead = root.current?.closest('[data-list-header]') != null;
    let isPressing = false;
    const isInside = (node: Node | null) => [root, portal].some((part) => part?.current?.contains(node));
    const isOutside = (e: Event) => !isInside(e.target as Node);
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
    const onPointerUp = (e: Event) => {
      onRelease();
      // A browser sends no click for a disabled control.
      if (isOutside(e) && (e.target as Element).closest(':disabled')) latest.current();
    };
    const onClick = (e: Event) => {
      if (!isOutside(e)) return;
      swallow(e);
      latest.current();
      if (!isInHead) return;
      if (isInside(document.activeElement)) (document.activeElement as HTMLElement).blur();
      document.dispatchEvent(new Event(SWALLOWED_CLICK));
    };
    // A middle click, which would open a link in a new tab.
    const onAuxClick = (e: Event) => {
      if (isInHead && (e as MouseEvent).button === 1) onClick(e);
    };
    const onFocus = (e: Event) => {
      if (!isPressing && isOutside(e)) latest.current();
    };
    const listeners = [['pointerdown', onPress], ['mousedown', swallow], ['pointerup', onPointerUp], ['pointercancel', onRelease], ['click', onClick], ['auxclick', onAuxClick], ['focusin', onFocus]] as const;
    for (const [type, listener] of listeners) document.addEventListener(type, listener, true);
    return () => {
      for (const [type, listener] of listeners) document.removeEventListener(type, listener, true);
    };
  }, [open, root, portal]);
}

/** Calls `onOpen` each time `open` turns true, and at once when it starts so. */
export function useOpened(open: boolean, onOpen: (() => void) | undefined): void {
  const latest = useRef(onOpen);
  latest.current = onOpen;
  useEffect(() => {
    if (open) latest.current?.();
  }, [open]);
}
