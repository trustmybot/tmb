// How a chart takes the height its card has left: a card in full screen measures what its content leaves of the
// window, and each chart of a fixed height draws itself that much taller, up to what its own marks can use.
import { createContext, type RefObject, useContext, useLayoutEffect, useState } from 'react';

const SpareHeight = createContext(0);
export const SpareHeightProvider = SpareHeight.Provider;

/** How much taller than usual a chart may draw itself; 0 outside full screen. */
export const useSpareHeight = () => useContext(SpareHeight);

/** On a chart that can grow: how much taller than usual it is drawn now. */
export const GROWN = 'data-grown';

export interface GrownChart {
  top: number;
  grown: number;
}

/** What each row of charts can take of `room`, given `used`, the height the content takes now: charts beside each other share their row's. */
export function spareHeightOf(room: number, used: number, charts: readonly GrownChart[]): number {
  const rows = new Map<number, number>();
  for (const { top, grown } of charts) rows.set(Math.round(top), Math.max(rows.get(Math.round(top)) ?? 0, grown));
  if (rows.size === 0) return 0;
  const usual = used - [...rows.values()].reduce((sum, grown) => sum + grown, 0);
  return Math.max(0, Math.floor((room - usual) / rows.size));
}

const heightOf = (el: Element) => el.getBoundingClientRect().height;

/** The spare height of `card`, a box that scrolls its children, for as long as it is `active`. */
export function useMeasuredSpareHeight(card: RefObject<HTMLElement | null>, active: boolean): number {
  const [spare, setSpare] = useState(0);
  useLayoutEffect(() => {
    const box = card.current;
    if (!active || !box) return;
    const parts = [...box.children];
    const measure = () => {
      const charts = [...box.querySelectorAll(`[${GROWN}]`)].map((chart) => ({ top: chart.getBoundingClientRect().top, grown: Number(chart.getAttribute(GROWN)) }));
      setSpare(spareHeightOf(box.clientHeight, Math.ceil(parts.reduce((sum, part) => sum + heightOf(part), 0)), charts));
    };
    measure();
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    for (const el of [box, ...parts]) sizes?.observe(el);
    return () => sizes?.disconnect();
  }, [card, active]);
  return active ? spare : 0;
}
