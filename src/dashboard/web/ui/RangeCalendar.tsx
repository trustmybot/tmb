// The dashboard's one date-range picker: four levels of ready-made ranges, two months side by side, and a numbered
// list of the periods picked. Nothing is applied before Save. A period is told by its number, on its first day and
// in the list, and by its pattern, on its days and in the list, its colour only repeating them. Pointing changes the days' attributes, never the elements themselves.
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon, XIcon } from '@primer/octicons-react';
import { type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from './Button.tsx';
import { barStyle, SeriesPatterns, Swatch } from './charts/parts.tsx';
import { type SeriesLook, svgId } from './charts/series.ts';
import { addDays, addMonths, type DaySpan, daysIn, dayWords, firstOfMonth, monthAt, monthOf, monthWeeks, monthWords, quarterSpan, sameDayMonthsOn, spanWords, WEEKDAY_NAMES, weekStart, yearOf } from './days.ts';
import { ListWheelPicker, MonthYearWheelPicker, QuarterWheelPicker } from './MonthYearWheelPicker.tsx';
import { addPeriod, type DayPaint, type DayPart, type FixedRange, levelPick, paintDay, partOn, periodColour, periodLook, type PickedPeriod, pickDay, pickPeriod, type Picking, QUARTER_LEVEL, RANGE_LEVELS, type RangeLevel, removePeriod, spanOf, startPicking, wholePeriods } from './rangePicking.ts';

export interface RangeCalendarProps {
  /** The last day that can be picked, as YYYY-MM-DD. */
  today: string;
  /** The record's first day, whose year is the first the year wheel picker offers; null while it is not known. */
  firstDay: string | null;
  fixed: readonly FixedRange[];
  /** The periods in force, in their order. */
  periods: readonly PickedPeriod[];
  /** The most periods that can be picked; with one, no "Add a period" is shown. */
  max: number;
  /** Said once `max` periods are picked: why no other can be added. */
  fullReason: string;
  onSave: (periods: PickedPeriod[]) => void;
}

type Pointed = { day: string } | { slot: number } | null;

const PART_WORDS: Record<DayPart, string> = { start: 'first day of ', end: 'last day of ', single: 'the one day of ', between: 'in ' };

const periodName = (slot: number) => `Period ${slot + 1}`;
const datesWords = ({ from, to }: DaySpan) => (from === null ? `Through ${dayWords(to)}` : spanWords(from, to));

function countWords({ from, to }: DaySpan): string {
  if (from === null) return '';
  const days = daysIn(from, to);
  return `${days.toLocaleString('en-US')} ${days === 1 ? 'day' : 'days'}`;
}

/** The day each arrow or page key moves to from `day`. */
const dayMoves = (day: string): Record<string, string> => ({
  ArrowLeft: addDays(day, -1),
  ArrowRight: addDays(day, 1),
  ArrowUp: addDays(day, -7),
  ArrowDown: addDays(day, 7),
  Home: weekStart(day),
  End: addDays(weekStart(day), 6),
  PageUp: sameDayMonthsOn(day, -1),
  PageDown: sameDayMonthsOn(day, 1),
});

const dayUnder = (target: EventTarget) => (target as Element).closest<HTMLButtonElement>('[data-day]:not(:disabled)')?.dataset['day'] ?? null;

function noteOn({ slots, active, pivot }: Picking, max: number, fullReason: string): string | null {
  if (pivot !== null) return `Pick the other end of ${periodName(active)} to save it, or ${dayWords(pivot)} again to cancel.`;
  if (slots.every((slot) => slot === null)) return 'Pick a first day, or press Days, Week, Month or Quarter.';
  if (slots[active] === null) return `${periodName(active)} has no days yet: pick them, or save without it.`;
  return max > 1 && slots.length >= max ? fullReason : null;
}

/** How far down a day a pattern's shape starts: half its stroke, so an outline runs along the band's head. */
const BAND_HEAD = 0.75;
/** The same on a day filled with the period's colour: the fill shows above the outline too, or a white line would pass for the popover behind it. */
const END_HEAD = 4;

/** A period's look on a day filled with its own colour, where only the numeral's colour shows. */
const endLook = (slot: number): SeriesLook => ({ ...periodLook(slot), colour: 'var(--tmb-period-numeral)' });

/**
 * The patterns of the periods on one day, over its band and clear of its number, `prefix` naming their fills and
 * `lookOf` giving the look those were made from, whose colour an outline is drawn in, `head` px down the day. Each
 * shape runs past the day's sides and foot, so an outlined period keeps the line along its head alone.
 */
function DayPattern({ paint, prefix, lookOf, head }: { paint: readonly DayPaint[]; prefix: string; lookOf: (slot: number) => SeriesLook; head: number }) {
  const share = 100 / paint.length;
  return (
    <svg className="tmb-day-pattern" aria-hidden="true">
      {paint.map(({ slot }, i) => {
        const look = lookOf(slot);
        if (look.pattern === 'solid') return null;
        return (
          <svg key={slot} data-day-pattern={look.pattern} y={`${i * share}%`} height={`${share}%`}>
            <rect x="-10%" y={look.pattern === 'outline' ? head : BAND_HEAD} width="120%" height="200%" style={barStyle(prefix, slot, look)} />
          </svg>
        );
      })}
    </svg>
  );
}

export function RangeCalendar({ today, firstDay, fixed, periods, max, fullReason, onSave }: RangeCalendarProps) {
  const [picking, setPicking] = useState<Picking>(() => startPicking(periods));
  const [pointed, setPointed] = useState<Pointed>(null);
  const { slots, active, pivot } = picking;
  const spans = slots.map((slot) => slot && spanOf(slot, fixed));
  const thisMonth = monthOf(today);
  const latestLeft = addMonths(thisMonth, -1);
  const [left, setLeft] = useState(() => addMonths(monthOf(spans[active]?.to ?? today), -1));
  const [cursor, setCursor] = useState(today);
  const [wheelPickerAt, setWheelPickerAt] = useState<number | RangeLevel | null>(null);
  const calendar = useRef<HTMLDivElement>(null);
  const months = useRef<HTMLDivElement>(null);
  const cursorTakesFocus = useRef(false);
  const noteId = useId();
  const patterns = svgId(useId());
  const [onBand, onEnd] = [`${patterns}-band`, `${patterns}-end`];

  const shown = [left, addMonths(left, 1)];
  const earliest = [firstDay, ...spans.map((span) => span?.from), firstOfMonth(left)].reduce<string>((min, day) => (day && day < min ? day : min), today);
  const firstYear = yearOf(earliest);
  const showLeft = (month: string) => setLeft(month > latestLeft ? latestLeft : month);
  const atStart = left <= monthAt(firstYear, 1);
  const atEnd = left >= latestLeft;

  const pointedDay = pointed && 'day' in pointed ? pointed.day : null;
  const slotUnder = pointed && 'slot' in pointed ? pointed.slot : pointedDay === null ? undefined : paintDay(pointedDay, spans, null)[0]?.slot;
  const highlighted = pivot === null ? (slotUnder ?? null) : null;
  const preview = pivot && pointedDay ? { from: pivot < pointedDay ? pivot : pointedDay, to: pivot < pointedDay ? pointedDay : pivot } : null;
  const painted = pivot === null ? spans : spans.map((span, slot) => (slot === active ? { from: pivot, to: pivot } : span));

  const tabStop = shown.includes(monthOf(cursor)) ? cursor : shown[1] === thisMonth ? today : firstOfMonth(shown[1]!);
  useEffect(() => {
    if (!cursorTakesFocus.current) return;
    cursorTakesFocus.current = false;
    months.current?.querySelector<HTMLElement>(`[data-day="${tabStop}"]`)?.focus();
  });

  const pick = (day: string) => {
    setCursor(day);
    setPicking(pickDay(picking, day, fixed));
  };
  const choose = (period: PickedPeriod) => {
    setPicking(pickPeriod(picking, period));
    const last = monthOf(spanOf(period, fixed).to);
    if (!shown.includes(last)) showLeft(addMonths(last, -1));
    closeWheelPicker(true);
  };
  const remove = (slot: number) => {
    cursorTakesFocus.current = true;
    setPointed(null);
    setPicking(removePeriod(picking, slot));
  };

  const onDayKey = (e: ReactKeyboardEvent) => {
    const day = dayUnder(e.target);
    const to = day && dayMoves(day)[e.key];
    if (!to) return;
    e.preventDefault();
    const next = to > today ? today : to;
    if (yearOf(next) < firstYear) return;
    cursorTakesFocus.current = true;
    setCursor(next);
    if (next < firstOfMonth(shown[0]!)) showLeft(monthOf(next));
    else if (monthOf(next) > shown[1]!) showLeft(addMonths(monthOf(next), -1));
  };
  const onDayOver = (e: ReactPointerEvent) => {
    const day = dayUnder(e.target);
    if (day !== pointedDay) setPointed(day === null ? null : { day });
  };
  const onDayFocus = (e: ReactFocusEvent) => {
    const day = dayUnder(e.target);
    if (day !== null && e.target.matches(':focus-visible')) setPointed({ day });
  };
  const unpoint = () => setPointed(null);
  const closeWheelPicker = useCallback((returnFocus: boolean) => {
    if (returnFocus) calendar.current?.querySelector<HTMLElement>('[aria-haspopup="dialog"][aria-expanded="true"]')?.focus();
    setWheelPickerAt(null);
  }, []);

  const note = noteOn(picking, max, fullReason);
  const whole = wholePeriods(picking);
  const cannotSave = pivot !== null || whole.length === 0;
  const cannotAdd = pivot !== null || slots[active] === null || slots.length >= max;

  const dayButton = (day: string) => {
    const paint = paintDay(day, painted, highlighted);
    const [first, second = first] = paint;
    const part = first && (first.part === second!.part ? first.part : 'single');
    const opening = day === firstOfMonth(shown[0]!);
    const numbered = painted.flatMap((span, slot) => {
      const part = span && partOn(day, span);
      return part && (part === 'start' || part === 'single' || opening) ? [slot + 1] : [];
    });
    const said = painted.flatMap((span, slot) => {
      const part = span && partOn(day, span);
      return part ? [(day === pivot ? 'one end of ' : PART_WORDS[part]) + periodName(slot)] : [];
    });
    return (
      <button
        type="button"
        className="tmb-day"
        data-day={day}
        disabled={day > today}
        tabIndex={day === tabStop ? 0 : -1}
        aria-label={[dayWords(day), ...said].join(', ')}
        aria-current={day === today ? 'date' : undefined}
        data-part={part}
        data-top={first && periodColour(first.slot)}
        data-bottom={second && periodColour(second.slot)}
        data-faded={first?.faded || undefined}
        data-preview={(preview && partOn(day, preview)) ?? undefined}
        onClick={() => pick(day)}
      >
        {first && <DayPattern paint={paint} {...(part === 'between' || first.faded ? { prefix: onBand, lookOf: periodLook, head: BAND_HEAD } : { prefix: onEnd, lookOf: endLook, head: END_HEAD })} />}
        <span className="tmb-day-number">{Number(day.slice(8, 10))}</span>
        <span className="tmb-day-period" aria-hidden="true">
          {numbered.join(' ')}
        </span>
      </button>
    );
  };

  const step = (by: -1 | 1, blocked: boolean) => (
    <button type="button" className="tmb-calendar-step" aria-label={by < 0 ? 'Previous month' : 'Next month'} aria-disabled={blocked || undefined} onClick={() => !blocked && showLeft(addMonths(left, by))}>
      {by < 0 ? <ChevronLeftIcon size={16} aria-hidden="true" /> : <ChevronRightIcon size={16} aria-hidden="true" />}
    </button>
  );

  const looks = slots.map((_, slot) => periodLook(slot));
  const picked = levelPick(slots[active], fixed, today);
  const activePeriod = slots[active];
  const activeFixed = activePeriod && 'fixed' in activePeriod ? activePeriod.fixed : null;
  const levelWheelPicker = (level: RangeLevel) => {
    if (level === QUARTER_LEVEL) return <QuarterWheelPicker today={today} firstYear={firstYear} onPick={(year, quarter) => choose(quarterSpan(year, quarter, today))} onClose={closeWheelPicker} />;
    const ranges = fixed.filter((range) => range.level === level);
    const at = picked?.level === level ? ranges.findIndex(({ label }) => label === picked.label) : 0;
    return <ListWheelPicker label={level} items={ranges.map(({ label }) => label)} opensAt={at} onPick={(i) => choose({ fixed: ranges[i]!.key })} onClose={closeWheelPicker} />;
  };

  return (
    <div ref={calendar} className="tmb-calendar" data-calendar="" onKeyDown={(e) => e.key.startsWith('Arrow') && e.stopPropagation()}>
      <svg className="tmb-calendar-patterns" width={0} height={0} aria-hidden="true">
        <SeriesPatterns prefix={onBand} looks={looks} />
        <SeriesPatterns prefix={onEnd} looks={slots.map((_, slot) => endLook(slot))} />
      </svg>
      <div role="group" aria-label={slots.length > 1 ? `Fixed ranges for ${periodName(active)}` : 'Fixed ranges'} className="tmb-calendar-fixed">
        {RANGE_LEVELS.map((level) => (
          <div key={level} className="tmb-calendar-level">
            <Button size="small" aria-pressed={picked?.level === level} aria-haspopup="dialog" aria-expanded={wheelPickerAt === level} data-range-level={level} onClick={() => setWheelPickerAt(wheelPickerAt === level ? null : level)}>
              {picked?.level === level ? `${level}: ${picked.label}` : level}
            </Button>
            {wheelPickerAt === level && levelWheelPicker(level)}
          </div>
        ))}
      </div>
      <div ref={months} className="tmb-calendar-months" data-picking={pivot === null ? undefined : ''} onPointerOver={onDayOver} onPointerLeave={unpoint} onFocus={onDayFocus} onBlur={unpoint} onKeyDown={onDayKey}>
        {shown.map((month, at) => (
          <div key={at} className="tmb-calendar-month">
            <div className="tmb-calendar-head">
              {at === 0 && step(-1, atStart)}
              <div className="tmb-calendar-name">
                <button type="button" className="tmb-calendar-month-button" data-month-button={at} aria-haspopup="dialog" aria-expanded={wheelPickerAt === at} onClick={() => setWheelPickerAt(wheelPickerAt === at ? null : at)}>
                  {monthWords(month)}
                  <ChevronDownIcon size={14} aria-hidden="true" />
                </button>
                {wheelPickerAt === at && <MonthYearWheelPicker month={month} today={today} firstYear={firstYear} onChoose={(chosen) => showLeft(addMonths(chosen, -at))} onClose={closeWheelPicker} />}
              </div>
              {at === 1 && step(1, atEnd)}
            </div>
            <div role="grid" aria-label={monthWords(month)}>
              <div role="row" className="tmb-calendar-week">
                {WEEKDAY_NAMES.map((name) => (
                  <span key={name} role="columnheader" aria-label={name} className="tmb-calendar-weekday">
                    {name.slice(0, 2)}
                  </span>
                ))}
              </div>
              {monthWeeks(month).map((week, i) => (
                <div key={i} role="row" className="tmb-calendar-week">
                  {week.map((day, weekday) => (
                    <div key={weekday} role="gridcell" aria-selected={day ? painted.some((span) => span && partOn(day, span)) : undefined}>
                      {day && dayButton(day)}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <ul className="tmb-calendar-periods" aria-label="Periods">
        {slots.map((_, slot) => {
          const span = spans[slot];
          const half = slot === active && pivot !== null;
          return (
            <li
              key={slot}
              className="tmb-calendar-period"
              data-period-row={slot + 1}
              data-top={periodColour(slot)}
              data-faded={(highlighted !== null && highlighted !== slot) || undefined}
              onPointerEnter={() => setPointed({ slot })}
              onPointerLeave={unpoint}
              onFocus={() => setPointed({ slot })}
              onBlur={unpoint}
            >
              <span className="tmb-period-swatch" aria-hidden="true">
                {slot + 1}
              </span>
              <Swatch look={periodLook(slot)} />
              <span className="tmb-period-name">{periodName(slot)}</span>
              <span className="tmb-period-dates">{half ? `${dayWords(pivot)} to …` : span ? datesWords(span) : 'No days yet'}</span>
              <span className="tmb-period-count">{span && !half ? countWords(span) : ''}</span>
              <button type="button" className="tmb-calendar-step" aria-label={`Remove ${periodName(slot)}`} onClick={() => remove(slot)}>
                <XIcon size={16} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      <div className="tmb-calendar-foot">
        {max > 1 && (
          <Button size="small" leadingVisual={PlusIcon} aria-disabled={cannotAdd || undefined} aria-describedby={noteId} data-add-period="" onClick={() => !cannotAdd && setPicking(addPeriod(picking))}>
            Add a period
          </Button>
        )}
        {fixed
          .filter(({ level }) => level === null)
          .map(({ key, label }) => (
            <Button key={key} size="small" aria-pressed={activeFixed === key} data-fixed-range={key} onClick={() => choose({ fixed: key })}>
              {label}
            </Button>
          ))}
        <p id={noteId} role="status" className="tmb-calendar-note" data-calendar-note="">
          {note}
        </p>
        <Button size="small" variant="primary" aria-disabled={cannotSave || undefined} aria-describedby={noteId} data-calendar-save="" onClick={() => !cannotSave && onSave(whole)}>
          Save
        </Button>
      </div>
    </div>
  );
}
