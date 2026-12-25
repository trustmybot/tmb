// Calendar days as YYYY-MM-DD and months as YYYY-MM, free of any time zone but for which day is today:
// their arithmetic, the weeks of a month from Monday, and how a day and a span read in words.
import { DAY_MS, MINUTE_MS } from './time.ts';

const DAYS_IN_WEEK = 7;
const MONTHS_IN_YEAR = 12;
const MONTHS_IN_QUARTER = 3;

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;
export const QUARTER_NAMES = ['Q1', 'Q2', 'Q3', 'Q4'] as const;
export const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** A stretch of days, both ends in it; `from` is null when only its last day is known. */
export type DaySpan = { from: string | null; to: string };

const utc = (day: string) => new Date(`${day}T00:00:00Z`);

/** Today in the browser's time zone, as YYYY-MM-DD. */
export function localToday(now: Date = new Date()): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * MINUTE_MS).toISOString().slice(0, 10);
}

/** The browser's offset from UTC in minutes east, as the reads take it. */
export const browserTzOffset = () => -new Date().getTimezoneOffset();

export const addDays = (day: string, by: number) => new Date(utc(day).getTime() + by * DAY_MS).toISOString().slice(0, 10);

export const daysIn = (from: string, to: string) => (utc(to).getTime() - utc(from).getTime()) / DAY_MS + 1;

const daysSinceMonday = (day: string) => (utc(day).getUTCDay() + DAYS_IN_WEEK - 1) % DAYS_IN_WEEK;

/** The Monday of the week `day` falls in. */
export const weekStart = (day: string) => addDays(day, -daysSinceMonday(day));

export const monthOf = (day: string) => day.slice(0, 7);
export const yearOf = (day: string) => Number(day.slice(0, 4));
export const monthNumber = (day: string) => Number(day.slice(5, 7));
export const monthAt = (year: number, month: number) => `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;

export function addMonths(month: string, by: number): string {
  const months = yearOf(month) * MONTHS_IN_YEAR + monthNumber(month) - 1 + by;
  return monthAt(Math.floor(months / MONTHS_IN_YEAR), (months % MONTHS_IN_YEAR) + 1);
}

export const firstOfMonth = (month: string) => `${month}-01`;
export const lastOfMonth = (month: string) => addDays(firstOfMonth(addMonths(month, 1)), -1);

export const quarterNumber = (day: string) => Math.ceil(monthNumber(day) / MONTHS_IN_QUARTER);

/** A quarter's days, those after `today` left out. */
export function quarterSpan(year: number, quarter: number, today: string): { from: string; to: string } {
  const lastMonth = quarter * MONTHS_IN_QUARTER;
  const last = lastOfMonth(monthAt(year, lastMonth));
  return { from: firstOfMonth(monthAt(year, lastMonth - MONTHS_IN_QUARTER + 1)), to: last < today ? last : today };
}

/** The same day `by` months on, or that month's last day when it is shorter. */
export function sameDayMonthsOn(day: string, by: number): string {
  const month = addMonths(monthOf(day), by);
  const last = lastOfMonth(month);
  const same = `${month}-${day.slice(8, 10)}`;
  return same < last ? same : last;
}

/** A month's weeks from Monday, null where a week reaches into another month. */
export function monthWeeks(month: string): (string | null)[][] {
  const first = firstOfMonth(month);
  const last = lastOfMonth(month);
  const lead = daysSinceMonday(first);
  const weeks = Math.ceil((lead + daysIn(first, last)) / DAYS_IN_WEEK);
  return Array.from({ length: weeks }, (_, week) =>
    Array.from({ length: DAYS_IN_WEEK }, (_, weekday) => {
      const day = addDays(first, week * DAYS_IN_WEEK + weekday - lead);
      return monthOf(day) === month ? day : null;
    }),
  );
}

/** A month in words: "December 2026". */
export const monthWords = (month: string) => `${MONTH_NAMES[monthNumber(month) - 1]} ${month.slice(0, 4)}`;

const dayMonth = (day: string) => `${Number(day.slice(8, 10))} ${MONTH_NAMES[monthNumber(day) - 1]!.slice(0, 3)}`;

/** A day in words: "14 Dec 2026". */
export const dayWords = (day: string) => `${dayMonth(day)} ${day.slice(0, 4)}`;

/** Two days in words, the year once when they share it: "1 Dec to 14 Dec 2026". */
export function spanWords(from: string, to: string): string {
  if (from === to) return dayWords(to);
  return from.slice(0, 4) === to.slice(0, 4) ? `${dayMonth(from)} to ${dayWords(to)}` : `${dayWords(from)} to ${dayWords(to)}`;
}

/** An hour of the day on the clock: "09:00". */
export const clockHour = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

/** A stretch of days, or an hour of one named YYYY-MM-DDTHH, in words: "14 Dec to 20 Dec 2026", "14 Dec 2026, 09:00 to 10:00". */
export function timeRangeWords({ from, to }: { from: string; to: string }): string {
  const [day, hour] = from.split('T');
  return hour === undefined ? spanWords(from, to) : `${dayWords(day!)}, ${clockHour(Number(hour))} to ${clockHour(Number(hour) + 1)}`;
}
