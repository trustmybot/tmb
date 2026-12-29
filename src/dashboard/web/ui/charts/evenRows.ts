// The equally tall rows of a chart, of which a long one draws only those near the window. The picture keeps its full
// height and every row its place, so nothing stands in for the rows left out.
import { type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { drawnSpans, joinedSpans, REACH, type Span, spanWithin, useRowWatch, wholeBlocks } from '../rowsNear.ts';

/** With at most this many rows, every one is drawn. */
export const DRAWN_WHOLE = 60;
/** How many rows a longer chart draws before the page is looked at. */
export const DRAWN_FIRST = 20;

interface EvenRows {
  /** The rows' keys; a drawn row carries its own as `data-item`. */
  keys: readonly string[];
  /** The places of the rows that hold something Tab stops at, in order. */
  stops: readonly number[];
  rowHeight: number;
}

/** The rows Tab comes to from outside the chart, and those it goes to from row `focused`: a row beside it may hold nothing to stop at. */
function tabbedTo(stops: readonly number[], focused: number): number[] {
  const beside = focused === -1 ? [] : [stops.filter((stop) => stop < focused).at(-1), stops.find((stop) => stop > focused)];
  return [stops[0], stops.at(-1), ...beside].filter((row) => row !== undefined);
}

/** The rows to draw of those that fill `picture` from its top; `isWhole` when that is every row, as in a short chart and on paper. */
export function useEvenRows<E extends Element>({ keys, stops, rowHeight }: EvenRows): { picture: RefObject<E | null>; spans: readonly Span[]; isWhole: boolean } {
  const count = keys.length;
  const isShort = count <= DRAWN_WHOLE;
  const picture = useRef<E>(null);
  const [inView, setInView] = useState<{ span: Span; focused: string | null; isWhole: boolean }>({ span: [0, DRAWN_FIRST], focused: null, isWhole: false });
  const look = () => {
    if (!picture.current || isShort) return;
    const { top } = picture.current.getBoundingClientRect();
    const rowAt = (y: number) => Math.min(count, Math.max(0, y / rowHeight));
    const span = wholeBlocks(rowAt(-top - REACH * window.innerHeight), rowAt(-top + (1 + REACH) * window.innerHeight), count);
    const { activeElement } = document;
    const focused = picture.current.contains(activeElement) ? (activeElement!.closest('[data-item]')?.getAttribute('data-item') ?? null) : null;
    setInView((now) => (now.span[0] === span[0] && now.span[1] === span[1] && now.focused === focused ? now : { ...now, span, focused }));
  };
  const lookNow = useEffectEvent(look);
  useLayoutEffect(() => lookNow(), [keys, rowHeight]);
  useRowWatch(picture, look, (isWhole) => setInView((now) => ({ ...now, isWhole })), isShort);

  if (isShort || inView.isWhole) return { picture, spans: [[0, count]], isWhole: true };
  const focused = inView.focused === null ? -1 : keys.indexOf(inView.focused);
  const tabbed = tabbedTo(stops, focused).map((row): Span => [row, row + 1]);
  return { picture, spans: joinedSpans([...drawnSpans(count, spanWithin(inView.span, count), focused), ...tabbed]), isWhole: false };
}
