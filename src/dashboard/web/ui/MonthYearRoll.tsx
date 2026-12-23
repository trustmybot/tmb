// The small window that picks a month and a year: two rolls scrolled by wheel, trackpad, touch or the
// arrow keys, each choosing the item in its middle band. The calendar follows as they turn.
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { MONTH_NAMES, monthAt, monthNumber, monthOf, yearOf } from './days.ts';

/** How long the rolls rest on a month after today before they turn back to today's. */
const SETTLE_MS = 250;

type RollItem = { label: string; after: boolean };

function Roll({ label, items, at, takesFocus = false, onPick }: { label: string; items: readonly RollItem[]; at: number; takesFocus?: boolean; onPick: (index: number) => void }) {
  const roll = useRef<HTMLDivElement>(null);
  const id = useId();
  const itemHeight = () => roll.current?.querySelector('[role="option"]')?.getBoundingClientRect().height ?? 0;
  const inBand = () => {
    const height = itemHeight();
    return height === 0 ? at : Math.min(items.length - 1, Math.max(0, Math.round(roll.current!.scrollTop / height)));
  };
  useLayoutEffect(() => {
    if (inBand() !== at) roll.current!.scrollTop = at * itemHeight();
  }, [at]);
  useLayoutEffect(() => {
    if (takesFocus) roll.current?.focus({ preventScroll: true });
  }, [takesFocus]);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: items.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (items[to]) onPick(to);
  };
  return (
    <div ref={roll} role="listbox" aria-label={label} tabIndex={0} aria-activedescendant={`${id}-${at}`} className="tmb-roll" onScroll={() => inBand() !== at && onPick(inBand())} onKeyDown={onKeyDown}>
      {items.map((item, i) => (
        <div key={item.label} id={`${id}-${i}`} role="option" aria-selected={i === at} aria-disabled={item.after || undefined} className="tmb-roll-item" onClick={() => onPick(i)}>
          {item.label}
        </div>
      ))}
    </div>
  );
}

export function MonthYearRoll({ month, today, firstYear, onChoose, onClose }: { month: string; today: string; firstYear: number; onChoose: (month: string) => void; onClose: (returnFocus: boolean) => void }) {
  const [turned, setTurned] = useState({ year: yearOf(month), month: monthNumber(month) });
  const frame = useRef<HTMLDivElement>(null);
  const thisMonth = monthOf(today);
  const thisYear = yearOf(today);
  const isAfter = monthAt(turned.year, turned.month) > thisMonth;
  const years = Array.from({ length: thisYear - firstYear + 1 }, (_, i) => firstYear + i);

  const turn = (change: Partial<typeof turned>) => {
    const next = { ...turned, ...change };
    setTurned(next);
    const chosen = monthAt(next.year, next.month);
    onChoose(chosen > thisMonth ? thisMonth : chosen);
  };

  useEffect(() => {
    if (!isAfter) return;
    const settle = setTimeout(() => setTurned({ year: thisYear, month: monthNumber(today) }), SETTLE_MS);
    return () => clearTimeout(settle);
  }, [isAfter, turned, thisYear, today]);

  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (!frame.current?.parentElement?.contains(e.target as Node)) onClose(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [onClose]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    onClose(true);
  };

  return (
    <div ref={frame} role="dialog" aria-label="Choose a month and a year" className="tmb-roll-window" onKeyDown={onKeyDown}>
      <Roll label="Month" takesFocus items={MONTH_NAMES.map((label, i) => ({ label, after: monthAt(turned.year, i + 1) > thisMonth }))} at={turned.month - 1} onPick={(i) => turn({ month: i + 1 })} />
      <Roll label="Year" items={years.map((year) => ({ label: String(year), after: false }))} at={turned.year - firstYear} onPick={(i) => turn({ year: firstYear + i })} />
    </div>
  );
}
