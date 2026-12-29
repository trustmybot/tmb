// A drawer: a modal dialog that slides in from the right over the page, which stays behind a dimmed backdrop.
import { XIcon } from '@primer/octicons-react';
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import { type CSSProperties, type ReactNode, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { HoverHighlight } from '../ui/index.ts';
import { useModalFocus } from './modalFocus.ts';
import { ICON_BUTTON } from './PageHelp.tsx';

/** The part of the viewport's width a drawer takes on a wide screen. */
export const DRAWER_VIEWPORT_SHARE = 0.75;
/** The viewport width, in pixels, below which a drawer takes the full width. */
export const DRAWER_FULL_WIDTH_BELOW_PX = 768;

/** The drawer's width as CSS with no media query: the middle term is far above the range below the breakpoint and far below it from there on. */
export const drawerWidth = (): string => `clamp(${DRAWER_VIEWPORT_SHARE * 100}vw, calc((${DRAWER_FULL_WIDTH_BELOW_PX}px - 100vw) * 9999), 100vw)`;

const OFF_RIGHT = { x: '100%' } as const;
const SLIDE = { initial: OFF_RIGHT, animate: { x: 0 }, exit: OFF_RIGHT, transition: { type: 'spring', stiffness: 380, damping: 40 } } as const;
const FADE = { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } } as const;
const NO_MOTION = { initial: false } as const;

/** How the drawer comes in and leaves: a slide from the right and back out to it, or in place and gone at once under reduced motion. */
export const drawerSlide = (calm: boolean) => (calm ? NO_MOTION : SLIDE);
/** How the backdrop comes in and leaves, beside the drawer's slide. */
export const backdropFade = (calm: boolean) => (calm ? NO_MOTION : FADE);

interface SurfaceProps {
  /** The dialog's name, shown as its heading. */
  label: string;
  /** Asked to close by Escape, the close button or a click on the backdrop. */
  onClose: () => void;
  /** What takes the focus once the drawer is gone; left out, what had it when the drawer opened. */
  returnFocus?: () => HTMLElement | null;
  children: ReactNode;
}

interface DrawerProps extends SurfaceProps {
  /** Closed, the drawer leaves the page once its slide out has ended. */
  open: boolean;
}

export function Drawer({ open, ...surface }: DrawerProps) {
  return createPortal(<AnimatePresence>{open && <DrawerSurface {...surface} />}</AnimatePresence>, document.body);
}

/** While it slides out it is inert: the page behind is in use again, and the focus is already back. */
function DrawerSurface({ label, onClose, returnFocus, children }: SurfaceProps) {
  const id = useId();
  const present = useIsPresent();
  const panel = useRef<HTMLDivElement>(null);
  const calm = useReducedMotion() === true;

  useModalFocus(panel, { active: present, onClose, returnFocus });

  return (
    <div data-drawer="" inert={!present} className="fixed inset-0 z-[60]">
      <motion.div data-drawer-backdrop="" aria-hidden="true" className="absolute inset-0 bg-(--tmb-scrim) backdrop-blur-(--tmb-scrim-blur)" onClick={onClose} {...backdropFade(calm)} />
      <motion.div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        data-drawer-motion={calm ? 'none' : 'slide'}
        style={{ '--tmb-drawer-width': drawerWidth() } as CSSProperties}
        className="absolute inset-y-0 right-0 flex w-(--tmb-drawer-width) max-w-full flex-col rounded-l-card border-l border-(--tmb-line-strong) bg-(--tmb-popover) text-fg shadow-(--shadow-floating-small) outline-none max-md:rounded-none"
        {...drawerSlide(calm)}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-(--tmb-line) px-4 py-3">
          <h2 id={id} className="text-xl font-normal text-fg">
            {label}
          </h2>
          <button type="button" data-hover-highlight-host="" className={ICON_BUTTON} aria-label={`Close ${label}`} title={`Close ${label}`} onClick={onClose}>
            <XIcon size={16} aria-hidden="true" />
            <HoverHighlight />
          </button>
        </div>
        <div className="min-h-0 flex-1">{children}</div>
      </motion.div>
    </div>
  );
}
