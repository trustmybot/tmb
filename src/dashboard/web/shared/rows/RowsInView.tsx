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
const BLOCK = 10;
/** The height of a row before any is measured. */
const FIRST_GUESS_PX = 64;

/** Rows from `from` up to and without `to`. */
export type Span = readonly [from: number, to: number];

/** What a row says of its place when not every row is drawn, for a screen reader. */
export type RowPlace = { 'aria-posinset': number; 'aria-setsize': number };

/** The rows' heights by id at one width of the list, kept while the page is open, so that coming back to a list finds it as long as it was left. */
const measured = { width: 0, heights: new Map<string, number>() };

/** Where each row starts, from the list's top, and last where the list ends. */
function rowTops(rows: readonly Row[]): number[] {
  const known = rows.map((row) => measured.heights.get(rowId(row)));
  const heights = known.filter((height) => height !== undefined);
  const usual = heights.length === 0 ? FIRST_GUESS_PX : heights.reduce((sum, height) => sum + height, 0) / heights.length;
  const tops = [0];
  for (const height of known) tops.push(tops.at(-1)! + (height ?? usual));
  return tops;
}

/** The whole blocks of rows that stand between two heights of the list. */
export function spanBetween(tops: readonly number[], from: number, to: number): Span {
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

function measure(list: HTMLElement, rows: readonly Row[]): void {
  const { width } = list.getBoundingClientRect();
  if (width !== measured.width) {
    measured.width = width;
    measured.heights.clear();
  }
  for (const drawn of drawnRows(list)) {
    const row = rows[indexOf(drawn)];
    const { height } = drawn.getBoundingClientRect();
    if (row && height > 0) measured.heights.set(rowId(row), height);
  }
}

/** Where the browser does not hold the page still by itself while rows above the window take their true height. */
const holdsStill = () => typeof CSS !== 'undefined' && CSS.supports?.('overflow-anchor', 'auto');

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
  const [inView, setInView] = useState<InView>({ span: [0, 2 * BLOCK], focused: null, isWhole: false });
  const kept = useRef<{ key: unknown[]; drawn: ReadonlyMap<string, ReactNode> }>({ key: [], drawn: new Map() });
  const held = useRef<{ row: Element; top: number } | null>(null);

  const look = useEffectEvent(() => {
    const el = list.current;
    if (!el || isShort) return;
    measure(el, rows);
    const { top } = el.getBoundingClientRect();
    const reach = window.innerHeight;
    const span = spanBetween(rowTops(rows), -top - reach, -top + 2 * reach);
    const focusedRow = drawnRows(el).find((row) => row.contains(document.activeElement));
    const focused = focusedRow ? rowId(rows[indexOf(focusedRow)]!) : null;
    if (!holdsStill() && window.scrollY > 0) {
      const row = drawnRows(el).find((drawn) => drawn.getBoundingClientRect().bottom > 0);
      held.current = row ? { row, top: row.getBoundingClientRect().top } : null;
    }
    setInView((now) => (now.span[0] === span[0] && now.span[1] === span[1] && now.focused === focused ? now : { ...now, span, focused }));
  });
  const drawWhole = useEffectEvent((isWhole: boolean) => flushSync(() => setInView((now) => ({ ...now, isWhole }))));
  const topOf = useEffectEvent((row: number) => {
    const el = list.current!;
    const drawn = drawnRows(el).find((other) => indexOf(other) === row);
    return drawn ? drawn.getBoundingClientRect().top : el.getBoundingClientRect().top + rowTops(rows)[row]!;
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
    const again = () => look();
    window.addEventListener('scroll', again, heard);
    window.addEventListener('resize', again, heard);
    list.current!.addEventListener('focusin', again, heard);
    window.addEventListener('beforeprint', () => drawWhole(true), heard);
    window.addEventListener('afterprint', () => drawWhole(false), heard);
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(again);
    sizes?.observe(list.current!);
    return () => {
      stopping.abort();
      sizes?.disconnect();
    };
  }, []);

  const spans = isShort || inView.isWhole ? [[0, count] as const] : drawnSpans(count, spanWithin(inView.span, count), inView.focused === null ? -1 : rows.findIndex((row) => rowId(row) === inView.focused));
  const tops = rowTops(rows);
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
      const item = before.get(rowId(row)) ?? renderRow(row, isShort ? undefined : { 'aria-posinset': i + 1, 'aria-setsize': count });
      drawn.set(rowId(row), item);
      items.push(item);
    }
    next = to;
  }
  kept.current = { key, drawn };
  return (
    <ul ref={list} role="list">
      {items}
    </ul>
  );
}
