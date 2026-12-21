// The time since something started, ticking each second on sliding digits, plain text under reduced motion.
import { useReducedMotion } from 'motion/react';
import { useSyncExternalStore } from 'react';
import { SlidingNumber } from './SlidingNumber.tsx';

const TICK_MS = 1000;

let ticker: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

/** One interval for every ticking time on the page, so they all turn over on the same second. */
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

const nowSecond = () => Math.floor(Date.now() / TICK_MS);

/** Whole seconds from `since` to `now`; 0 for a start in the future or one that is no time. */
export function elapsedSeconds(since: unknown, now: number): number {
  const start = Date.parse(String(since ?? ''));
  return Number.isNaN(start) ? 0 : Math.max(0, Math.floor((now - start) / TICK_MS));
}

/** Hours, minutes and seconds of an elapsed time; hours only from one hour on. */
export function elapsedParts(seconds: number): { hours: number | null; minutes: number; seconds: number } {
  return { hours: seconds >= 3600 ? Math.floor(seconds / 3600) : null, minutes: Math.floor(seconds / 60) % 60, seconds: seconds % 60 };
}

const two = (n: number) => String(n).padStart(2, '0');

/** An elapsed time as mm:ss under an hour, else h:mm:ss, with minutes padded to two digits: 04:07, 1:02:09. */
export function elapsedText(seconds: number): string {
  const p = elapsedParts(seconds);
  return `${p.hours === null ? '' : `${p.hours}:`}${two(p.minutes)}:${two(p.seconds)}`;
}

/** How long ago `since` started, ticking each second; `now` fixes the clock, as a test does. */
export function Elapsed({ since, now }: { since: unknown; now?: number }) {
  useSyncExternalStore(subscribeTick, nowSecond, nowSecond);
  const seconds = elapsedSeconds(since, now ?? Date.now());
  const calm = useReducedMotion();
  const text = elapsedText(seconds);
  const p = elapsedParts(seconds);
  return (
    <span className="inline-flex items-center whitespace-nowrap tabular-nums" data-elapsed={seconds}>
      <span className="sr-only">running for {text}</span>
      {calm ? (
        <span aria-hidden="true">{text}</span>
      ) : (
        <span aria-hidden="true" className="inline-flex items-center" data-sliding="">
          {p.hours !== null && (
            <>
              <SlidingNumber value={p.hours} />:
            </>
          )}
          <SlidingNumber value={p.minutes} digits={2} />:<SlidingNumber value={p.seconds} digits={2} />
        </span>
      )}
    </span>
  );
}
