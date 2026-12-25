// The time since something started, in hours and minutes on sliding digits, plain text under reduced motion.
import { useReducedMotion } from 'motion/react';
import { useSyncExternalStore } from 'react';
import { SlidingNumber } from './SlidingNumber.tsx';
import { MINUTE_MS, TICK_MS } from './time.ts';

let ticker: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

/** One interval for every running time on the page; each re-renders only when its own minute turns over. */
function subscribeTick(onTick: () => void): () => void {
  listeners.add(onTick);
  ticker ??= setInterval(() => listeners.forEach((listener) => listener()), TICK_MS);
  return () => {
    listeners.delete(onTick);
    if (listeners.size === 0 && ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
  };
}

/** The time now, read again as each minute turns over, for a page whose words depend on it. */
export function useMinute(): number {
  const minute = () => Math.floor(Date.now() / MINUTE_MS);
  useSyncExternalStore(subscribeTick, minute, minute);
  return Date.now();
}

/** Whole seconds from `since` to `now`; 0 for a start in the future or one that is no time. */
export function elapsedSeconds(since: unknown, now: number): number {
  const start = Date.parse(String(since ?? ''));
  return Number.isNaN(start) ? 0 : Math.max(0, Math.floor((now - start) / TICK_MS));
}

/** Whole hours and the minutes past them of an elapsed time; seconds are dropped. */
export function elapsedParts(seconds: number): { hours: number; minutes: number } {
  const minutes = Math.floor(seconds / 60);
  return { hours: Math.floor(minutes / 60), minutes: minutes % 60 };
}

const two = (n: number) => String(n).padStart(2, '0');

/** An elapsed time as HH:MM, hours padded to two digits and growing past 99: 00:02, 01:07, 100:00. */
export function elapsedText(seconds: number): string {
  const p = elapsedParts(seconds);
  return `${two(p.hours)}:${two(p.minutes)}`;
}

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** An elapsed time in words, for assistive technology: 2 minutes, 1 hour 7 minutes. */
export function elapsedWords(seconds: number): string {
  const p = elapsedParts(seconds);
  return p.hours === 0 ? count(p.minutes, 'minute') : `${count(p.hours, 'hour')} ${count(p.minutes, 'minute')}`;
}

/** How long ago `since` started, turning over each minute; `now` fixes the clock, as a test does. */
export function Elapsed({ since, now }: { since: unknown; now?: number }) {
  const minute = () => Math.floor(elapsedSeconds(since, now ?? Date.now()) / 60);
  useSyncExternalStore(subscribeTick, minute, minute);
  const seconds = elapsedSeconds(since, now ?? Date.now());
  const calm = useReducedMotion();
  const text = elapsedText(seconds);
  const p = elapsedParts(seconds);
  return (
    <span className="inline-flex items-center whitespace-nowrap tabular-nums" data-elapsed={seconds}>
      <span className="sr-only">running for {elapsedWords(seconds)}</span>
      {calm ? (
        <span aria-hidden="true">{text}</span>
      ) : (
        <span aria-hidden="true" className="inline-flex items-center" data-sliding="">
          <SlidingNumber value={p.hours} digits={2} />:<SlidingNumber value={p.minutes} digits={2} />
        </span>
      )}
    </span>
  );
}
