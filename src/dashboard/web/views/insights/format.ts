// How the Insights page writes its numbers: durations in hours, minutes and seconds, token counts
// short with the exact count beside them, days as a month and a day, and shares as percents.

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

/** A duration in words: "1 h 5 min", "5 min 20 s", "42 s", "350 ms". */
export function durationWords(ms: number): string {
  if (ms < SECOND_MS) return `${Math.round(ms)} ms`;
  if (ms < MINUTE_MS) return `${Math.round(ms / SECOND_MS)} s`;
  if (ms < HOUR_MS) {
    const seconds = Math.round(ms / SECOND_MS);
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    if (minutes === 60) return '1 h';
    return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
  }
  const minutes = Math.round(ms / MINUTE_MS);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

const UNITS = [
  { size: 1e9, suffix: 'B' },
  { size: 1e6, suffix: 'M' },
  { size: 1e3, suffix: 'k' },
] as const;

const shortNumber = (value: number) => (value < 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value)));

/** A count in short form: 340, 1.2k, 340k, 1.2M; the exact count is for the tooltip and the table. */
export function shortCount(value: number): string {
  const sign = value < 0 ? '-' : '';
  const n = Math.abs(value);
  const unitIndex = UNITS.findIndex((unit) => n >= unit.size);
  if (unitIndex === -1) {
    const whole = Math.round(n);
    return whole >= 1000 ? `${sign}1k` : `${sign}${whole}`;
  }
  const unit = UNITS[unitIndex]!;
  const scaled = shortNumber(n / unit.size);
  const bigger = UNITS[unitIndex - 1];
  if (bigger && Number(scaled) >= 1000) return `${sign}1${bigger.suffix}`;
  return `${sign}${scaled}${unit.suffix}`;
}

/** A count with every digit, grouped: 1,234,567. */
export const exactCount = (value: number) => value.toLocaleString('en-US');

/** A count short, with the exact count after it when the short form rounds: "1.2M (1,234,567)". */
export const countWithExact = (value: number) => {
  const short = shortCount(value);
  const exact = exactCount(value);
  return short === exact ? short : `${short} (${exact})`;
};

/** A share from 0 to 1 as a whole percent: "60%". */
export const percentWords = (share: number) => `${Math.round(share * 100)}%`;

/** A calendar day, YYYY-MM-DD, as "Dec 21". */
export const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A word for a count, singular for one: plural(3, 'run') is "3 runs". */
export const plural = (count: number, noun: string, many = `${noun}s`) => `${exactCount(count)} ${count === 1 ? noun : many}`;
