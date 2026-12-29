// The calendar's small wheel picker windows: a month or a quarter beside a year, or one list of ranges. Each wheel
// picker is scrolled by mouse wheel, trackpad, touch or the arrow keys and holds the item in its middle band. The
// calendar follows a month once its wheel picker rests or closes; a range or a quarter is picked by a click on it or Enter.
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { MONTH_NAMES, monthAt, monthNumber, QUARTER_NAMES, quarterNumber, yearOf } from './days.ts';

/** How long a wheel picker rests on an item before its turn is told, and before it turns back from one after today to today's. */
const SETTLE_MS = 250;

/** `key` tells apart two items of one label; `title` is the whole label of an item its wheel picker may cut short; `mark` is drawn before the label, which says it in words. */
export type WheelPickerItem = { label: string; after: boolean; key?: string; title?: string; mark?: ReactNode };

/** `onTurn` hears each item that reaches the band; `onPick`, when given, takes a click in its place. */
export function WheelPicker({ label, items, at, takesFocus = false, onTurn, onPick = onTurn }: { label: string; items: readonly WheelPickerItem[]; at: number; takesFocus?: boolean; onTurn: (index: number) => void; onPick?: (index: number) => void }) {
  const wheelPicker = useRef<HTMLDivElement>(null);
  const id = useId();
  const itemHeight = () => wheelPicker.current?.querySelector('[role="option"]')?.getBoundingClientRect().height ?? 0;
  const inBand = () => {
    const height = itemHeight();
    return height === 0 ? at : Math.min(items.length - 1, Math.max(0, Math.round(wheelPicker.current!.scrollTop / height)));
  };
  useLayoutEffect(() => {
    if (inBand() !== at) wheelPicker.current!.scrollTop = at * itemHeight();
  }, [at]);
  useLayoutEffect(() => {
    if (takesFocus) wheelPicker.current?.focus({ preventScroll: true });
  }, [takesFocus]);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: items.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (items[to]) onTurn(to);
  };
  return (
    <div ref={wheelPicker} role="listbox" aria-label={label} tabIndex={0} aria-activedescendant={`${id}-${at}`} className="tmb-wheel-picker" onScroll={() => inBand() !== at && onTurn(inBand())} onKeyDown={onKeyDown}>
      {items.map((item, i) => (
        <div key={item.key ?? item.label} id={`${id}-${i}`} role="option" aria-selected={i === at} aria-disabled={item.after || undefined} title={item.title} data-marked={item.mark ? '' : undefined} className="tmb-wheel-picker-item" onClick={() => onPick(i)}>
          {item.mark}
          {item.mark ? <span className="min-w-0 truncate">{item.label}</span> : item.label}
        </div>
      ))}
    </div>
  );
}

type Close = (returnFocus: boolean) => void;

/** With `staysOnPress` a press outside leaves it open, for an opener that closes it by a rule of its own. */
export function WheelPickerWindow({ name, onEnter, onClose, staysOnPress = false, children }: { name: string; onEnter: () => void; onClose: Close; staysOnPress?: boolean; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (staysOnPress) return;
    const onPointer = (e: PointerEvent) => {
      if (!frame.current?.parentElement?.contains(e.target as Node)) onClose(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [onClose, staysOnPress]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Enter') onEnter();
    else onClose(true);
  };

  return (
    <div ref={frame} role="dialog" aria-label={name} className="tmb-wheel-picker-window" onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}

/** A part of a year, its months or its quarters counted from 1. */
type YearPart = { year: number; part: number };

const isLater = (a: YearPart, b: YearPart) => a.year > b.year || (a.year === b.year && a.part > b.part);

/**
 * `latest` is today's part of the year: a later one is struck through, never picked, and turned back from.
 * `onTurn` hears a turn once, when the wheel pickers have rested for `SETTLE_MS` or close before that.
 */
function YearPartWheelPicker({ partName, parts, opensAt, latest, firstYear, onTurn, onPick, onClose }: { partName: string; parts: readonly string[]; opensAt: YearPart; latest: YearPart; firstYear: number; onTurn?: (to: YearPart) => void; onPick?: (picked: YearPart) => void; onClose: Close }) {
  const [turned, setTurned] = useState(opensAt);
  const { year: latestYear, part: latestPart } = latest;
  const isAfter = isLater(turned, latest);
  const years = Array.from({ length: latestYear - firstYear + 1 }, (_, i) => firstYear + i);

  const turn = (change: Partial<YearPart>) => {
    setTurned({ ...turned, ...change });
  };
  const pick = onPick && ((part: number) => {
    const picked = { ...turned, part };
    if (!isLater(picked, latest)) onPick(picked);
  });

  const rested = useRef(opensAt);
  const rest = useRef(() => {});
  rest.current = () => {
    const to = isAfter ? { year: latestYear, part: latestPart } : turned;
    if (isAfter) setTurned(to);
    if (to.year === rested.current.year && to.part === rested.current.part) return;
    rested.current = to;
    onTurn?.(to);
  };
  useEffect(() => {
    const settle = setTimeout(() => rest.current(), SETTLE_MS);
    return () => clearTimeout(settle);
  }, [turned]);
  useEffect(() => () => rest.current(), []);

  return (
    <WheelPickerWindow name={`Choose a ${partName.toLowerCase()} and a year`} onEnter={() => (pick ? pick(turned.part) : onClose(true))} onClose={onClose}>
      <WheelPicker label={partName} takesFocus items={parts.map((label, i) => ({ label, after: isLater({ year: turned.year, part: i + 1 }, latest) }))} at={turned.part - 1} onTurn={(i) => turn({ part: i + 1 })} onPick={pick && ((i) => pick(i + 1))} />
      <WheelPicker label="Year" items={years.map((year) => ({ label: String(year), after: false }))} at={turned.year - firstYear} onTurn={(i) => turn({ year: firstYear + i })} />
    </WheelPickerWindow>
  );
}

const monthPart = (month: string): YearPart => ({ year: yearOf(month), part: monthNumber(month) });

export function MonthYearWheelPicker({ month, today, firstYear, onChoose, onClose }: { month: string; today: string; firstYear: number; onChoose: (month: string) => void; onClose: Close }) {
  return <YearPartWheelPicker partName="Month" parts={MONTH_NAMES} opensAt={monthPart(month)} latest={monthPart(today)} firstYear={firstYear} onTurn={({ year, part }) => onChoose(monthAt(year, part))} onClose={onClose} />;
}

export function QuarterWheelPicker({ today, firstYear, onPick, onClose }: { today: string; firstYear: number; onPick: (year: number, quarter: number) => void; onClose: Close }) {
  const current = { year: yearOf(today), part: quarterNumber(today) };
  return <YearPartWheelPicker partName="Quarter" parts={QUARTER_NAMES} opensAt={current} latest={current} firstYear={firstYear} onPick={({ year, part }) => onPick(year, part)} onClose={onClose} />;
}

export function ListWheelPicker({ label, items, opensAt, onPick, onClose }: { label: string; items: readonly string[]; opensAt: number; onPick: (index: number) => void; onClose: Close }) {
  const [at, setAt] = useState(opensAt);
  return (
    <WheelPickerWindow name={`Choose a range: ${label}`} onEnter={() => onPick(at)} onClose={onClose}>
      <WheelPicker label={label} takesFocus items={items.map((item) => ({ label: item, after: false }))} at={at} onTurn={setAt} onPick={onPick} />
    </WheelPickerWindow>
  );
}
