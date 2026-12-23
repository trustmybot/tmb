// What a range calendar holds between its opening and its Save: numbered periods, at most one of them
// not whole yet, and how each click, preset range and removal changes them; and how a day is painted.
import { type SeriesLook, seriesLook } from './charts/series.ts';
import { type DaySpan, QUARTER_NAMES, quarterNumber, quarterSpan, yearOf } from './days.ts';

/** A whole period: two dates, marked `quarter` when the Quarter wheel picker gave them, or a preset range's key, whose days the calendar's `presets` list gives. */
export type PickedPeriod = { from: string; to: string; quarter?: true } | { preset: string };

/** The groups whose button opens a list of preset ranges. */
const LISTED_PRESET_GROUPS = ['Days', 'Week', 'Month'] as const;
export type ListedPresetGroup = (typeof LISTED_PRESET_GROUPS)[number];
export const QUARTER_PRESET_GROUP = 'Quarter';
export const PRESET_GROUPS = [...LISTED_PRESET_GROUPS, QUARTER_PRESET_GROUP] as const;
export type PresetGroup = (typeof PRESET_GROUPS)[number];

/** A range of no group is in no wheel picker: the calendar gives it a button of its own beside Save. */
export type PresetRange = { group: ListedPresetGroup | null; key: string; label: string; span: DaySpan };

/** `slots[i]` is Period i + 1, null while its days are not picked; `active` is the one being edited, and `pivot` the first day clicked of it. */
export type Picking = { slots: readonly (PickedPeriod | null)[]; active: number; pivot: string | null };

/** Six colours in the skin, so a seventh period would repeat the first one's; its number still tells it apart. */
const PERIOD_COLOURS = 6;
export const periodColour = (slot: number) => (slot % PERIOD_COLOURS) + 1;

/** A period's look: the calendar's own colour, in the pattern the charts give a series of the same slot. */
export const periodLook = (slot: number): SeriesLook => ({ ...seriesLook({ key: `period-${slot + 1}`, label: `Period ${slot + 1}`, slot }), colour: `var(--tmb-period-${periodColour(slot)})` });

export const startPicking = (periods: readonly PickedPeriod[]): Picking =>
  periods.length === 0 ? { slots: [null], active: 0, pivot: null } : { slots: periods, active: periods.length - 1, pivot: null };

export function spanOf(period: PickedPeriod, presets: readonly PresetRange[]): DaySpan {
  if ('from' in period) return period;
  const range = presets.find((f) => f.key === period.preset);
  if (!range) throw new Error(`no preset range is named "${period.preset}"`);
  return range.span;
}

export const wholePeriods = (picking: Picking): PickedPeriod[] => picking.slots.filter((slot) => slot !== null);

const setSlot = (slots: Picking['slots'], at: number, period: PickedPeriod | null) => slots.map((slot, i) => (i === at ? period : slot));

/** Drops one period and closes the gap in the numbers; with none left, Period 1 stands empty. */
export const removePeriod = ({ slots }: Picking, at: number): Picking => startPicking(slots.filter((slot, i): slot is PickedPeriod => i !== at && slot !== null));

/**
 * A click on `day`: the first of two starts a range and the second completes it, whichever is earlier; the same
 * day again, or either end of a whole range, clears it; a day inside the active period becomes its last; any
 * other day keeps every range and starts the next period, unless there are `max` already.
 */
export function pickDay(picking: Picking, day: string, presets: readonly PresetRange[], max: number): Picking {
  const { slots, active, pivot } = picking;
  if (pivot === day) return removePeriod(picking, active);
  if (pivot !== null) return { slots: setSlot(slots, active, { from: pivot < day ? pivot : day, to: pivot < day ? day : pivot }), active, pivot: null };
  const edited = slots[active];
  if (!edited) return { ...picking, pivot: day };
  const endsOn = (slot: PickedPeriod | null) => {
    if (!slot) return false;
    const { from, to } = spanOf(slot, presets);
    return day === from || day === to;
  };
  if (endsOn(edited)) return removePeriod(picking, active);
  const { from, to } = spanOf(edited, presets);
  if (from !== null && from < day && day < to) return { ...picking, slots: setSlot(slots, active, { from, to: day }) };
  const ended = slots.findIndex(endsOn);
  if (ended >= 0) return removePeriod(picking, ended);
  return slots.length >= max ? picking : { slots: [...slots, null], active: slots.length, pivot: day };
}

/** Chooses a preset: it fills the period being edited while that one is not whole, else keeps it and adds the next period, unless there are `max` already. */
export function pickPreset(picking: Picking, preset: PickedPeriod, max: number): Picking {
  const { slots, active } = picking;
  if (!slots[active]) return { slots: setSlot(slots, active, preset), active, pivot: null };
  return slots.length >= max ? picking : startPicking([...wholePeriods(picking), preset]);
}

/** Which group's button names `period`, and by what words; null for days that are no group's pick. */
export function presetGroupPick(period: PickedPeriod | null | undefined, presets: readonly PresetRange[], today: string): { group: PresetGroup; label: string } | null {
  if (!period) return null;
  if ('preset' in period) {
    const { group, label } = presets.find((range) => range.key === period.preset) ?? { group: null, label: '' };
    return group && { group, label };
  }
  const [year, quarter] = [yearOf(period.from), quarterNumber(period.from)];
  const { from, to } = quarterSpan(year, quarter, today);
  return period.from === from && period.to === to ? { group: QUARTER_PRESET_GROUP, label: `${QUARTER_NAMES[quarter - 1]} ${year}` } : null;
}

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
