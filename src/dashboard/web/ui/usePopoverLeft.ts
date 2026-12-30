import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { popoverLeft } from './popoverAlign.ts';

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
