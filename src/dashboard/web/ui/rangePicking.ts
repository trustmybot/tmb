// What a range calendar holds between its opening and its Save: numbered periods, at most one of them
// begun by a single click, and how each click, preset range and removal changes them; and how a day is painted.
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

/** `slots[i]` is Period i + 1, null while no day of it is picked; `active` is the one being edited, and `pivot` its one day while a single click has begun it, from which the next click extends it. `isDefault` marks periods the reader did not pick, until the first change. */
export type Picking = { slots: readonly (PickedPeriod | null)[]; active: number; pivot: string | null; isDefault?: true };

/** Each period's colour by its slot, the one list the calendar, the charts and the tables take it from; a seventh period would repeat the first one's, its number still telling it apart. */
export const PERIOD_COLOURS = ['var(--tmb-period-1)', 'var(--tmb-period-2)', 'var(--tmb-period-3)', 'var(--tmb-period-4)', 'var(--tmb-period-5)', 'var(--tmb-period-6)'] as const;
export const periodColour = (slot: number) => PERIOD_COLOURS[slot % PERIOD_COLOURS.length]!;

export const startPicking = (periods: readonly PickedPeriod[], isDefault = false): Picking =>
  periods.length === 0 ? { slots: [null], active: 0, pivot: null } : { slots: periods, active: periods.length - 1, pivot: null, ...(isDefault && { isDefault }) };

export function spanOf(period: PickedPeriod, presets: readonly PresetRange[]): DaySpan {
  if ('from' in period) return period;
  const range = presets.find((f) => f.key === period.preset);
  if (!range) throw new Error(`no preset range is named "${period.preset}"`);
  return range.span;
}

export const wholePeriods = (picking: Picking): PickedPeriod[] => picking.slots.filter((slot) => slot !== null);

const setSlot = (slots: Picking['slots'], at: number, period: PickedPeriod | null) => slots.map((slot, i) => (i === at ? period : slot));

/** Drops one period and closes the gap in the numbers; with none left, Period 1 stands empty. Another period begun by a single click stays the active one, open to its second click. */
export function removePeriod({ slots, active, pivot }: Picking, at: number): Picking {
  const left = startPicking(slots.filter((slot, i): slot is PickedPeriod => i !== at && slot !== null));
  return pivot === null || at === active ? left : { ...left, active: at < active ? active - 1 : active, pivot };
}

const beginPeriod = (slots: Picking['slots'], at: number, day: string): Picking => ({ slots: setSlot(slots, at, { from: day, to: day }), active: at, pivot: day });

/**
 * A click on `day`: the first makes a period of that one day, and a second on another day makes it run between
 * the two, whichever is earlier; the same day again, or either end of a period, clears it; a day inside the
 * active period becomes its last; any other day keeps every period and starts the next, unless there are `max` already.
 * Periods the reader did not pick are never edited: any day drops them and begins Period 1.
 */
export function pickDay(picking: Picking, day: string, presets: readonly PresetRange[], max: number): Picking {
  if (picking.isDefault) return pickDay(startPicking([]), day, presets, max);
  const { slots, active, pivot } = picking;
  if (pivot === day) return removePeriod(picking, active);
  if (pivot !== null) return { slots: setSlot(slots, active, { from: pivot < day ? pivot : day, to: pivot < day ? day : pivot }), active, pivot: null };
  const edited = slots[active];
  if (!edited) return beginPeriod(slots, active, day);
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
  return slots.length >= max ? picking : beginPeriod([...slots, null], slots.length, day);
}

/** Chooses a preset: it replaces the period being edited, and never starts another. */
export const pickPreset = ({ slots, active }: Picking, preset: PickedPeriod): Picking => ({ slots: setSlot(slots, active, preset), active, pivot: null });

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
