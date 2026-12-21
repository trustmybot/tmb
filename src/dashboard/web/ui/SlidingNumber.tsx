// Forked from Motion Primitives SlidingNumber (github.com/ibelick/motion-primitives, MIT), adapted to whole numbers on tabular digits one ch wide, sized in em so no digit is measured, and hidden from screen readers, which read the plain value beside it.
import { motion, useSpring, useTransform, type MotionValue } from 'motion/react';
import { useEffect } from 'react';

const SPRING = { stiffness: 280, damping: 18, mass: 0.3 };

function Glyph({ mv, digit }: { mv: MotionValue<number>; digit: number }) {
  const y = useTransform(mv, (latest) => {
    const offset = (10 + digit - (latest % 10)) % 10;
    return `${offset > 5 ? offset - 10 : offset}em`;
  });
  return (
    <motion.span style={{ y }} className="absolute inset-0 flex items-center justify-center">
      {digit}
    </motion.span>
  );
}

function Digit({ value, place }: { value: number; place: number }) {
  const atPlace = Math.floor(value / place) % 10;
  const mv = useSpring(atPlace, SPRING);
  useEffect(() => {
    mv.set(atPlace);
  }, [mv, atPlace]);
  return (
    <span className="relative inline-block h-[1em] w-[1ch] overflow-y-clip leading-none tabular-nums">
      <span className="invisible">0</span>
      {Array.from({ length: 10 }, (_, digit) => (
        <Glyph key={digit} mv={mv} digit={digit} />
      ))}
    </span>
  );
}

/** A whole number whose digits slide to their next value; `digits` pads it with leading zeros. */
export function SlidingNumber({ value, digits = 1 }: { value: number; digits?: number }) {
  const whole = Math.max(0, Math.trunc(value));
  const length = Math.max(digits, String(whole).length);
  return (
    <span aria-hidden="true" className="inline-flex items-center leading-none tabular-nums">
      {Array.from({ length }, (_, i) => {
        const place = 10 ** (length - i - 1);
        return <Digit key={place} value={whole} place={place} />;
      })}
    </span>
  );
}
