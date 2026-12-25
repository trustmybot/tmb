// The local day or hour a UTC instant falls on, as the dashboard's reads and its page name it, and the
// stretch of days, or the hour, that an address filters a list by.
const DAY_LENGTH = "YYYY-MM-DD".length;
const HOUR_LENGTH = "YYYY-MM-DDTHH".length;

/** The place a UTC instant has at `tzOffset` minutes east of UTC: its local hour, YYYY-MM-DDTHH, when `granularity` is hours, else its local day, YYYY-MM-DD; null for no instant. */
export function placeAt(instant: string, tzOffset: number, granularity: "week" | "day" | "hour"): string | null {
  const local = new Date(instant);
  local.setUTCMinutes(local.getUTCMinutes() + tzOffset);
  return Number.isNaN(local.getTime()) ? null : local.toISOString().slice(0, granularity === "hour" ? HOUR_LENGTH : DAY_LENGTH);
}

/** The day a place is on. */
export const dayOfPlace = (place: string): string => place.slice(0, DAY_LENGTH);

/** Both ends inclusive, and both days or both the same hour. */
export type TimeRange = { from: string; to: string };

const RANGE_MARK = "..";
const PLACE = /^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]))?$/;

const isPlace = (text: string) => PLACE.test(text) && placeAt(`${dayOfPlace(text)}T00:00:00Z`, 0, "day") === dayOfPlace(text);

/** A range as an address holds it: "2026-12-14", "2026-12-14..2026-12-20", or the hour "2026-12-14T09". */
export const timeRangeText = ({ from, to }: TimeRange): string => (from === to ? from : `${from}${RANGE_MARK}${to}`);

/** The range an address's words name, null when they name none. */
export function parseTimeRange(text: string): TimeRange | null {
  const ends = text.split(RANGE_MARK);
  const [from, to = from] = ends;
  if (ends.length > 2 || from === undefined || to === undefined || !isPlace(from) || !isPlace(to) || from > to) return null;
  return from !== to && [from, to].some((end) => end.length !== DAY_LENGTH) ? null : { from, to };
}

/** Whether a UTC instant falls in the range at `tzOffset` minutes east of UTC. */
export function isInTimeRange({ from, to }: TimeRange, instant: string | null, tzOffset: number): boolean {
  const place = instant === null ? null : placeAt(instant, tzOffset, from.length === HOUR_LENGTH ? "hour" : "day");
  return place !== null && place >= from && place <= to;
}
