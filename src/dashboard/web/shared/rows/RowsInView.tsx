// The rows of a long list, of which only those near the window are drawn. The others stand as empty elements as high as
// their rows were when last drawn, or as the list's rows are on average, so the page is as long as with every row.
import { type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Row } from '../../api/index.ts';
import { drawnInPart } from '../../ui/index.ts';
import { rowId } from './selection.ts';

/** A list of at most this many rows is drawn whole. */
export const DRAWN_WHOLE = 60;
/** The rows in view change by this many at a time: few enough that a step of a fast scroll is short. */
const BLOCK = 5;
/** How far above and below the window rows are drawn, in window heights. The browser collects its garbage once the page holds about four times what lives, so each row drawn costs its memory several times over. */
const REACH = 0.5;
/** A page scrolled by more windows a second than this passes a row before it can be drawn, let alone read: it is left out until the page slows down. */
const PASSING_WINDOWS_PER_SECOND = 10;
/** How long after the last scroll event the page has come to rest. */
const REST_MS = 100;
/** The longest wait between two scroll events of one movement: a busy browser sends them late. */
const MOVEMENT_MS = 300;
/** The height of a row before any is measured. */
const FIRST_GUESS_PX = 64;

/** Rows from `from` up to and without `to`. */
export type Span = readonly [from: number, to: number];

/** What a row says of its place when not every row is drawn, for a screen reader. */
export type RowPlace = { 'aria-posinset': number; 'aria-setsize': number };

/** The rows' heights by id at one width of the list, kept while the page is open, so that coming back to a list finds it as long as it was left. */
const measured = { width: 0, heights: new Map<string, number>(), changes: 0 };

/** The rows' ids, and where each row starts from the list's top, with where the list ends last. */
interface Tops {
  rows: readonly Row[];
  ids: readonly string[];
  tops: Float64Array;
  /** The count of changes to the measured heights that `tops` holds. */
  changes: number;
}

const topsFor = (rows: readonly Row[]): Tops => ({ rows, ids: rows.map(rowId), tops: new Float64Array(rows.length + 1), changes: -1 });

/** The tops as the measured heights now give them, written over the last ones: a scroll asks for them many times a second. */
function currentTops(held: Tops): Float64Array {
  const { ids, tops } = held;
  if (held.changes === measured.changes) return tops;
  let known = 0;
  let sum = 0;
  for (const id of ids) {
    const height = measured.heights.get(id);
    if (height === undefined) continue;
    known++;
    sum += height;
  }
  const usual = known === 0 ? FIRST_GUESS_PX : sum / known;
  for (let i = 0; i < ids.length; i++) tops[i + 1] = tops[i]! + (measured.heights.get(ids[i]!) ?? usual);
  held.changes = measured.changes;
  return tops;
}

/** The whole blocks of rows that stand between two heights of the list. */
export function spanBetween(tops: Float64Array, from: number, to: number): Span {
  const count = tops.length - 1;
  const first = tops.findIndex((_, i) => i === count || tops[i + 1]! > from);
  const after = tops.findIndex((top, i) => i === count || top >= to);
  const start = Math.min(Math.floor(first / BLOCK) * BLOCK, Math.max(0, count - BLOCK));
  return [start, Math.min(count, Math.max(start + BLOCK, Math.ceil(after / BLOCK) * BLOCK))];
}

/** The rows to draw, in order: those in view, the row with the focus with the two beside it, so that Tab goes on from it, and the list's first and last, which Tab comes to from outside. */
export function drawnSpans(count: number, inView: Span, focused: number): Span[] {
  const spans: Span[] = [[0, 1], inView, [count - 1, count]];
  if (focused !== -1) spans.push([Math.max(0, focused - 1), Math.min(count, focused + 2)]);
  const joined: Span[] = [];
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && from <= last[1]) joined[joined.length - 1] = [last[0], Math.max(last[1], to)];
    else joined.push([from, to]);
  }
  return joined;
}

/** The span held within a list that may have become shorter since it was looked at. */
const spanWithin = ([from, to]: Span, count: number): Span => (from >= count ? [Math.max(0, count - BLOCK), count] : [from, Math.min(to, count)]);

const drawnRows = (list: HTMLElement) => Array.from(list.children).filter((child) => child.hasAttribute('aria-posinset'));
const indexOf = (row: Element) => Number(row.getAttribute('aria-posinset')) - 1;

function measure(list: HTMLElement, ids: readonly string[]): void {
  const { width } = list.getBoundingClientRect();
  if (width !== measured.width) {
    measured.width = width;
    measured.heights.clear();
    measured.changes++;
  }
  for (const drawn of drawnRows(list)) {
    const id = ids[indexOf(drawn)];
    const { height } = drawn.getBoundingClientRect();
    if (id === undefined || height <= 0 || measured.heights.get(id) === height) continue;
    measured.heights.set(id, height);
    measured.changes++;
  }
}

/** Whether a page at `to` that was at `from` before is only passing its rows, rather than having jumped to them. */
export function isPassing(from: { y: number; at: number }, to: { y: number; at: number }, windowHeight: number): boolean {
  const ms = to.at - from.at;
  return ms <= MOVEMENT_MS && Math.abs(to.y - from.y) / windowHeight > (PASSING_WINDOWS_PER_SECOND * ms) / 1000;
}

interface InView {
  span: Span;
  /** The row with the focus, by id: it stays drawn wherever the page is scrolled to. */
  focused: string | null;
  /** Every row, for paper. */
  isWhole: boolean;
}

/** A list's rows in the page: all of a short list, and of a long one those near the window. `renderRow` keys its row by the row's id. */
export function RowsInView({ rows, renderRow }: { rows: readonly Row[]; renderRow: (row: Row, place?: RowPlace) => ReactNode }) {
  const count = rows.length;
  const isShort = count <= DRAWN_WHOLE;
  const list = useRef<HTMLUListElement>(null);
  const [inView, setInView] = useState<InView>({ span: [0, 4 * BLOCK], focused: null, isWhole: false });
  const kept = useRef<{ key: unknown[]; drawn: ReadonlyMap<string, ReactNode> }>({ key: [], drawn: new Map() });
  const heldTops = useRef<Tops>(null);
  if (heldTops.current?.rows !== rows) heldTops.current = topsFor(rows);
  const { ids } = heldTops.current;
  const held = useRef<{ row: Element; top: number } | null>(null);

  const look = useEffectEvent(() => {
    const el = list.current;
    if (!el || isShort) return;
    measure(el, ids);
    const { top } = el.getBoundingClientRect();
    const { innerHeight } = window;
    const span = spanBetween(currentTops(heldTops.current!), -top - REACH * innerHeight, -top + (1 + REACH) * innerHeight);
    const focusedRow = drawnRows(el).find((row) => row.contains(document.activeElement));
    const focused = focusedRow ? ids[indexOf(focusedRow)]! : null;
    if (window.scrollY > 0) {
      const row = drawnRows(el).find((drawn) => {
        const at = drawn.getBoundingClientRect();
        return at.bottom > 0 && at.top < window.innerHeight;
      });
      held.current = row ? { row, top: row.getBoundingClientRect().top } : null;
    }
    setInView((now) => (now.span[0] === span[0] && now.span[1] === span[1] && now.focused === focused ? now : { ...now, span, focused }));
  });
  const drawWhole = useEffectEvent((isWhole: boolean) => flushSync(() => setInView((now) => ({ ...now, isWhole }))));
  const topOf = useEffectEvent((row: number) => {
    const el = list.current!;
    const drawn = drawnRows(el).find((other) => indexOf(other) === row);
    return drawn ? drawn.getBoundingClientRect().top : el.getBoundingClientRect().top + currentTops(heldTops.current!)[row]!;
  });

  useLayoutEffect(() => look(), [rows]);
  useLayoutEffect(() => {
    if (held.current?.row.isConnected) {
      const moved = held.current.row.getBoundingClientRect().top - held.current.top;
      if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: 'instant' });
    }
    held.current = null;
  }, [inView]);
  useLayoutEffect(() => {
    if (isShort) drawnInPart.delete(list.current!);
    else drawnInPart.set(list.current!, { count, topOf: (row) => topOf(row) });
  }, [count, isShort]);
  useEffect(() => {
    const stopping = new AbortController();
    const heard = { passive: true, signal: stopping.signal };
    // Drawn at once, before the page can scroll further, so that the row held still is held where it was read.
    const again = () => flushSync(() => look());
    let last = { y: window.scrollY, at: 0 };
    let resting: ReturnType<typeof setTimeout> | undefined;
    const scrolled = () => {
      const now = { y: window.scrollY, at: performance.now() };
      const passes = isPassing(last, now, window.innerHeight);
      last = now;
      clearTimeout(resting);
      if (passes) resting = setTimeout(again, REST_MS);
      else again();
    };
    window.addEventListener('scroll', scrolled, heard);
    window.addEventListener('resize', again, heard);
    list.current!.addEventListener('focusin', () => look(), heard);
    window.addEventListener('beforeprint', () => drawWhole(true), heard);
    window.addEventListener('afterprint', () => drawWhole(false), heard);
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(again);
    sizes?.observe(list.current!);
    return () => {
      stopping.abort();
      clearTimeout(resting);
      sizes?.disconnect();
    };
  }, []);

  const spans = isShort || inView.isWhole ? [[0, count] as const] : drawnSpans(count, spanWithin(inView.span, count), inView.focused === null ? -1 : ids.indexOf(inView.focused));
  const tops = currentTops(heldTops.current);
  // A row drawn before keeps its element, so that a scroll draws only the rows that come into view.
  const key = [rows, renderRow];
  const before = key.every((part, i) => part === kept.current.key[i]) ? kept.current.drawn : new Map<string, ReactNode>();
  const drawn = new Map<string, ReactNode>();
  const gap = (from: number, to: number) => <li key={`gap-${from}`} aria-hidden="true" data-rows-not-drawn={to - from} style={{ height: tops[to]! - tops[from]! }} />;
  const items: ReactNode[] = [];
  let next = 0;
  for (const [from, to] of spans) {
    if (from > next) items.push(gap(next, from));
    for (let i = from; i < to; i++) {
      const row = rows[i]!;
      const item = before.get(ids[i]!) ?? renderRow(row, isShort ? undefined : { 'aria-posinset': i + 1, 'aria-setsize': count });
      drawn.set(ids[i]!, item);
      items.push(item);
    }
    next = to;
  }
  kept.current = { key, drawn };
  return (
    // The list holds the page still itself while rows above the window take their true height; the browser would do it a second time.
    <ul ref={list} role="list" style={isShort ? undefined : { overflowAnchor: 'none' }}>
      {items}
    </ul>
  );
}
