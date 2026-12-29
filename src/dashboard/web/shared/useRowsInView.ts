// The rows of a long list or table, of which only those near the window are drawn. The others stand as empty elements as
// high as their rows were when last drawn, or as the rows are on average, so the page is as long as with every row.
import { type ReactNode, type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { drawnInPart } from '../ui/index.ts';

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

/** The rows' heights by id at one width of the list. */
export interface Measured {
  width: number;
  heights: Map<string, number>;
  changes: number;
}

export const nothingMeasured = (): Measured => ({ width: 0, heights: new Map(), changes: 0 });

/** The rows' ids, and where each row starts from the list's top, with where the list ends last. */
interface Tops {
  rows: readonly unknown[];
  ids: readonly string[];
  tops: Float64Array;
  /** The count of changes to the measured heights that `tops` holds. */
  changes: number;
}

const topsFor = <T,>(rows: readonly T[], idOf: (row: T) => string): Tops => ({ rows, ids: rows.map(idOf), tops: new Float64Array(rows.length + 1), changes: -1 });

/** The tops as the measured heights now give them, written over the last ones: a scroll asks for them many times a second. */
function currentTops(held: Tops, measured: Measured): Float64Array {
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

/** Set on the empty element that stands for rows not drawn, to how many they are. */
export const ROWS_NOT_DRAWN = 'data-rows-not-drawn';

/** The rows drawn, each with its place among all. */
function drawnRows(list: HTMLElement): Array<{ row: Element; index: number }> {
  const drawn: Array<{ row: Element; index: number }> = [];
  let index = 0;
  for (const child of list.children) {
    const left = child.getAttribute(ROWS_NOT_DRAWN);
    if (left === null) drawn.push({ row: child, index });
    index += left === null ? 1 : Number(left);
  }
  return drawn;
}

function measure(list: HTMLElement, ids: readonly string[], measured: Measured): void {
  const { width } = list.getBoundingClientRect();
  if (width !== measured.width) {
    measured.width = width;
    measured.heights.clear();
    measured.changes++;
  }
  for (const { row, index } of drawnRows(list)) {
    const id = ids[index];
    const { height } = row.getBoundingClientRect();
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

interface RowsInViewOptions<T> {
  rows: readonly T[];
  idOf: (row: T) => string;
  /** Draws a row, keyed by its id; `index` is its place among all, left out for a short list. The same function keeps the rows already drawn. */
  renderRow: (row: T, index?: number) => ReactNode;
  /** Draws the empty element that stands for `count` rows, `height` high, with `ROWS_NOT_DRAWN` set. */
  renderGap: (key: string, count: number, height: number) => ReactNode;
  /** With at most this many rows, every one is drawn. */
  drawnWhole: number;
  /** How many rows are drawn before the page is looked at. */
  drawnFirst: number;
  measured: Measured;
}

/** What to draw of `rows` in the element `list`: all of a short list, and of a long one the rows near the window. */
export function useRowsInView<T, E extends HTMLElement>({ rows, idOf, renderRow, renderGap, drawnWhole, drawnFirst, measured }: RowsInViewOptions<T>): { list: RefObject<E | null>; items: ReactNode[]; isShort: boolean } {
  const count = rows.length;
  const isShort = count <= drawnWhole;
  const list = useRef<E>(null);
  const [inView, setInView] = useState<InView>({ span: [0, drawnFirst], focused: null, isWhole: false });
  const kept = useRef<{ key: unknown[]; drawn: ReadonlyMap<string, ReactNode> }>({ key: [], drawn: new Map() });
  const heldTops = useRef<Tops>(null);
  if (heldTops.current?.rows !== rows) heldTops.current = topsFor(rows, idOf);
  const { ids } = heldTops.current;
  const held = useRef<{ row: Element; top: number } | null>(null);

  const look = useEffectEvent(() => {
    const el = list.current;
    if (!el || isShort) return;
    measure(el, ids, measured);
    const { top } = el.getBoundingClientRect();
    const { innerHeight } = window;
    const span = spanBetween(currentTops(heldTops.current!, measured), -top - REACH * innerHeight, -top + (1 + REACH) * innerHeight);
    const focusedRow = drawnRows(el).find(({ row }) => row.contains(document.activeElement));
    const focused = focusedRow ? ids[focusedRow.index]! : null;
    if (window.scrollY > 0) {
      const row = drawnRows(el).find((drawn) => {
        const at = drawn.row.getBoundingClientRect();
        return at.bottom > 0 && at.top < window.innerHeight;
      })?.row;
      held.current = row ? { row, top: row.getBoundingClientRect().top } : null;
    }
    setInView((now) => (now.span[0] === span[0] && now.span[1] === span[1] && now.focused === focused ? now : { ...now, span, focused }));
  });
  const drawWhole = useEffectEvent((isWhole: boolean) => flushSync(() => setInView((now) => ({ ...now, isWhole }))));
  const topOf = useEffectEvent((row: number) => {
    const el = list.current!;
    const drawn = drawnRows(el).find(({ index }) => index === row);
    return drawn ? drawn.row.getBoundingClientRect().top : el.getBoundingClientRect().top + currentTops(heldTops.current!, measured)[row]!;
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
    // What stands above the rows can move them into the window without a scroll.
    sizes?.observe(document.body);
    return () => {
      stopping.abort();
      clearTimeout(resting);
      sizes?.disconnect();
    };
  }, []);

  const spans = isShort || inView.isWhole ? [[0, count] as const] : drawnSpans(count, spanWithin(inView.span, count), inView.focused === null ? -1 : ids.indexOf(inView.focused));
  const tops = currentTops(heldTops.current, measured);
  // A row drawn before keeps its element, so that a scroll draws only the rows that come into view.
  const key = [rows, renderRow];
  const before = key.every((part, i) => part === kept.current.key[i]) ? kept.current.drawn : new Map<string, ReactNode>();
  const drawn = new Map<string, ReactNode>();
  const items: ReactNode[] = [];
  let next = 0;
  for (const [from, to] of spans) {
    if (from > next) items.push(renderGap(`gap-${next}`, from - next, tops[from]! - tops[next]!));
    for (let i = from; i < to; i++) {
      const row = rows[i]!;
      const item = before.get(ids[i]!) ?? renderRow(row, isShort ? undefined : i);
      drawn.set(ids[i]!, item);
      items.push(item);
    }
    next = to;
  }
  kept.current = { key, drawn };
  return { list, items, isShort };
}

/** Rows drawn in part hold the page still themselves while those above the window take their true height; the browser would do it a second time. */
export const HOLDS_STILL = { overflowAnchor: 'none' } as const;
