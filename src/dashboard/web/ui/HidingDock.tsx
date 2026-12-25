// The box of a floating dock, which slides the dock out past its window edge while nobody uses it and
// leaves a handle there, unless the Theme menu's Docks setting keeps the docks shown.
import { type CSSProperties, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DOCKS } from '../theme/index.ts';

/** How thick the strip along a window edge is that opens the dock hidden there: as deep as the dock's handle. */
export const DOCK_EDGE_STRIP_PX = 14;
/** How long a dock stays once the pointer and keyboard focus have left it. */
export const DOCK_LEAVE_DELAY_MS = 500;
export const DOCK_SLIDE_MS = 260;

export type DockEdge = 'bottom' | 'left';

const heldOut = new Map<DockEdge, number>();
const heldListeners = new Set<() => void>();

/** Keeps the dock at `edge` out until the function returned is called. */
export function holdDockOut(edge: DockEdge): () => void {
  const add = (by: 1 | -1) => {
    heldOut.set(edge, (heldOut.get(edge) ?? 0) + by);
    for (const listener of heldListeners) listener();
  };
  add(1);
  return () => add(-1);
}

function subscribeHeld(listener: () => void) {
  heldListeners.add(listener);
  return () => heldListeners.delete(listener);
}

const useHeldOut = (edge: DockEdge) => useSyncExternalStore(subscribeHeld, () => (heldOut.get(edge) ?? 0) > 0, () => false);

function isInEdgeStrip(edge: DockEdge, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
  return edge === 'bottom' ? y >= window.innerHeight - DOCK_EDGE_STRIP_PX : x < DOCK_EDGE_STRIP_PX;
}

/** Whether a point lies where the dock rests once it is out, even while it still slides there. */
function isInFootprint(box: HTMLElement, x: number, y: number): boolean {
  const dock = box.querySelector<HTMLElement>('nav');
  if (!dock) return false;
  const origin = box.getBoundingClientRect();
  const left = origin.left + dock.offsetLeft;
  const top = origin.top + dock.offsetTop;
  return x >= left && x < left + dock.offsetWidth && y >= top && y < top + dock.offsetHeight;
}

function useReveal(box: RefObject<HTMLElement | null>, edge: DockEdge, hides: boolean) {
  const [shown, setShown] = useState(false);
  const held = useRef({ pointer: false, focus: false });
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);

  const hold = useCallback((by: 'pointer' | 'focus', on: boolean) => {
    if (held.current[by] === on) return;
    held.current[by] = on;
    clearTimeout(leaving.current);
    if (held.current.pointer || held.current.focus) setShown(true);
    else leaving.current = setTimeout(() => setShown(false), DOCK_LEAVE_DELAY_MS);
  }, []);

  useEffect(() => {
    if (!hides) return;
    const onPointer = (e: PointerEvent) => {
      const dock = box.current;
      if (!dock) return;
      const isOut = !dock.hasAttribute('data-dock-away');
      const isOnDock = isOut && (dock.contains(e.target as Node) || isInFootprint(dock, e.clientX, e.clientY));
      hold('pointer', isOnDock || isInEdgeStrip(edge, e.clientX, e.clientY));
    };
    const onLeaveWindow = () => hold('pointer', false);
    const root = document.documentElement;
    document.addEventListener('pointermove', onPointer, { passive: true });
    document.addEventListener('pointerdown', onPointer, { passive: true });
    root.addEventListener('pointerleave', onLeaveWindow);
    return () => {
      document.removeEventListener('pointermove', onPointer);
      document.removeEventListener('pointerdown', onPointer);
      root.removeEventListener('pointerleave', onLeaveWindow);
      clearTimeout(leaving.current);
      held.current = { pointer: false, focus: false };
      setShown(false);
    };
  }, [box, edge, hides, hold]);

  return { shown, hold };
}

export function HidingDock({ edge, label, className, children }: { edge: DockEdge; label: string; className: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const hides = DOCKS.use() === 'hide';
  const { shown: inUse, hold } = useReveal(box, edge, hides);
  const held = useHeldOut(edge);
  const shown = inUse || held;

  const focusTile = () => (box.current?.querySelector<HTMLElement>('a[aria-current]') ?? box.current?.querySelector<HTMLElement>('a'))?.focus({ preventScroll: true });
  return (
    <div
      ref={box}
      className={className}
      data-dock-edge={hides ? edge : undefined}
      data-dock-away={hides && !shown ? '' : undefined}
      style={{ '--tmb-dock-slide': `${DOCK_SLIDE_MS}ms` } as CSSProperties}
      // A click also focuses its tile; only focus the keyboard gave or uses may keep the dock out.
      onFocus={(e: FocusEvent<HTMLDivElement>) => hold('focus', e.target.matches(':focus-visible'))}
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        if (!e.metaKey && !e.ctrlKey && !e.altKey) hold('focus', true);
      }}
      onBlur={(e: FocusEvent<HTMLDivElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget)) hold('focus', false);
      }}
    >
      {hides && (
        <button type="button" className="tmb-dock-handle" aria-label={`${label} dock`} aria-expanded={shown} onClick={focusTile}>
          <span className="tmb-glass-bar" />
        </button>
      )}
      {children}
    </div>
  );
}
