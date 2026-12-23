// The calendar's small roll windows: a month or a quarter beside a year, or one list of ranges. Each roll is
// scrolled by wheel, trackpad, touch or the arrow keys and holds the item in its middle band. The calendar follows
// a month as it turns; a range or a quarter is picked by a click on it or Enter.
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { MONTH_NAMES, monthAt, monthNumber, QUARTER_NAMES, quarterNumber, yearOf } from './days.ts';

/** How long the rolls rest on a month or a quarter after today before they turn back to today's. */
const SETTLE_MS = 250;

type RollItem = { label: string; after: boolean };

/** `onTurn` hears each item that reaches the band; `onPick`, when given, takes a click in its place. */
function Roll({ label, items, at, takesFocus = false, onTurn, onPick = onTurn }: { label: string; items: readonly RollItem[]; at: number; takesFocus?: boolean; onTurn: (index: number) => void; onPick?: (index: number) => void }) {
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
    if (items[to]) onTurn(to);
  };
  return (
    <div ref={roll} role="listbox" aria-label={label} tabIndex={0} aria-activedescendant={`${id}-${at}`} className="tmb-roll" onScroll={() => inBand() !== at && onTurn(inBand())} onKeyDown={onKeyDown}>
      {items.map((item, i) => (
        <div key={item.label} id={`${id}-${i}`} role="option" aria-selected={i === at} aria-disabled={item.after || undefined} className="tmb-roll-item" onClick={() => onPick(i)}>
          {item.label}
        </div>
      ))}
    </div>
  );
}

type Close = (returnFocus: boolean) => void;

function RollWindow({ name, onEnter, onClose, children }: { name: string; onEnter: () => void; onClose: Close; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);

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
    if (e.key === 'Enter') onEnter();
    else onClose(true);
  };

  return (
    <div ref={frame} role="dialog" aria-label={name} className="tmb-roll-window" onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}

/** A part of a year, its months or its quarters counted from 1. */
type YearPart = { year: number; part: number };

const isLater = (a: YearPart, b: YearPart) => a.year > b.year || (a.year === b.year && a.part > b.part);

/** `latest` is today's part of the year: a later one is struck through, never picked, and turned back from. */
function YearPartRoll({ partName, parts, opensAt, latest, firstYear, onTurn, onPick, onClose }: { partName: string; parts: readonly string[]; opensAt: YearPart; latest: YearPart; firstYear: number; onTurn?: (to: YearPart) => void; onPick?: (picked: YearPart) => void; onClose: Close }) {
  const [turned, setTurned] = useState(opensAt);
  const { year: latestYear, part: latestPart } = latest;
  const isAfter = isLater(turned, latest);
  const years = Array.from({ length: latestYear - firstYear + 1 }, (_, i) => firstYear + i);

  const turn = (change: Partial<YearPart>) => {
    const next = { ...turned, ...change };
    setTurned(next);
    onTurn?.(isLater(next, latest) ? latest : next);
  };
  const pick = onPick && ((part: number) => {
    const picked = { ...turned, part };
    if (!isLater(picked, latest)) onPick(picked);
  });

  useEffect(() => {
    if (!isAfter) return;
    const settle = setTimeout(() => setTurned({ year: latestYear, part: latestPart }), SETTLE_MS);
    return () => clearTimeout(settle);
  }, [isAfter, turned, latestYear, latestPart]);

  return (
    <RollWindow name={`Choose a ${partName.toLowerCase()} and a year`} onEnter={() => (pick ? pick(turned.part) : onClose(true))} onClose={onClose}>
      <Roll label={partName} takesFocus items={parts.map((label, i) => ({ label, after: isLater({ year: turned.year, part: i + 1 }, latest) }))} at={turned.part - 1} onTurn={(i) => turn({ part: i + 1 })} onPick={pick && ((i) => pick(i + 1))} />
      <Roll label="Year" items={years.map((year) => ({ label: String(year), after: false }))} at={turned.year - firstYear} onTurn={(i) => turn({ year: firstYear + i })} />
    </RollWindow>
  );
}

const monthPart = (month: string): YearPart => ({ year: yearOf(month), part: monthNumber(month) });

export function MonthYearRoll({ month, today, firstYear, onChoose, onClose }: { month: string; today: string; firstYear: number; onChoose: (month: string) => void; onClose: Close }) {
  return <YearPartRoll partName="Month" parts={MONTH_NAMES} opensAt={monthPart(month)} latest={monthPart(today)} firstYear={firstYear} onTurn={({ year, part }) => onChoose(monthAt(year, part))} onClose={onClose} />;
}

export function QuarterRoll({ today, firstYear, onPick, onClose }: { today: string; firstYear: number; onPick: (year: number, quarter: number) => void; onClose: Close }) {
  const current = { year: yearOf(today), part: quarterNumber(today) };
  return <YearPartRoll partName="Quarter" parts={QUARTER_NAMES} opensAt={current} latest={current} firstYear={firstYear} onPick={({ year, part }) => onPick(year, part)} onClose={onClose} />;
}

export function ListRoll({ label, items, opensAt, onPick, onClose }: { label: string; items: readonly string[]; opensAt: number; onPick: (index: number) => void; onClose: Close }) {
  const [at, setAt] = useState(opensAt);
  return (
    <RollWindow name={`Choose a range: ${label}`} onEnter={() => onPick(at)} onClose={onClose}>
      <Roll label={label} takesFocus items={items.map((item) => ({ label: item, after: false }))} at={at} onTurn={setAt} onPick={onPick} />
    </RollWindow>
  );
}
