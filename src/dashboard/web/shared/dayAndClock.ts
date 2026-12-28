const CLOCK = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const CLOCK_WITH_SECONDS = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const DAY_AND_YEAR = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export const clockTime = (date: Date): string => CLOCK.format(date);
export const clockTimeWithSeconds = (date: Date): string => CLOCK_WITH_SECONDS.format(date);

/** The day and the clock's time in the reader's time zone, with the year unless it is this one. */
export const dayAndClock = (date: Date, now: Date, clock = clockTime): string => `${(date.getFullYear() === now.getFullYear() ? DAY : DAY_AND_YEAR).format(date)}, ${clock(date)}`;
