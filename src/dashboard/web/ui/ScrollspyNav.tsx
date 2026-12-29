// A slim scrollspy navigation at the page's right edge, after ChatGPT desktop's conversation rail: one tick per section
// heading, the one in view longer and marked current, a fill for how far the page is scrolled, and the
// section's name on hover or focus. A long list, which has no sections, has ticks at even stops down its rows.
import { type CSSProperties, type MouseEvent, type RefObject, useEffect, useState } from 'react';
import { REDUCED_MOTION_QUERY, useMediaQuery } from './PageNav.tsx';

/** Set on an element whose headings are not the page's sections, such as a popover's. */
const SCROLLSPY_SKIP = 'data-scrollspy-skip';
/** Set on the document root while the scrollspy stands in for the scrollbar. */
export const SCROLLSPY_SHOWN = 'data-scrollspy';

/** Set on a list page to what one row is, such as Issue. */
const SCROLLSPY_STOPS = 'data-scrollspy-stops';

const ANCHOR_SELECTOR = 'h2';
const ROW_SELECTOR = 'tbody:not([data-pinned-rows]) > tr[data-hover-highlight-row], ul:not([data-pinned-rows]) > li[data-hover-highlight-row]';
const MOST_STOPS = 12;
const MIN_ANCHORS = 2;
/** A section is current once its heading rises above this share of the viewport's height. */
export const CURRENT_LINE = 0.35;
const END_SLACK_PX = 2;
const SECTIONS_LABEL = 'Sections of this page';
const STOPS_LABEL = 'Places in this list';

/** A section's heading or a list's row. A row that may not be drawn has its list as the element, and its place in it as `row`. */
export type SectionAnchor = { element: HTMLElement; row?: number; name: string };
export type ScrollspyAnchors = { label: string; anchors: readonly SectionAnchor[] };
export type ScrollFrame = { scrollY: number; scrollHeight: number; viewportHeight: number };

/** What a list that draws only the rows near the window says of all its rows: how many they are, and where in the window each stands. */
export const drawnInPart = new WeakMap<Element, { count: number; topOf: (row: number) => number }>();

const topOf = ({ element, row }: SectionAnchor) => (row === undefined ? undefined : drawnInPart.get(element)?.topOf(row)) ?? element.getBoundingClientRect().top;

export function scrolls({ scrollHeight, viewportHeight }: ScrollFrame): boolean {
  return scrollHeight - viewportHeight > END_SLACK_PX;
}

export function scrollProgress({ scrollY, scrollHeight, viewportHeight }: ScrollFrame): number {
  const room = scrollHeight - viewportHeight;
  if (room <= 0) return 0;
  return Math.min(1, Math.max(0, scrollY / room));
}

/** The index of the section in view: the last whose heading has passed the current line, or the last of all at the page's end. */
export function currentSection(headingTops: readonly number[], frame: ScrollFrame): number {
  if (headingTops.length === 0) return -1;
  if (frame.scrollY + frame.viewportHeight >= frame.scrollHeight - END_SLACK_PX && scrolls(frame)) return headingTops.length - 1;
  const line = frame.viewportHeight * CURRENT_LINE;
  let current = 0;
  headingTops.forEach((top, i) => {
    if (top <= line) current = i;
  });
  return current;
}

export function visible(el: HTMLElement): boolean {
  return typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true }) : !el.closest('[hidden]');
}

/** What a list page puts on the element round its table or its list of rows, so the scrollspy has stops down its rows; `noun` is what one row is. */
export const scrollspyStops = (noun: string) => ({ [SCROLLSPY_STOPS]: noun });

/** The rows a list's ticks stand at: the first, then every so many, by a round number that keeps the ticks to MOST_STOPS. */
export function stopRows(total: number): number[] {
  let step = 1;
  while (Math.ceil(total / step) > MOST_STOPS) step = [1, 2, 5].map((n) => n * 10 ** Math.floor(Math.log10(step))).find((n) => n > step) ?? 10 ** (Math.floor(Math.log10(step)) + 1);
  return Array.from({ length: Math.ceil(total / step) }, (_, i) => i * step);
}

function readStops(root: HTMLElement): SectionAnchor[] {
  const list = root.querySelector<HTMLElement>(`[${SCROLLSPY_STOPS}]`);
  if (!list) return [];
  const rows = list.querySelectorAll<HTMLElement>(ROW_SELECTOR);
  const parent = rows[0]?.parentElement;
  const count = (parent && drawnInPart.get(parent)?.count) ?? null;
  const total = count ?? rows.length;
  return stopRows(total).map((at) => ({ ...(count === null ? { element: rows[at]! } : { element: parent!, row: at }), name: `${list.getAttribute(SCROLLSPY_STOPS)} ${at + 1} of ${total}` }));
}

function readSections(root: HTMLElement): SectionAnchor[] {
  return Array.from(root.querySelectorAll<HTMLElement>(ANCHOR_SELECTOR))
    .filter((el) => !el.closest(`[${SCROLLSPY_SKIP}]`) && visible(el))
    .map((element) => ({ element, name: (element.textContent ?? '').replace(/\s+/g, ' ').trim() }))
    .filter((anchor) => anchor.name !== '');
}

function readAnchors(root: HTMLElement): ScrollspyAnchors {
  const sections = readSections(root);
  return sections.length >= MIN_ANCHORS ? { label: SECTIONS_LABEL, anchors: sections } : { label: STOPS_LABEL, anchors: readStops(root) };
}

const sameAnchors = (a: readonly SectionAnchor[], b: readonly SectionAnchor[]) =>
  a.length === b.length && a.every((x, i) => x.element === b[i]!.element && x.row === b[i]!.row && x.name === b[i]!.name);

const readFrame = (): ScrollFrame => ({
  scrollY: window.scrollY,
  scrollHeight: document.documentElement.scrollHeight,
  viewportHeight: window.innerHeight,
});

/** The page's section headings inside `root`, else its list's stops, read again whenever its content changes. */
export function useSectionAnchors(root: RefObject<HTMLElement | null>, page: string): ScrollspyAnchors {
  const [found, setFound] = useState<ScrollspyAnchors>({ label: SECTIONS_LABEL, anchors: [] });
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const next = readAnchors(el);
      setFound((prev) => (prev.label === next.label && sameAnchors(prev.anchors, next.anchors) ? prev : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    const observer = new MutationObserver(schedule);
    observer.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [root, page]);
  return found;
}

type ScrollspyState = { shown: boolean; current: number; progress: number };
const HIDDEN: ScrollspyState = { shown: false, current: -1, progress: 0 };

function useScrollspyState(anchors: readonly SectionAnchor[]): ScrollspyState {
  const [state, setState] = useState<ScrollspyState>(HIDDEN);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const f = readFrame();
      const shown = anchors.length >= MIN_ANCHORS && scrolls(f);
      const next = shown ? { shown, current: currentSection(anchors.map(topOf), f), progress: scrollProgress(f) } : HIDDEN;
      setState((prev) => (prev.shown === next.shown && prev.current === next.current && prev.progress === next.progress ? prev : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    const resize = new ResizeObserver(schedule);
    resize.observe(document.documentElement);
    if (document.body) resize.observe(document.body);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      resize.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [anchors]);
  return state;
}

function scrollOffset(): number {
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tmb-scrollspy-scroll-offset'));
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return Number.isFinite(value) ? value * rem : 0;
}

/** The scrollspy for the sections or list stops found in `root`; `page` names the route, so that a new page reads its headings afresh. */
export function ScrollspyNav({ root, page }: { root: RefObject<HTMLElement | null>; page: string }) {
  const { label, anchors } = useSectionAnchors(root, page);
  const { shown, current, progress } = useScrollspyState(anchors);
  const calm = useMediaQuery(REDUCED_MOTION_QUERY);

  useEffect(() => {
    if (!shown) return;
    document.documentElement.setAttribute(SCROLLSPY_SHOWN, '');
    return () => document.documentElement.removeAttribute(SCROLLSPY_SHOWN);
  }, [shown]);

  if (!shown) return null;

  const jump = (anchor: SectionAnchor) => (e: MouseEvent) => {
    e.preventDefault();
    const top = topOf(anchor) + window.scrollY - scrollOffset();
    window.scrollTo({ top: Math.max(0, top), behavior: calm ? 'auto' : 'smooth' });
  };

  return (
    <nav aria-label={label} className="tmb-scrollspy" style={{ '--tmb-scrollspy-progress': progress } as CSSProperties}>
      <div className="tmb-scrollspy-body">
        <ol className="tmb-scrollspy-ticks">
          {anchors.map((anchor, i) => (
            <li key={`${i}-${anchor.name}`}>
              <a
                href={window.location.hash || '#/'}
                aria-label={anchor.name}
                aria-current={i === current ? 'location' : undefined}
                className="tmb-scrollspy-tick"
                onClick={jump(anchor)}
              >
                <span aria-hidden="true" className="tmb-scrollspy-mark" />
                <span aria-hidden="true" className="tmb-scrollspy-label tmb-glass">
                  {anchor.name}
                </span>
              </a>
            </li>
          ))}
        </ol>
        <span aria-hidden="true" className="tmb-scrollspy-track" />
      </div>
    </nav>
  );
}
