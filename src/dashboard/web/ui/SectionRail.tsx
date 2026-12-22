// A slim rail at the page's right edge, after ChatGPT desktop's conversation rail: one tick per section
// heading, the one in view longer and marked current, a fill for how far the page is scrolled, and the
// section's name on hover or focus.
import { type CSSProperties, type MouseEvent, type RefObject, useEffect, useState } from 'react';
import { REDUCED_MOTION_QUERY, useMediaQuery } from './PageNav.tsx';

/** Set on an element whose headings are not the page's sections, such as a popover's. */
const SECTION_RAIL_SKIP = 'data-section-rail-skip';
/** Set on the document root while the rail stands in for the scrollbar. */
export const SECTION_RAIL_SHOWN = 'data-section-rail';

const ANCHOR_SELECTOR = 'h2';
const MIN_ANCHORS = 2;
/** A section is current once its heading rises above this share of the viewport's height. */
export const CURRENT_LINE = 0.35;
const END_SLACK_PX = 2;
const RAIL_LABEL = 'Sections of this page';

export type SectionAnchor = { element: HTMLElement; name: string };
export type ScrollFrame = { scrollY: number; scrollHeight: number; viewportHeight: number };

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

function visible(el: HTMLElement): boolean {
  return typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true }) : !el.closest('[hidden]');
}

function readAnchors(root: HTMLElement): SectionAnchor[] {
  return Array.from(root.querySelectorAll<HTMLElement>(ANCHOR_SELECTOR))
    .filter((el) => !el.closest(`[${SECTION_RAIL_SKIP}]`) && visible(el))
    .map((element) => ({ element, name: (element.textContent ?? '').replace(/\s+/g, ' ').trim() }))
    .filter((anchor) => anchor.name !== '');
}

const sameAnchors = (a: readonly SectionAnchor[], b: readonly SectionAnchor[]) =>
  a.length === b.length && a.every((x, i) => x.element === b[i]!.element && x.name === b[i]!.name);

const readFrame = (): ScrollFrame => ({
  scrollY: window.scrollY,
  scrollHeight: document.documentElement.scrollHeight,
  viewportHeight: window.innerHeight,
});

/** The page's section headings inside `root`, read again whenever its content changes. */
export function useSectionAnchors(root: RefObject<HTMLElement | null>, page: string): SectionAnchor[] {
  const [anchors, setAnchors] = useState<SectionAnchor[]>([]);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const next = readAnchors(el);
      setAnchors((prev) => (sameAnchors(prev, next) ? prev : next));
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
  return anchors;
}

type RailState = { shown: boolean; current: number; progress: number };
const HIDDEN: RailState = { shown: false, current: -1, progress: 0 };

function useRailState(anchors: readonly SectionAnchor[]): RailState {
  const [state, setState] = useState<RailState>(HIDDEN);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const f = readFrame();
      const shown = anchors.length >= MIN_ANCHORS && scrolls(f);
      const next = shown ? { shown, current: currentSection(anchors.map((a) => a.element.getBoundingClientRect().top), f), progress: scrollProgress(f) } : HIDDEN;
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
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tmb-rail-scroll-offset'));
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return Number.isFinite(value) ? value * rem : 0;
}

/** The rail for the sections found in `root`; `page` names the route, so that a new page reads its headings afresh. */
export function SectionRail({ root, page }: { root: RefObject<HTMLElement | null>; page: string }) {
  const anchors = useSectionAnchors(root, page);
  const { shown, current, progress } = useRailState(anchors);
  const calm = useMediaQuery(REDUCED_MOTION_QUERY);

  useEffect(() => {
    if (!shown) return;
    document.documentElement.setAttribute(SECTION_RAIL_SHOWN, '');
    return () => document.documentElement.removeAttribute(SECTION_RAIL_SHOWN);
  }, [shown]);

  if (!shown) return null;

  const jump = (anchor: SectionAnchor) => (e: MouseEvent) => {
    e.preventDefault();
    const top = anchor.element.getBoundingClientRect().top + window.scrollY - scrollOffset();
    window.scrollTo({ top: Math.max(0, top), behavior: calm ? 'auto' : 'smooth' });
  };

  return (
    <nav aria-label={RAIL_LABEL} className="tmb-rail" style={{ '--tmb-rail-progress': progress } as CSSProperties}>
      <div className="tmb-rail-body">
        <ol className="tmb-rail-ticks">
          {anchors.map((anchor, i) => (
            <li key={`${i}-${anchor.name}`}>
              <a
                href={window.location.hash || '#/'}
                aria-label={anchor.name}
                aria-current={i === current ? 'location' : undefined}
                className="tmb-rail-tick"
                onClick={jump(anchor)}
              >
                <span aria-hidden="true" className="tmb-rail-mark" />
                <span aria-hidden="true" className="tmb-rail-label tmb-glass">
                  {anchor.name}
                </span>
              </a>
            </li>
          ))}
        </ol>
        <span aria-hidden="true" className="tmb-rail-track" />
      </div>
    </nav>
  );
}
