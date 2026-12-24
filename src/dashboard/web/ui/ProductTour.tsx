// A product tour: it walks through a page one step at a time, each step pointing at a control through a
// cutout in a dimmed layer, with a popover beside it. A step names its control by the control's
// `data-tour` value; one whose control is not on the page is skipped.
import { type MouseEvent, type ReactNode, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button.tsx';
import { type DockEdge, holdDockOut } from './HidingDock.tsx';
import { visible } from './ScrollspyNav.tsx';
import { placePopover, type Rect } from './tourPlacement.ts';

export interface TourStep {
  /** The `data-tour` value of the control the step explains. */
  target: string;
  title: string;
  text: ReactNode;
}

const CUTOUT_PAD = 6;
/** How long after a step change the cutout and the popover glide; after it they follow the control exactly. */
const MOVE_MS = 600;
/** A control taller than this share of the window is brought in by its top, any other to the middle. */
const TALL = 0.6;

function controlOf(target: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${CSS.escape(target)}"]`)).find(visible);
}

export const isOnPage = (step: TourStep) => controlOf(step.target) !== undefined;

const present = (steps: readonly TourStep[]) => steps.flatMap((step, i) => (isOnPage(step) ? [i] : []));

function bringIntoView(control: HTMLElement) {
  const { top, bottom, height } = control.getBoundingClientRect();
  if (top >= CUTOUT_PAD && bottom <= window.innerHeight - CUTOUT_PAD) return;
  control.scrollIntoView({ block: height > window.innerHeight * TALL ? 'start' : 'center', inline: 'nearest', behavior: 'instant' });
}

type Layout = { stops: readonly number[]; cutout: Rect; popover: { left: number; top: number } };

const sameLayout = (a: Layout, b: Layout) => JSON.stringify(a) === JSON.stringify(b);

export function ProductTour({ steps, onClose }: { steps: readonly TourStep[]; onClose: () => void }) {
  const [at, setAt] = useState(() => present(steps)[0] ?? 0);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [moving, setMoving] = useState(false);
  const popover = useRef<HTMLDivElement>(null);
  const id = useId();
  const step = steps[at]!;

  const goTo = (next: number) => {
    setMoving(true);
    setAt(next);
  };
  const go = (by: 1 | -1) => {
    const stops = present(steps);
    const next = by === 1 ? stops.find((i) => i > at) : stops.filter((i) => i < at).at(-1);
    if (next !== undefined) goTo(next);
  };

  const measure = useEffectEvent(() => {
    const control = controlOf(step.target);
    const box = popover.current;
    const stops = present(steps);
    if (!control || !box) {
      const other = stops.find((i) => i > at) ?? stops.at(-1);
      if (other === undefined) onClose();
      else goTo(other);
      return;
    }
    const { left, top, width, height } = control.getBoundingClientRect();
    const cutout = { left: left - CUTOUT_PAD, top: top - CUTOUT_PAD, width: width + CUTOUT_PAD * 2, height: height + CUTOUT_PAD * 2 };
    const place = placePopover(cutout, { width: box.offsetWidth, height: box.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
    const next: Layout = { stops, cutout, popover: { left: place.left, top: place.top } };
    setLayout((held) => (held && sameLayout(held, next) ? held : next));
  });

  useLayoutEffect(() => {
    const control = controlOf(step.target);
    const edge = control?.closest<HTMLElement>('[data-dock-edge]')?.dataset['dockEdge'] as DockEdge | undefined;
    const release = edge && holdDockOut(edge);
    if (control && !edge) bringIntoView(control);
    let frame = 0;
    // Each frame, not each scroll or resize event: a dock slides out and a chart above loads with neither.
    const follow = () => {
      measure();
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      release?.();
    };
  }, [step.target]);

  useEffect(() => {
    if (!moving) return;
    const settled = setTimeout(() => setMoving(false), MOVE_MS);
    return () => clearTimeout(settled);
  }, [moving, at]);

  const buttons = () => Array.from(popover.current?.querySelectorAll('button') ?? []);

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'Tab') {
      const all = buttons();
      const from = all.indexOf(document.activeElement as HTMLButtonElement);
      all.at(e.shiftKey ? Math.max(from, 0) - 1 : (from + 1) % all.length)?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });

  useEffect(() => {
    const focusNext = () => buttons().at(-1)?.focus({ preventScroll: true });
    const keepFocus = (e: FocusEvent) => {
      if (!popover.current?.contains(e.target as Node)) focusNext();
    };
    const keyed = (e: KeyboardEvent) => onKey(e);
    focusNext();
    document.addEventListener('focusin', keepFocus);
    document.addEventListener('keydown', keyed, true);
    return () => {
      document.removeEventListener('focusin', keepFocus);
      document.removeEventListener('keydown', keyed, true);
    };
  }, []);

  const stops = layout?.stops ?? present(steps);
  const place = stops.indexOf(at);
  const isLast = place === stops.length - 1;
  const inside = (e: MouseEvent) => e.stopPropagation();

  return createPortal(
    <div className="tmb-tour" data-moving={moving ? '' : undefined} onClick={onClose}>
      <div className="tmb-tour-cutout" style={layout?.cutout} onClick={inside} />
      <div
        ref={popover}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        tabIndex={-1}
        className="tmb-tour-popover"
        style={layout?.popover}
        onClick={inside}
      >
        <div aria-live="polite" className="space-y-1.5">
          <h2 id={`${id}-title`} className="text-base font-semibold">
            {step.title}
          </h2>
          <p id={`${id}-text`} className="text-sm">
            {step.text}
          </p>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="mr-auto text-sm tabular-nums" data-tour-position="">
            <span className="sr-only">Step </span>
            {place + 1} of {stops.length}
          </span>
          <Button size="small" variant="invisible" onClick={onClose}>
            Close
          </Button>
          <Button size="small" aria-disabled={place <= 0} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50" onClick={() => go(-1)}>
            Back
          </Button>
          <Button size="small" variant="primary" onClick={isLast ? onClose : () => go(1)}>
            {isLast ? 'Done' : 'Next'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
