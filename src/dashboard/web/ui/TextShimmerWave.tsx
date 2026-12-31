// Forked from Motion Primitives TextShimmerWave (github.com/ibelick/motion-primitives, MIT), adapted to a CSS wave of contrast, darker by day and brighter by night, inside the text's own tone that follows the colour mode, read by screen readers as the plain word, and still under reduced motion.
import { useReducedMotion } from 'motion/react';

const WAVE_SECONDS = 1.2;

export function TextShimmerWave({ children }: { children: string }) {
  const calm = useReducedMotion();
  if (calm) return <span>{children}</span>;
  const chars = children.split('');
  return (
    <span className="tmb-shimmer">
      <span className="sr-only">{children}</span>
      <span aria-hidden="true">
        {chars.map((char, i) => (
          <span key={i} className="tmb-shimmer-char" style={{ animationDelay: `${((i * WAVE_SECONDS) / chars.length).toFixed(3)}s` }}>
            {char}
          </span>
        ))}
      </span>
    </span>
  );
}
