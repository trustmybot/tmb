// Dates as evidence (PAPER_REVIEW.md section 10.8): an ISO date or date-time in the data, compared by
// the instant it names, and a date written in the prose, compared at the precision it is written to.
// A date-time without a zone, and a date alone, are read in UTC, so a run gives the same answer anywhere.
import { DAY_MS } from "../platform/index.ts";

const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** The instant an ISO date or date-time names, in milliseconds since the epoch; null when the text is not one or names no real day. */
export function dateInstant(text: string): number | null {
  const parts = ISO_DATE_TIME.exec(text.trim());
  if (!parts) return null;
  const [year, month, day, hour = 0, minute = 0, second = 0] = parts.slice(1, 7).map((part) => (part === undefined ? undefined : Number(part)));
  if (!isDay(year!, month!, day!) || hour > 23 || minute > 59 || second > 59) return null;
  const milliseconds = parts[7] === undefined ? 0 : Math.floor(Number(`0${parts[7]}`) * 1000);
  return Date.UTC(year!, month! - 1, day!, hour, minute, second, milliseconds) - offsetMinutes(parts[8]) * 60_000;
}

function offsetMinutes(zone: string | undefined): number {
  if (zone === undefined || zone === "Z") return 0;
  const digits = zone.replace(":", "");
  return (zone.startsWith("-") ? -1 : 1) * (Number(digits.slice(1, 3)) * 60 + Number(digits.slice(3, 5)));
}

function isDay(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Whether the text is an ISO date or date-time naming a real instant. */
export const isDateText = (text: string): boolean => dateInstant(text) !== null;

/** The whole days between two instants, the later minus the earlier, rounded down. */
export const wholeDaysBetween = (a: number, b: number): number => Math.floor(Math.abs(b - a) / DAY_MS);

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_NAMES = MONTHS.map((month) => month[0]!.toUpperCase() + month.slice(1));
const MONTH_ABBREVIATIONS = ["Jan", "Feb", "Mar", "Apr", "Jun", "Jul", "Aug", "Sep", "Sept", "Oct", "Nov", "Dec"];
const MONTH = `(${[...MONTH_NAMES, ...MONTH_ABBREVIATIONS].join("|")})\\.?`;
const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";
const WRITTEN_DATE = new RegExp(
  [`(?<![\\p{L}\\p{N}-])(\\d{4})-(\\d{2})-(\\d{2})(?![\\p{L}\\p{N}]|-\\d)`, `(?<![\\p{L}\\p{N}])${MONTH}\\s+${DAY}(?:,?\\s+(\\d{4}))?(?![\\p{L}\\p{N}])`, `(?<![\\p{L}\\p{N}])${DAY}\\s+${MONTH}(?:,?\\s+(\\d{4}))?(?![\\p{L}\\p{N}])`].join("|"),
  "gu",
);

/** A date written in prose: ISO, or an English month name and a day with or without a year. */
export type WrittenDate = { offset: number; text: string; year: number | null; month: number; day: number };

function monthNumber(name: string): number {
  const lower = name.toLowerCase();
  return MONTHS.findIndex((month) => month.startsWith(lower.slice(0, 3))) + 1;
}

/** The dates written in `text`, in order; a month and day that name no real day are left out. */
export function scanWrittenDates(text: string): WrittenDate[] {
  const dates: WrittenDate[] = [];
  for (const match of text.matchAll(WRITTEN_DATE)) {
    const [whole, isoYear, isoMonth, isoDay, nameFirst, dayAfterName, yearAfterName, dayFirst, nameAfterDay, yearAfterDay] = match;
    const written =
      isoYear !== undefined
        ? { year: Number(isoYear), month: Number(isoMonth), day: Number(isoDay) }
        : nameFirst !== undefined
          ? { year: yearAfterName === undefined ? null : Number(yearAfterName), month: monthNumber(nameFirst), day: Number(dayAfterName) }
          : { year: yearAfterDay === undefined ? null : Number(yearAfterDay), month: monthNumber(nameAfterDay!), day: Number(dayFirst) };
    if (!isDay(written.year ?? 2000, written.month, written.day)) continue;
    dates.push({ offset: match.index, text: whole, ...written });
  }
  return dates;
}

/** Whether a written date states the data's date at the precision it is written to: its day, and its year when it gives one, in UTC. */
export function dateAgreesAsWritten(written: WrittenDate, dataDate: string): boolean {
  const instant = dateInstant(dataDate);
  if (instant === null) return false;
  const date = new Date(instant);
  return date.getUTCMonth() + 1 === written.month && date.getUTCDate() === written.day && (written.year === null || date.getUTCFullYear() === written.year);
}

/** The data's date as the sentence would write it at the written date's precision, for a finding's detail. */
export function dateAsWritten(dataDate: string, written: WrittenDate): string {
  const instant = dateInstant(dataDate);
  if (instant === null) return dataDate;
  const date = new Date(instant);
  const iso = date.toISOString().slice(0, 10);
  if (/^\d{4}-/.test(written.text)) return iso;
  const monthDay = `${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCDate()}`;
  return written.year === null ? monthDay : `${monthDay}, ${date.getUTCFullYear()}`;
}
