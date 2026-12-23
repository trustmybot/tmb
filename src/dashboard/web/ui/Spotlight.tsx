// Started as a fork of Motion Primitives Spotlight (github.com/ibelick/motion-primitives, MIT); now a mosaic of rounded squares like GitHub's contribution graph, each at a fixed random level of the item's tone. It belongs to the item, a row or a card without one under the pointer, not to the cursor: a wave spreads once across the item from where the pointer entered, or from its centre on keyboard focus, settles brightest around that fixed point, breathes slowly, and fades when the pointer or the focus leaves. Aceternity UI's card spotlight was a visual reference only.
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

/** Marks the element a Spotlight lights; it needs a stacking context and a position, as .tmb-card has. */
export const SPOT_HOST = 'data-spot-host';
/** Marks a row inside a host: the mosaic is clipped to it and takes its tone. */
export const SPOT_ROW = 'data-spot-row';
/** A host's or a row's own tone, which wins over the tone of a status badge inside it. */
export const SPOT_TONE = 'data-spot-tone';
/** The tone a status badge declares, so a row that renders one takes its tone. */
export const STATUS_TONE = 'data-status-tone';
export const DEFAULT_SPOT_TONE = 'ok';

/** The skin's colours for the mosaic, one per level on .tmb-spot-clip; its sizes, timings and strengths are the tokens on .tmb-spot. */
export const SPOT_LEVELS = ['grey', 'light', 'mid', 'dark'] as const;
/** How often each level falls on a square, as on a quiet contribution graph: grey most, dark least. */
export const SPOT_LEVEL_WEIGHTS = [0.4, 0.3, 0.2, 0.1] as const;
/** The wave lights the squares in this many groups, nearest first; the browser animates a group's opacity as one. */
export const SPOT_BANDS = 12;
/** How far a square may light before or after its distance's turn, as a share of the whole wave, so the wave's edge is ragged. */
export const SPOT_EDGE_JITTER = 0.16;
/** How fast the highlight around the entry point falls off toward the item's edges: the power of a band's nearness. */
export const SPOT_HIGHLIGHT_FALLOFF = 3;
/** How many items may still be fading out at once when the pointer sweeps over a list. */
export const SPOT_TRAIL = 4;

const REDUCE = '(prefers-reduced-motion: reduce)';
const FADE_OUT = 'tmb-spot-out';

/** The item the mosaic lights for a target: its row, else the whole host; none when the target belongs to another host. */
export function spotItem(host: Element, target: Element): Element | null {
  if (target.closest(`[${SPOT_HOST}]`) !== host) return null;
  const row = target.closest(`[${SPOT_ROW}]`);
  return row && host.contains(row) ? row : host;
}

export function spotTone(host: Element, item: Element): string {
  const badges = item === host ? [] : item.querySelectorAll(`[${STATUS_TONE}]`);
  const badgeTone = badges.length ? badges[badges.length - 1]!.getAttribute(STATUS_TONE) : null;
  return item.getAttribute(SPOT_TONE) ?? badgeTone ?? host.getAttribute(SPOT_TONE) ?? DEFAULT_SPOT_TONE;
}

/** A stable value in [0, 1) for a square at a grid position, the same on every draw. */
export function cellNoise(col: number, row: number, salt = 0): number {
  let h = Math.imul(col ^ salt, 0x27d4eb2d) ^ Math.imul(row + salt, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h ^ (h >>> 16), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** The level a square at a grid position holds, by SPOT_LEVEL_WEIGHTS. */
export function cellLevel(col: number, row: number): number {
  let roll = cellNoise(col, row);
  for (let i = 0; i < SPOT_LEVEL_WEIGHTS.length; i++) {
    roll -= SPOT_LEVEL_WEIGHTS[i]!;
    if (roll < 0) return i;
  }
  return SPOT_LEVEL_WEIGHTS.length - 1;
}

type Point = { x: number; y: number };
type Grid = { cell: number; gap: number; radius: number };

/** The part of an item's height the window shows; the wave is timed over it, so a list longer than the window lights at the same pace. */
type Shown = { top: number; bottom: number };

/** The squares that cover an item, as one SVG path per level for each band of the wave: band 0 lights first, around the origin. Squares more than one window away from the shown part are left out. */
export function mosaicBands(width: number, height: number, origin: Point, grid: Grid, seed = 0, shown: Shown = { top: 0, bottom: height }): string[][] {
  const bands = Array.from({ length: SPOT_BANDS }, () => SPOT_LEVELS.map(() => ''));
  const { cell, gap, radius: r } = grid;
  const pitch = cell + gap;
  if (cell <= 0 || width <= 0 || height <= 0) return bands;
  const cols = Math.ceil((width + gap) / pitch);
  const rows = Math.ceil((height + gap) / pitch);
  const left = (width + gap - cols * pitch) / 2;
  const top = (height + gap - rows * pitch) / 2;
  const farthest = Math.hypot(Math.max(origin.x, width - origin.x), Math.max(origin.y - shown.top, shown.bottom - origin.y)) || 1;
  const side = cell - 2 * r;
  const square = `h${side}q${r} 0 ${r} ${r}v${side}q0 ${r}-${r} ${r}h-${side}q-${r} 0-${r}-${r}v-${side}q0-${r} ${r}-${r}z`;
  const margin = shown.bottom - shown.top;
  const firstRow = Math.max(0, Math.floor((shown.top - margin - top) / pitch));
  const lastRow = Math.min(rows, Math.ceil((shown.bottom + margin - top) / pitch));
  for (let row = firstRow; row < lastRow; row++) {
    for (let col = 0; col < cols; col++) {
      const x = left + col * pitch;
      const y = top + row * pitch;
      const turn = Math.hypot(x + cell / 2 - origin.x, y + cell / 2 - origin.y) / farthest + (cellNoise(col, row + seed, 7919) - 0.5) * SPOT_EDGE_JITTER;
      const band = Math.min(SPOT_BANDS - 1, Math.max(0, Math.floor(turn * SPOT_BANDS)));
      bands[band]![cellLevel(col, row + seed)] += `M${+(x + r).toFixed(2)} ${+y.toFixed(2)}${square}`;
    }
  }
  return bands;
}

type Box = { left: number; top: number; width: number; height: number; radius: string; frameWidth: number };
type Glow = Box & { id: number; item: Element; tone: string; origin: Point; bands: string[][]; lit: boolean };

const reducedMotion = () => window.matchMedia?.(REDUCE).matches ?? false;

/** An item's box in its host's scrolled content, so the mosaic scrolls with the item. */
function boxOf(host: HTMLElement, item: Element, spot: Element): Box {
  const at = host.getBoundingClientRect();
  const originX = at.left + host.clientLeft - host.scrollLeft;
  const originY = at.top + host.clientTop - host.scrollTop;
  let frameWidth = host.clientWidth;
  for (const child of host.children) if (child !== spot) frameWidth = Math.max(frameWidth, child.getBoundingClientRect().right - originX);
  const radius = getComputedStyle(item).borderRadius;
  if (item === host) return { left: 0, top: 0, width: frameWidth, height: host.clientHeight, radius, frameWidth };
  const r = item.getBoundingClientRect();
  return { left: r.left - originX, top: r.top - originY, width: r.width, height: r.height, radius, frameWidth };
}

function bandsOf(spot: Element, item: Element, box: Box, origin: Point): string[][] {
  const style = getComputedStyle(spot);
  const token = (name: string) => parseFloat(style.getPropertyValue(`--tmb-spot-${name}`)) || 0;
  const grid = { cell: token('cell'), gap: token('gap'), radius: token('radius') };
  const itemTop = item.getBoundingClientRect().top;
  const top = Math.min(box.height, Math.max(0, -itemTop));
  const shown = { top, bottom: Math.max(top, Math.min(box.height, window.innerHeight - itemTop)) };
  return mosaicBands(box.width, box.height, origin, grid, Math.round(box.top), shown);
}

/** Lights the items of one host and returns what stops it and what brings lit mosaics back in line with a changed page. */
function lightItems(host: HTMLElement, spot: HTMLElement, show: (glows: Glow[]) => void) {
  const held: Record<'pointer' | 'focus', Element | null> = { pointer: null, focus: null };
  let glows: Glow[] = [];
  let nextId = 0;

  const set = (next: Glow[]) => {
    glows = next;
    show(next);
  };
  const light = (item: Element, from: Point | null) => {
    if (glows.some((g) => g.lit && g.item === item)) return;
    const box = boxOf(host, item, spot);
    const r = item.getBoundingClientRect();
    const origin = from ? { x: from.x - r.left, y: from.y - r.top } : { x: box.width / 2, y: box.height / 2 };
    set([...glows, { ...box, id: nextId++, item, tone: spotTone(host, item), origin, bands: bandsOf(spot, item, box, origin), lit: true }]);
    resizes?.observe(item);
  };
  const dim = (item: Element) => {
    if (item === held.pointer || item === held.focus) return;
    if (item !== host) resizes?.unobserve(item);
    const fading = reducedMotion() ? glows.filter((g) => g.item !== item) : glows.map((g) => (g.item === item && g.lit ? { ...g, lit: false } : g));
    const old = fading.filter((g) => !g.lit).slice(0, -SPOT_TRAIL);
    set(fading.filter((g) => !old.includes(g)));
  };
  const hold = (by: keyof typeof held, item: Element | null, from: Point | null = null) => {
    const before = held[by];
    if (before === item) return;
    held[by] = item;
    if (before) dim(before);
    if (item) light(item, from);
  };
  const realign = () => {
    if (!glows.length) return;
    for (const by of ['pointer', 'focus'] as const) if (held[by] && !host.contains(held[by])) held[by] = null;
    const next = glows.flatMap((g) => {
      if (!host.contains(g.item)) return [];
      const box = boxOf(host, g.item, spot);
      const tone = g.lit ? spotTone(host, g.item) : g.tone;
      const resized = box.width !== g.width || box.height !== g.height;
      if (!resized && box.left === g.left && box.top === g.top && box.frameWidth === g.frameWidth && tone === g.tone) return [g];
      return [{ ...g, ...box, tone, bands: resized ? bandsOf(spot, g.item, box, g.origin) : g.bands }];
    });
    if (next.length !== glows.length || next.some((g, i) => g !== glows[i])) set(next);
  };
  const resizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(realign);
  resizes?.observe(host);

  const enter = (e: PointerEvent) => {
    const mouse = e.pointerType !== 'touch' && e.target instanceof Element;
    hold('pointer', mouse ? spotItem(host, e.target as Element) : null, { x: e.clientX, y: e.clientY });
  };
  const leave = () => hold('pointer', null);
  const focus = (e: FocusEvent) => {
    const el = e.target as Element;
    hold('focus', el.matches(':focus-visible') ? spotItem(host, el) : null);
  };
  const blur = (e: FocusEvent) => {
    if (!(e.relatedTarget instanceof Node && host.contains(e.relatedTarget))) hold('focus', null);
  };
  host.addEventListener('pointerover', enter);
  host.addEventListener('pointerleave', leave);
  host.addEventListener('focusin', focus);
  host.addEventListener('focusout', blur);
  return {
    realign,
    faded: (id: number) => set(glows.filter((g) => g.id !== id)),
    stop: () => {
      resizes?.disconnect();
      host.removeEventListener('pointerover', enter);
      host.removeEventListener('pointerleave', leave);
      host.removeEventListener('focusin', focus);
      host.removeEventListener('focusout', blur);
    },
  };
}

/** A band's turn in the wave, 0 to 1, and its share of the highlight, 1 at the entry point to 0 at the farthest edge. */
export function bandStyle(band: number): CSSProperties {
  const turn = band / (SPOT_BANDS - 1);
  return { '--tmb-spot-turn': turn, '--tmb-spot-near': (1 - turn) ** SPOT_HIGHLIGHT_FALLOFF } as CSSProperties;
}

export function Spotlight() {
  const ref = useRef<HTMLSpanElement>(null);
  const lights = useRef<ReturnType<typeof lightItems> | null>(null);
  const [glows, setGlows] = useState<Glow[]>([]);

  useLayoutEffect(() => {
    const spot = ref.current;
    const host = spot?.parentElement;
    if (!spot || !host) return;
    const started = lightItems(host, spot, setGlows);
    lights.current = started;
    return () => {
      started.stop();
      lights.current = null;
      setGlows([]);
    };
  }, []);

  useLayoutEffect(() => lights.current?.realign());

  return (
    <span ref={ref} aria-hidden="true" className="tmb-spot" hidden={!glows.length} style={glows.length ? { width: `${Math.max(...glows.map((g) => g.frameWidth))}px` } : undefined}>
      {glows.map((g) => (
        <span
          key={g.id}
          className={`tmb-spot-clip tmb-tone-${g.tone}`}
          data-lit={g.lit ? '' : undefined}
          style={{ left: `${g.left}px`, top: `${g.top}px`, width: `${g.width}px`, height: `${g.height}px`, '--tmb-spot-item-radius': g.radius } as CSSProperties}
          onAnimationEnd={(e) => e.animationName === FADE_OUT && lights.current?.faded(g.id)}
        >
          <span className="tmb-spot-breath">
            {g.bands.map((paths, band) => (
              <svg key={band} className="tmb-spot-band" style={bandStyle(band)}>
                {paths.map((d, level) => d && <path key={level} d={d} fill={`var(--tmb-spot-${SPOT_LEVELS[level]})`} />)}
              </svg>
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}
