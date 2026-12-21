// A headline count that counts up from 0 once, when it first shows, and shows any later value at once.
// Screen readers read the value, not the numbers it passes through.
import { useEffect, useRef, useState } from 'react';

export const COUNT_UP_MS = 900;

/** The count shown `elapsed` ms into counting up to `value`: an ease-out cubic from 0. */
export const countAt = (value: number, elapsed: number) => {
  const t = Math.min(1, Math.max(0, elapsed / COUNT_UP_MS));
  return Math.round(value * (1 - (1 - t) ** 3));
};

const prefersCalm = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

export function CountUp({ value }: { value: number }) {
  const counted = useRef(false);
  const [shown, setShown] = useState(() => (prefersCalm() ? value : 0));
  useEffect(() => {
    if (counted.current || prefersCalm() || typeof requestAnimationFrame === 'undefined') {
      counted.current = true;
      setShown(value);
      return;
    }
    const start = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      setShown(countAt(value, now - start));
      if (now - start < COUNT_UP_MS) frame = requestAnimationFrame(tick);
    });
    const land = setTimeout(() => {
      cancelAnimationFrame(frame);
      counted.current = true;
      setShown(value);
    }, COUNT_UP_MS + 50);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(land);
    };
  }, [value]);
  return (
    <span className="tabular-nums">
      <span aria-hidden="true">{shown.toLocaleString()}</span>
      <span className="sr-only">{value.toLocaleString()}</span>
    </span>
  );
}
