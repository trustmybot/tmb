// What a range calendar holds between its opening and its Save: numbered periods, at most one of them
// not whole yet, and how each click, fixed range and removal changes them; and how a day is painted.
import { type SeriesLook, seriesLook } from './charts/series.ts';
import { type DaySpan, QUARTER_NAMES, quarterNumber, quarterSpan, yearOf } from './days.ts';

/** A whole period: two dates, or a fixed range's key, whose days the calendar's `fixed` list gives. */
export type PickedPeriod = { from: string; to: string } | { fixed: string };

/** The levels whose button opens a list of fixed ranges. */
const LISTED_LEVELS = ['Days', 'Week', 'Month'] as const;
export type ListedLevel = (typeof LISTED_LEVELS)[number];
export const QUARTER_LEVEL = 'Quarter';
export const RANGE_LEVELS = [...LISTED_LEVELS, QUARTER_LEVEL] as const;
export type RangeLevel = (typeof RANGE_LEVELS)[number];

/** A range of no level is in no wheel picker: the calendar gives it a button of its own beside "Add a period". */
export type FixedRange = { level: ListedLevel | null; key: string; label: string; span: DaySpan };

/** `slots[i]` is Period i + 1, null while it has no days; `active` is the one a click or a fixed range fills, and `pivot` the first day clicked of it. */
export type Picking = { slots: readonly (PickedPeriod | null)[]; active: number; pivot: string | null };

/** Six colours in the skin, so a seventh period would repeat the first one's; its number still tells it apart. */
const PERIOD_COLOURS = 6;
export const periodColour = (slot: number) => (slot % PERIOD_COLOURS) + 1;

/** A period's look: the calendar's own colour, in the pattern the charts give a series of the same slot. */
export const periodLook = (slot: number): SeriesLook => ({ ...seriesLook({ key: `period-${slot + 1}`, label: `Period ${slot + 1}`, slot }), colour: `var(--tmb-period-${periodColour(slot)})` });

export const startPicking = (periods: readonly PickedPeriod[]): Picking =>
  periods.length === 0 ? { slots: [null], active: 0, pivot: null } : { slots: periods, active: periods.length - 1, pivot: null };

export function spanOf(period: PickedPeriod, fixed: readonly FixedRange[]): DaySpan {
  if ('from' in period) return period;
  const range = fixed.find((f) => f.key === period.fixed);
  if (!range) throw new Error(`no fixed range is named "${period.fixed}"`);
  return range.span;
}

export const wholePeriods = (picking: Picking): PickedPeriod[] => picking.slots.filter((slot) => slot !== null);

const setSlot = (slots: Picking['slots'], at: number, period: PickedPeriod | null) => slots.map((slot, i) => (i === at ? period : slot));

/** Empties one period, which the next click fills again under the same number; a second one left without days goes. */
function cancel({ slots }: Picking, at: number): Picking {
  const kept = slots.map((slot, i) => ({ slot: i === at ? null : slot, cancelled: i === at })).filter(({ slot, cancelled }) => cancelled || slot !== null);
  return { slots: kept.map(({ slot }) => slot), active: kept.findIndex(({ cancelled }) => cancelled), pivot: null };
}

/**
 * A click on `day`: the first of two starts a range and the second completes it, whichever is earlier; the same
 * day again, or either end of a whole range, cancels it; a day inside the active period becomes its last; any
 * other day starts the active period anew.
 */
export function pickDay(picking: Picking, day: string, fixed: readonly FixedRange[]): Picking {
  const { slots, active, pivot } = picking;
  if (pivot === day) return { ...picking, pivot: null };
  if (pivot !== null) return { slots: setSlot(slots, active, { from: pivot < day ? pivot : day, to: pivot < day ? day : pivot }), active, pivot: null };
  const endsOn = (slot: PickedPeriod | null | undefined) => {
    if (!slot) return false;
    const { from, to } = spanOf(slot, fixed);
    return day === from || day === to;
  };
  if (endsOn(slots[active])) return cancel(picking, active);
  const { from, to } = slots[active] ? spanOf(slots[active], fixed) : { from: null, to: day };
  if (from !== null && from < day && day < to) return { ...picking, slots: setSlot(slots, active, { from, to: day }) };
  const ended = slots.findIndex(endsOn);
  if (ended >= 0) return cancel(picking, ended);
  return { slots: setSlot(slots, active, null), active, pivot: day };
}

export const pickPeriod = ({ slots, active }: Picking, period: PickedPeriod): Picking => ({ slots: setSlot(slots, active, period), active, pivot: null });

/** Which level's button names `period`, and by what words; null for days that are no level's pick. */
export function levelPick(period: PickedPeriod | null | undefined, fixed: readonly FixedRange[], today: string): { level: RangeLevel; label: string } | null {
  if (!period) return null;
  if ('fixed' in period) {
    const { level, label } = fixed.find((range) => range.key === period.fixed) ?? { level: null, label: '' };
    return level && { level, label };
  }
  const [year, quarter] = [yearOf(period.from), quarterNumber(period.from)];
  const { from, to } = quarterSpan(year, quarter, today);
  return period.from === from && period.to === to ? { level: QUARTER_LEVEL, label: `${QUARTER_NAMES[quarter - 1]} ${year}` } : null;
}

export const addPeriod = ({ slots }: Picking): Picking => ({ slots: [...slots, null], active: slots.length, pivot: null });

export const removePeriod = ({ slots }: Picking, at: number): Picking => startPicking(slots.filter((slot, i): slot is PickedPeriod => i !== at && slot !== null));

/** Where a period stands on one day: its first or last day, both, or between them. */
export type DayPart = 'start' | 'end' | 'single' | 'between';

export function partOn(day: string, { from, to }: DaySpan): DayPart | null {
  if (day > to || (from !== null && day < from)) return null;
  if (day === from) return day === to ? 'single' : 'start';
  return day === to ? 'end' : 'between';
}

export type DayPaint = { slot: number; part: DayPart; faded: boolean };

/**
 * The periods a day shows, at most two. Where periods share a day the highlighted one shows alone; with none
 * highlighted, those that start or end there hide those that only pass through, so an end always reads as one.
 */
export function paintDay(day: string, spans: readonly (DaySpan | null)[], highlighted: number | null): DayPaint[] {
  const on = spans.flatMap((span, slot) => {
    const part = span && partOn(day, span);
    return part ? [{ slot, part, faded: highlighted !== null && highlighted !== slot }] : [];
  });
  const bright = on.filter(({ slot }) => slot === highlighted);
  if (bright.length > 0) return bright;
  const ends = on.filter(({ part }) => part !== 'between');
  return (ends.length > 0 ? ends : on).slice(0, 2);
}
