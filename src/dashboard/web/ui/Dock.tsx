// Forked from Motion Primitives Dock (github.com/ibelick/motion-primitives, MIT), adapted to rounded-rectangle link tiles whose label scales with the tile.
import { motion, type MotionValue, type SpringOptions, useMotionValue, useSpring, useTransform } from 'motion/react';
import { createContext, type ReactNode, type Ref, useContext, useRef } from 'react';

type DockContextValue = { mouseX: MotionValue<number>; spring: SpringOptions; magnification: number; distance: number; baseSize: number };

const DockContext = createContext<DockContextValue | null>(null);
const TileWidth = createContext<MotionValue<number> | null>(null);

function useDock(): DockContextValue {
  const context = useContext(DockContext);
  if (!context) throw new Error('DockItem must be inside a Dock');
  return context;
}

function useTileWidth(): MotionValue<number> {
  const width = useContext(TileWidth);
  if (!width) throw new Error('DockIcon and DockLabel must be inside a DockItem');
  return width;
}

export const DOCK_TILE_RATIO = 1.6;
const SPRING: SpringOptions = { mass: 0.1, stiffness: 150, damping: 12 };
const LABEL_PER_WIDTH = 0.108;

export function Dock({
  children,
  className,
  label,
  baseSize,
  panelHeight,
  magnification = baseSize,
  distance = baseSize,
  ref,
  spring = SPRING,
}: {
  children: ReactNode;
  className?: string;
  label: string;
  baseSize: number;
  /** Left out, the dock is as tall as its tiles. */
  panelHeight?: number;
  /** The width of the tile under the pointer; left out, no tile grows. */
  magnification?: number;
  distance?: number;
  ref?: Ref<HTMLElement>;
  spring?: SpringOptions;
}) {
  const mouseX = useMotionValue(Infinity);
  return (
    <nav
      ref={ref}
      aria-label={label}
      className={className}
      style={{ height: panelHeight }}
      onMouseMove={(e) => mouseX.set(e.clientX)}
      onMouseLeave={() => mouseX.set(Infinity)}
    >
      <DockContext.Provider value={{ mouseX, spring, distance, magnification, baseSize }}>{children}</DockContext.Provider>
    </nav>
  );
}

export function DockItem({ href, current, className, children }: { href: string; current: boolean; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const { distance, magnification, mouseX, spring, baseSize } = useDock();
  const mouseDistance = useTransform(mouseX, (x) => {
    const box = ref.current?.getBoundingClientRect() ?? { x: 0, width: 0 };
    return x - box.x - box.width / 2;
  });
  const width = useSpring(useTransform(mouseDistance, [-distance, 0, distance], [baseSize, magnification, baseSize]), spring);
  return (
    <motion.a ref={ref} href={href} aria-current={current ? 'page' : undefined} style={{ width }} className={className}>
      <TileWidth.Provider value={width}>{children}</TileWidth.Provider>
    </motion.a>
  );
}

export function DockIcon({ className, children }: { className?: string; children: ReactNode }) {
  const width = useTransform(useTileWidth(), (w) => w / 2);
  return (
    <motion.span aria-hidden="true" style={{ width }} className={`flex items-center justify-center ${className ?? ''}`}>
      {children}
    </motion.span>
  );
}

export function DockLabel({ className, children }: { className?: string; children: ReactNode }) {
  const fontSize = useTransform(useTileWidth(), (w) => `${(w * LABEL_PER_WIDTH).toFixed(2)}px`);
  return (
    <motion.span style={{ fontSize }} className={className}>
      {children}
    </motion.span>
  );
}
