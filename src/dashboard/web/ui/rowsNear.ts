// Which rows of a long run of rows are drawn: those near the window, and those the keyboard reaches next. A list of
// rows of unequal height (shared/useRowsInView.ts) and a chart of equal ones (charts/evenRows.ts) both keep to these.
import { type RefObject, useEffect, useEffectEvent } from 'react';
import { flushSync } from 'react-dom';

/** With at most this many rows, every one is drawn. */
export const DRAWN_WHOLE = 60;
/** How many rows of a longer run are drawn before the page is looked at. */
export const DRAWN_FIRST = 20;
/** The rows in view change by this many at a time: few enough that a step of a fast scroll is short. */
const BLOCK = 5;
/** How far above and below the window rows are drawn, in window heights. The browser collects its garbage once the page holds about four times what lives, so each row drawn costs its memory several times over. */
export const REACH = 0.5;
/** A page scrolled by more windows a second than this passes a row before it can be drawn, let alone read: it is left out until the page slows down. */
const PASSING_WINDOWS_PER_SECOND = 10;
/** How long after the last scroll event the page has come to rest. */
const REST_MS = 100;
/** The longest wait between two scroll events of one movement: a busy browser sends them late. */
const MOVEMENT_MS = 300;

/** Rows from `from` up to and without `to`. */
export type Span = readonly [from: number, to: number];

/** The whole blocks of rows that hold those from `first` up to and without `after`, one block at least. */
export function wholeBlocks(first: number, after: number, count: number): Span {
  const start = Math.min(Math.floor(first / BLOCK) * BLOCK, Math.max(0, count - BLOCK));
  return [start, Math.min(count, Math.max(start + BLOCK, Math.ceil(after / BLOCK) * BLOCK))];
}

/** The span held within a list that may have become shorter since it was looked at. */
export const spanWithin = ([from, to]: Span, count: number): Span => (from >= count ? [Math.max(0, count - BLOCK), count] : [from, Math.min(to, count)]);

/** The spans in order, each row in one of them alone. */
export function joinedSpans(spans: readonly Span[]): Span[] {
  const joined: Span[] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && from <= last[1]) joined[joined.length - 1] = [last[0], Math.max(last[1], to)];
    else joined.push([from, to]);
  }
  return joined;
}

/** The rows to draw, in order: those in view, the row with the focus with the two beside it, so that Tab goes on from it, and the list's first and last, which Tab comes to from outside. */
export function drawnSpans(count: number, inView: Span, focused: number): Span[] {
  const spans: Span[] = [[0, 1], inView, [count - 1, count]];
  if (focused !== -1) spans.push([Math.max(0, focused - 1), Math.min(count, focused + 2)]);
  return joinedSpans(spans);
}

/** Whether a page at `to` that was at `from` before is only passing its rows, rather than having jumped to them. */
export function isPassing(from: { y: number; at: number }, to: { y: number; at: number }, windowHeight: number): boolean {
  const ms = to.at - from.at;
  return ms <= MOVEMENT_MS && Math.abs(to.y - from.y) / windowHeight > (PASSING_WINDOWS_PER_SECOND * ms) / 1000;
}

/** Calls `look` whenever the rows in `list` may have come to stand elsewhere in the window or took the focus, and `drawWhole` around printing; nothing while `isOff`. */
export function useRowWatch(list: RefObject<Element | null>, look: () => void, drawWhole: (isWhole: boolean) => void, isOff = false): void {
  const onLook = useEffectEvent(look);
  const onPrint = useEffectEvent((isWhole: boolean) => flushSync(() => drawWhole(isWhole)));
  useEffect(() => {
    if (isOff) return;
    const stopping = new AbortController();
    const heard = { passive: true, signal: stopping.signal };
    // Drawn at once, before the page can scroll further, so that the row held still is held where it was read.
    const again = () => flushSync(() => onLook());
    let last = { y: window.scrollY, at: 0 };
    let resting: ReturnType<typeof setTimeout> | undefined;
    const scrolled = (e: Event) => {
      // A box inside the page, such as a card in full screen, moves the rows too where it holds them.
      if (e.target instanceof Node && !e.target.contains(list.current)) return;
      const now = { y: window.scrollY, at: performance.now() };
      const passes = isPassing(last, now, window.innerHeight);
      last = now;
      clearTimeout(resting);
      if (passes) resting = setTimeout(again, REST_MS);
      else again();
    };
    window.addEventListener('scroll', scrolled, { ...heard, capture: true });
    window.addEventListener('resize', again, heard);
    list.current!.addEventListener('focusin', () => onLook(), heard);
    window.addEventListener('beforeprint', () => onPrint(true), heard);
    window.addEventListener('afterprint', () => onPrint(false), heard);
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(again);
    sizes?.observe(list.current!);
    // What stands above the rows can move them into the window without a scroll.
    sizes?.observe(document.body);
    return () => {
      stopping.abort();
      clearTimeout(resting);
      sizes?.disconnect();
    };
  }, [list, isOff]);
}
