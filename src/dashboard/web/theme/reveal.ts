import { flushSync } from 'react-dom';
import { COLOR_MODE, type ColorMode, isNight } from './colorMode.ts';
import { chooseTheme } from './project.ts';

export const REVEAL_MS = 800;
const REVEAL_EASING = 'cubic-bezier(0.65, 0, 0.35, 1)';

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void>; finished: Promise<void> };
};

const prefersReducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let revealing = false;
let waiting: (() => void) | null = null;

/**
 * Chooses the colour mode with a circle that grows from `origin` over the page, through the View
 * Transitions API; a plain switch where that API is missing, under reduced motion, or when day or
 * night would not change. The page is painted live under the circle, so a mode that changed while it
 * grows would flash the whole screen: a choice made then waits for the end, and only the newest is kept.
 */
export function revealColorMode(mode: ColorMode, origin: { x: number; y: number }) {
  if (revealing) {
    waiting = () => revealColorMode(mode, origin);
    return;
  }
  if (mode === COLOR_MODE.parse(document.documentElement.dataset['colorMode'])) return;
  const apply = () => chooseTheme('color_mode', mode);
  const doc = document as ViewTransitionDocument;
  if (typeof doc.startViewTransition !== 'function' || prefersReducedMotion() || isNight(mode) === isNight()) return apply();

  const root = document.documentElement;
  const { x, y } = origin;
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const clipPath = [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`];
  revealing = true;
  root.dataset['tmbReveal'] = '';
  root.style.setProperty('--tmb-reveal-from', clipPath[0]!);
  const transition = doc.startViewTransition(() => flushSync(apply));
  transition.ready
    .then(() => root.animate({ clipPath }, { duration: REVEAL_MS, easing: REVEAL_EASING, fill: 'forwards', pseudoElement: '::view-transition-new(root)' }))
    .catch(() => {});
  transition.finished.finally(() => {
    revealing = false;
    delete root.dataset['tmbReveal'];
    root.style.removeProperty('--tmb-reveal-from');
    const next = waiting;
    waiting = null;
    next?.();
  });
}
