// The rows of a long list or table, of which only those near the window are drawn. The others stand as empty elements as
// high as their rows were when last drawn, or as the rows are on average, so the page is as long as with every row.
import { type ReactNode, type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { drawnInPart, drawnSpans, REACH, type Span, spanWithin, useRowWatch, wholeBlocks } from '../ui/index.ts';

/** The height of a row before any is measured. */
const FIRST_GUESS_PX = 64;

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
  /** The ids of the rows whose heights say nothing of the others'. */
  unusual: ReadonlySet<string>;
  tops: Float64Array;
  /** The count of changes to the measured heights that `tops` holds. */
  changes: number;
}

const topsFor = <T,>(rows: readonly T[], idOf: (row: T) => string, isUnusual: (row: T) => boolean): Tops => ({ rows, ids: rows.map(idOf), unusual: new Set(rows.filter(isUnusual).map(idOf)), tops: new Float64Array(rows.length + 1), changes: -1 });

/** The tops as the measured heights now give them, written over the last ones: a scroll asks for them many times a second. */
function currentTops(held: Tops, measured: Measured): Float64Array {
  const { ids, unusual, tops } = held;
  if (held.changes === measured.changes) return tops;
  let known = 0;
  let sum = 0;
  for (const id of ids) {
    const height = measured.heights.get(id);
    if (height === undefined || unusual.has(id)) continue;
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
  return wholeBlocks(first, after, count);
}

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
  /** Whether a row is of another kind than most, such as the detail under one: its height then stays out of the average that rows not measured yet are given. */
  isUnusual?: (row: T) => boolean;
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
export function useRowsInView<T, E extends HTMLElement>({ rows, idOf, isUnusual = () => false, renderRow, renderGap, drawnWhole, drawnFirst, measured }: RowsInViewOptions<T>): { list: RefObject<E | null>; items: ReactNode[]; isShort: boolean } {
  const count = rows.length;
  const isShort = count <= drawnWhole;
  const list = useRef<E>(null);
  const [inView, setInView] = useState<InView>({ span: [0, drawnFirst], focused: null, isWhole: false });
  const kept = useRef<{ key: unknown[]; drawn: ReadonlyMap<string, ReactNode> }>({ key: [], drawn: new Map() });
  const heldTops = useRef<Tops>(null);
  if (heldTops.current?.rows !== rows) heldTops.current = topsFor(rows, idOf, isUnusual);
  const { ids } = heldTops.current;
  const held = useRef<{ row: Element; top: number } | null>(null);

  const look = () => {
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
  };
  const lookNow = useEffectEvent(look);
  const topOf = useEffectEvent((row: number) => {
    const el = list.current!;
    const drawn = drawnRows(el).find(({ index }) => index === row);
    return drawn ? drawn.row.getBoundingClientRect().top : el.getBoundingClientRect().top + currentTops(heldTops.current!, measured)[row]!;
  });

  useLayoutEffect(() => lookNow(), [rows]);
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
  useRowWatch(list, look, (isWhole) => setInView((now) => ({ ...now, isWhole })), isShort);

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
