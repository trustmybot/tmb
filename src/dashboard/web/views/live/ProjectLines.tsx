import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LiveProjects } from '../../api/index.ts';
import { type Lines, linesOf } from './projectLines.ts';

const NO_LINES: Lines = { tree: [], together: [] };
/** What the lines join, each marked where it is drawn. */
const JOINED = '[data-live-heading], [data-live-project], [data-live-group]';

function readLines(root: HTMLElement, links: LiveProjects['links']): Lines {
  const origin = root.getBoundingClientRect();
  const sideOf = (el: Element) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { left: left - origin.left, right: right - origin.left, top: top - origin.top, bottom: bottom - origin.top };
  };
  const sections = [...root.querySelectorAll('[data-live-section]')].map((section) => ({
    headingBottom: sideOf(section.querySelector('[data-live-heading]')!).bottom,
    cards: [...section.querySelectorAll<HTMLElement>('[data-live-project]')].map((card) => ({ ...sideOf(card), name: card.dataset['liveProject']! })),
  }));
  const chosen = root.querySelector('[data-live-project][aria-current]');
  const pane = root.querySelector('.tmb-live-work');
  const shown = pane === null ? null : sideOf(pane);
  const groups = shown === null ? [] : [...root.querySelectorAll('[data-live-group]')].map(sideOf).filter(({ top }) => top >= shown.top && top < shown.bottom);
  return linesOf({ sections, links, chosen: chosen === null ? null : sideOf(chosen), groups });
}

/** The lines over a wide page's projects, drawn again when a part of them moves; what they say stands in words on the page too. */
export function ProjectLines({ root, links }: { root: RefObject<HTMLElement | null>; links: LiveProjects['links'] }) {
  const [lines, setLines] = useState(NO_LINES);
  const measure = useRef(() => {});
  measure.current = () => {
    if (root.current === null) return;
    const next = readLines(root.current, links);
    setLines((held) => (JSON.stringify(held) === JSON.stringify(next) ? held : next));
  };

  useLayoutEffect(() => measure.current());

  useEffect(() => {
    const holder = root.current;
    if (holder === null || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const schedule = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        measure.current();
      });
    };
    const sizes = new ResizeObserver(schedule);
    const watch = () => {
      sizes.disconnect();
      for (const el of [holder, ...holder.querySelectorAll(JOINED)]) sizes.observe(el);
    };
    const swaps = new MutationObserver(watch);
    swaps.observe(holder, { childList: true, subtree: true });
    watch();
    // The pane stays in view while the cards scroll, and may scroll itself.
    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    return () => {
      sizes.disconnect();
      swaps.disconnect();
      document.removeEventListener('scroll', schedule, { capture: true });
      cancelAnimationFrame(frame);
    };
  }, [root]);

  return (
    <svg aria-hidden="true" focusable="false" className="tmb-live-lines">
      {lines.tree.map((d, at) => <path key={at} d={d} />)}
      {lines.together.map(({ paths, count, x, y }, at) => (
        <g key={at}>
          {paths.map((d) => <path key={d} data-together="" d={d} />)}
          <text x={x} y={y}>{count}</text>
        </g>
      ))}
    </svg>
  );
}
