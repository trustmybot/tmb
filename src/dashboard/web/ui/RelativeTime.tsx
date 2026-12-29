// Forked from GitHub relative-time-element (github.com/github/relative-time-element, MIT), rebuilt as a React component.
import { DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS } from './time.ts';

const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const THIS_YEAR = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const OTHER_YEAR = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const FULL = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long' });

const SAID = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short' });

/** A time in full, to the minute. */
export const saidTime = (date: Date): string => SAID.format(date);

const RELATIVE_LIMIT = 30 * DAY_MS;

export function relativeText(date: Date, now: Date): string {
  const diff = date.getTime() - now.getTime();
  const abs = Math.abs(diff);
  if (abs >= RELATIVE_LIMIT) {
    const format = date.getFullYear() === now.getFullYear() ? THIS_YEAR : OTHER_YEAR;
    return `on ${format.format(date)}`;
  }
  if (abs < MINUTE_MS) return RELATIVE.format(Math.trunc(diff / SECOND_MS), 'second');
  if (abs < HOUR_MS) return RELATIVE.format(Math.trunc(diff / MINUTE_MS), 'minute');
  if (abs < DAY_MS) return RELATIVE.format(Math.trunc(diff / HOUR_MS), 'hour');
  return RELATIVE.format(Math.trunc(diff / DAY_MS), 'day');
}

/** `event`, such as "Opened", says on hover and to a screen reader what happened then; the eye sees the time alone. `more` is said there after it, such as another time. */
export function RelativeTime({ value, now, event, more }: { value: unknown; now?: Date; event?: string; more?: string }) {
  if (value === null || value === undefined || value === '') return <span className="text-fg-muted">—</span>;
  const iso = String(value);
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return <>{iso}</>;
  const relative = relativeText(date, now ?? new Date());
  if (event !== undefined) {
    const words = `${event} ${relative}, ${saidTime(date)}${more === undefined ? '' : `; ${more}`}`;
    return (
      <time dateTime={iso} title={words} className="whitespace-nowrap">
        <span aria-hidden="true">{relative}</span>
        <span className="sr-only">{words}</span>
      </time>
    );
  }
  return (
    <time dateTime={iso} title={FULL.format(date)} className="whitespace-nowrap">
      {relative}
    </time>
  );
}
