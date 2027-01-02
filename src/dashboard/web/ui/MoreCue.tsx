// The cue that a box scrolling sideways holds more past its edge: a fade with a chevron over each side with content out of view.
import { ChevronLeftIcon, ChevronRightIcon } from '@primer/octicons-react';
import { type RefObject, useEffect, useState } from 'react';

type Overflow = { before: boolean; after: boolean };
const NO_OVERFLOW: Overflow = { before: false, after: false };
const EDGE_SLACK_PX = 1;

/** Which ends of a box that scrolls along `axis`, sideways by default, hold content out of view, read again on scroll and resize. */
export function useOverflow(ref: RefObject<HTMLElement | null>, axis: 'x' | 'y' = 'x'): Overflow {
  const [overflow, setOverflow] = useState<Overflow>(NO_OVERFLOW);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const [at, room] = axis === 'x' ? [el.scrollLeft, el.scrollWidth - el.clientWidth] : [el.scrollTop, el.scrollHeight - el.clientHeight];
      const next = { before: at > EDGE_SLACK_PX, after: room - at > EDGE_SLACK_PX };
      setOverflow((prev) => (prev.before === next.before && prev.after === next.after ? prev : next));
    };
    read();
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(read);
    resize?.observe(el);
    if (el.firstElementChild) resize?.observe(el.firstElementChild);
    el.addEventListener('scroll', read, { passive: true });
    return () => {
      resize?.disconnect();
      el.removeEventListener('scroll', read);
    };
  }, [ref, axis]);
  return overflow;
}

function MoreCue({ side }: { side: 'before' | 'after' }) {
  const Icon = side === 'before' ? ChevronLeftIcon : ChevronRightIcon;
  return (
    <span aria-hidden="true" data-table-more={side} className={`tmb-table-more ${side === 'before' ? 'left-0 justify-start' : 'right-0 justify-end'}`}>
      <Icon size={16} />
    </span>
  );
}

/** Drawn beside the scrolling box, in a positioned parent of its size. */
export const MoreCues = ({ overflow }: { overflow: Overflow }) => (
  <>
    {overflow.before && <MoreCue side="before" />}
    {overflow.after && <MoreCue side="after" />}
  </>
);
