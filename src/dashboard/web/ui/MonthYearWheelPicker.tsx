// The calendar's small wheel picker windows: a month or a quarter beside a year, or one list of ranges. Each wheel
// picker is scrolled by mouse wheel, trackpad, touch or the arrow keys and holds the item in its middle band. The
// calendar follows a month once its wheel picker rests or closes; a range or a quarter is picked by a click on it or Enter.
// The menus of one choice and the filters use the same wheel picker and window, looping past both ends.
import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { MONTH_NAMES, monthAt, monthNumber, QUARTER_NAMES, quarterNumber, yearOf } from './days.ts';

/** How long a wheel picker rests on an item before its turn is told, and before it turns back from one after today to today's. */
const SETTLE_MS = 250;

/** How many rows a menu of looping wheel pickers shows, and how many when one of its wheel pickers has fewer options than that. */
const LOOP_ROWS = 5;
const LOOP_ROWS_FEW = 3;

/** How many rows a looping wheel picker repeats above and below its options: enough for one turn, since the scroll place moves back to the options only as it rests or nears an end. */
const REPEATED_ROWS = 30;

/** The rows a menu of looping wheel pickers shows, from how many options each has, so that none is seen twice at once. Settled as the menu opens: a wheel picker narrowed later to fewer options than rows shows them once each. */
export const loopRows = (optionCounts: readonly number[]) => (optionCounts.every((count) => count >= LOOP_ROWS) ? LOOP_ROWS : LOOP_ROWS_FEW);

const wrapped = (index: number, count: number) => ((index % count) + count) % count;

/** `key` tells apart two items of one label; `title` is the whole label of an item its wheel picker may cut short; `mark` is drawn before the label, which says it in words; `count` stands after it. */
export type WheelPickerItem = { label: string; after: boolean; key?: string; title?: string; mark?: ReactNode; count?: number };

/**
 * `onTurn` hears each item that reaches the band; `onPick`, when given, takes a click in its place. With `rows`, the
 * number its window shows, it loops when it has as many items: rows for the eye only repeat the items past both ends.
 */
export function WheelPicker({ label, items, at, rows, takesFocus = false, onTurn, onPick = onTurn }: { label: string; items: readonly WheelPickerItem[]; at: number; rows?: number; takesFocus?: boolean; onTurn: (index: number) => void; onPick?: (index: number) => void }) {
  const wheelPicker = useRef<HTMLDivElement>(null);
  const id = useId();
  const loops = rows !== undefined && items.length >= rows;
  const rowsAbove = loops ? REPEATED_ROWS : 0;
  const itemHeight = () => wheelPicker.current?.querySelector('[role="option"]')?.getBoundingClientRect().height ?? 0;
  const rowInBand = () => Math.round(wheelPicker.current!.scrollTop / itemHeight());
  const inBand = () => {
    if (itemHeight() === 0) return at;
    return loops ? wrapped(rowInBand() - rowsAbove, items.length) : Math.min(items.length - 1, Math.max(0, rowInBand()));
  };
  const place = () => {
    wheelPicker.current!.scrollTop = (rowsAbove + at) * itemHeight();
  };
  useLayoutEffect(place, [loops, items.length]);
  useLayoutEffect(() => {
    if (inBand() !== at) place();
  }, [at]);
  useLayoutEffect(() => {
    if (takesFocus) wheelPicker.current?.focus({ preventScroll: true });
  }, [takesFocus]);

  /** Moves the scroll place from a repeated row to the item it repeats, which looks the same. */
  const leaveRepeatedRows = () => {
    if (!loops || itemHeight() === 0) return;
    const offset = rowsAbove + inBand() - rowInBand();
    if (offset !== 0) wheelPicker.current!.scrollTop += offset * itemHeight();
  };
  const onScroll = () => {
    const turnedTo = inBand();
    if (turnedTo !== at) onTurn(turnedTo);
    if (!loops) return;
    const row = rowInBand();
    if (row < rows || row >= 2 * REPEATED_ROWS + items.length - rows) leaveRepeatedRows();
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: items.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const turnedTo = loops ? wrapped(to, items.length) : to;
    if (items[turnedTo]) onTurn(turnedTo);
  };

  const content = ({ label: name, mark, count }: WheelPickerItem) => (
    <>
      {mark}
      <span className="min-w-0 truncate">{name}</span>
      {count !== undefined && <span className="tmb-menu-count">{count}</span>}
    </>
  );
  const repeated = (firstIndex: number) =>
    loops &&
    Array.from({ length: REPEATED_ROWS }, (_, row) => {
      const i = wrapped(firstIndex + row, items.length);
      const item = items[i]!;
      return (
        <div key={`repeated ${firstIndex + row}`} aria-hidden="true" data-repeats-selected={i === at ? '' : undefined} title={item.title} className="tmb-wheel-picker-item" onClick={() => onPick(i)}>
          {content(item)}
        </div>
      );
    });
  return (
    <div ref={wheelPicker} role="listbox" aria-label={label} tabIndex={0} aria-activedescendant={`${id}-${at}`} className="tmb-wheel-picker" onScroll={onScroll} onScrollEnd={leaveRepeatedRows} onKeyDown={onKeyDown}>
      {repeated(-REPEATED_ROWS)}
      {items.map((item, i) => (
        <div key={item.key ?? item.label} id={`${id}-${i}`} role="option" aria-selected={i === at} aria-disabled={item.after || undefined} title={item.title} className="tmb-wheel-picker-item" onClick={() => onPick(i)}>
          {content(item)}
        </div>
      ))}
      {repeated(items.length)}
    </div>
  );
}

type Close = (returnFocus: boolean) => void;

/** With `staysOnPress` a press outside leaves it open, for an opener that closes it by a rule of its own; `rows` is how many rows its looping wheel pickers show. */
export function WheelPickerWindow({ name, rows, onEnter, onClose, staysOnPress = false, children }: { name: string; rows?: number; onEnter: () => void; onClose: Close; staysOnPress?: boolean; children: ReactNode }) {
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

  /** A press on the words around the wheel pickers would leave the focus nowhere, and Enter and Escape unheard. */
  const keepFocus = (e: ReactMouseEvent) => {
    if (!(e.target as Element).closest('[role="listbox"]')) e.preventDefault();
  };

  return (
    <div ref={frame} role="dialog" aria-label={name} className="tmb-wheel-picker-window" style={rows === undefined ? undefined : ({ '--tmb-wheel-picker-rows': rows } as CSSProperties)} onKeyDown={onKeyDown} onMouseDown={keepFocus}>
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
