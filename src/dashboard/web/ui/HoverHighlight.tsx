// Started as a fork of a Motion Primitives component (github.com/ibelick/motion-primitives, MIT); now a mosaic of rounded squares like GitHub's contribution graph, each at a fixed random level of the item's tone. It belongs to the item, a row or a card without one under the pointer, not to the cursor: while the pointer is inside the item a wave keeps spreading from under it, clipped to the item, and it stops and fades when the pointer leaves. On keyboard focus one wave spreads from the item's centre, settles brightest there and breathes slowly; under reduced motion the item lights still, brightest where the pointer entered. Aceternity UI's card effect was a visual reference only.
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

/** Marks the element a HoverHighlight lights, a card or a button; it needs a stacking context and a position, as .tmb-card has. With the value "rows", as on a group of buttons or a menu, only its rows ever light. */
export const HOVER_HIGHLIGHT_HOST = 'data-hover-highlight-host';
/** Marks a row inside a host, such as a list's row or a button of a group: the mosaic is clipped to it and takes its tone. */
export const HOVER_HIGHLIGHT_ROW = 'data-hover-highlight-row';
/** A host's or a row's own tone, which wins over the tone of a status badge inside it. */
export const HOVER_HIGHLIGHT_TONE = 'data-hover-highlight-tone';
/** The tone a status badge declares, so a row that renders one takes its tone. */
export const STATUS_TONE = 'data-status-tone';
export const DEFAULT_HOVER_HIGHLIGHT_TONE = 'ok';

/** The skin's colours for the mosaic, one per level on .tmb-hover-highlight-clip; its sizes, timings and strengths are the tokens on .tmb-hover-highlight. */
export const HOVER_HIGHLIGHT_LEVELS = ['grey', 'light', 'mid', 'dark'] as const;
/** How often each level falls on a square, as on a quiet contribution graph: grey most, dark least. */
export const HOVER_HIGHLIGHT_LEVEL_WEIGHTS = [0.4, 0.3, 0.2, 0.1] as const;
/** The one wave of keyboard focus lights the squares in this many groups, nearest first; the browser animates a group's opacity as one. */
export const HOVER_HIGHLIGHT_BANDS = 12;
/** How far a square may light before or after its distance's turn, as a share of the whole wave, so the wave's edge is ragged. */
export const HOVER_HIGHLIGHT_EDGE_JITTER = 0.16;
/** How fast the highlight around the origin falls off toward the item's edges: the power of a band's nearness. */
export const HOVER_HIGHLIGHT_FALLOFF = 3;
/** The pointer's wave lights the squares in this many groups, picked at random and each a little later than the last, so its edge is ragged. */
export const HOVER_HIGHLIGHT_WAVE_GROUPS = 3;
/** How long after the last scroll event the page rests: an item that only passed under a still pointer never lights. */
export const HOVER_HIGHLIGHT_REST_MS = 100;
/** How many items may still be fading out at once when the pointer sweeps over a list. */
export const HOVER_HIGHLIGHT_TRAIL = 4;

const REDUCE = '(prefers-reduced-motion: reduce)';
/** What takes no press. */
export const DISABLED = ':disabled, [aria-disabled="true"]';
const FADE_OUT = 'tmb-hover-highlight-out';
const WAVE_SOURCE = 'tmb-hover-highlight-source';
const WAVE_SQUARES = 'tmb-hover-highlight-squares';

/** The item the mosaic lights for a target: its row, else the whole host when it holds no row of its own; none when the target belongs to another host. */
export function highlightItem(host: Element, target: Element): Element | null {
  if (target.closest(`[${HOVER_HIGHLIGHT_HOST}]`) !== host) return null;
  const row = target.closest(`[${HOVER_HIGHLIGHT_ROW}]`);
  if (row && host.contains(row)) return row;
  const holdsRow = [...host.querySelectorAll(`[${HOVER_HIGHLIGHT_ROW}]`)].some((held) => held.closest(`[${HOVER_HIGHLIGHT_HOST}]`) === host);
  return holdsRow ? null : host;
}

/** What a target lights: its item, unless that is disabled, or a host of rows alone. */
function litItem(host: Element, target: Element): Element | null {
  const item = highlightItem(host, target);
  if (!item || item.matches(DISABLED)) return null;
  return item === host && host.getAttribute(HOVER_HIGHLIGHT_HOST) === 'rows' ? null : item;
}

/** What the focus lights: a tree item holds the focus around its row and its subtree, so its row is its child. */
const focusedItem = (host: Element, target: Element) => litItem(host, [...target.children].find((child) => child.hasAttribute(HOVER_HIGHLIGHT_ROW)) ?? target);

export function highlightTone(host: Element, item: Element): string {
  const badges = item === host ? [] : item.querySelectorAll(`[${STATUS_TONE}]`);
  const badgeTone = badges.length ? badges[badges.length - 1]!.getAttribute(STATUS_TONE) : null;
  return item.getAttribute(HOVER_HIGHLIGHT_TONE) ?? badgeTone ?? host.getAttribute(HOVER_HIGHLIGHT_TONE) ?? DEFAULT_HOVER_HIGHLIGHT_TONE;
}

/** A stable value in [0, 1) for a square at a grid position, the same on every draw. */
export function cellNoise(col: number, row: number, salt = 0): number {
  let h = Math.imul(col ^ salt, 0x27d4eb2d) ^ Math.imul(row + salt, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h ^ (h >>> 16), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** The level a square at a grid position holds, by HOVER_HIGHLIGHT_LEVEL_WEIGHTS. */
export function cellLevel(col: number, row: number): number {
  let roll = cellNoise(col, row);
  for (let i = 0; i < HOVER_HIGHLIGHT_LEVEL_WEIGHTS.length; i++) {
    roll -= HOVER_HIGHLIGHT_LEVEL_WEIGHTS[i]!;
    if (roll < 0) return i;
  }
  return HOVER_HIGHLIGHT_LEVEL_WEIGHTS.length - 1;
}

type Point = { x: number; y: number };
type Grid = { cell: number; gap: number; radius: number };

/** The part of an item's height the window shows; the wave is timed over it, so a list longer than the window lights at the same pace. */
type Shown = { top: number; bottom: number };

/** The squares that cover an item, as one SVG path per level for each group; `groupOf` takes a square's centre and its own stable value in [0, 1). Squares more than one window away from the shown part are left out. */
function mosaic(width: number, height: number, grid: Grid, seed: number, shown: Shown, groupCount: number, groupOf: (centre: Point, noise: number) => number): string[][] {
  const groups = Array.from({ length: groupCount }, () => HOVER_HIGHLIGHT_LEVELS.map(() => ''));
  const { cell, gap, radius: r } = grid;
  const pitch = cell + gap;
  if (cell <= 0 || width <= 0 || height <= 0) return groups;
  const cols = Math.ceil((width + gap) / pitch);
  const rows = Math.ceil((height + gap) / pitch);
  const left = (width + gap - cols * pitch) / 2;
  const top = (height + gap - rows * pitch) / 2;
  const side = cell - 2 * r;
  const square = `h${side}q${r} 0 ${r} ${r}v${side}q0 ${r}-${r} ${r}h-${side}q-${r} 0-${r}-${r}v-${side}q0-${r} ${r}-${r}z`;
  const margin = shown.bottom - shown.top;
  const firstRow = Math.max(0, Math.floor((shown.top - margin - top) / pitch));
  const lastRow = Math.min(rows, Math.ceil((shown.bottom + margin - top) / pitch));
  for (let row = firstRow; row < lastRow; row++) {
    for (let col = 0; col < cols; col++) {
      const x = left + col * pitch;
      const y = top + row * pitch;
      const group = groupOf({ x: x + cell / 2, y: y + cell / 2 }, cellNoise(col, row + seed, 7919));
      groups[group]![cellLevel(col, row + seed)] += `M${+(x + r).toFixed(2)} ${+y.toFixed(2)}${square}`;
    }
  }
  return groups;
}

/** The mosaic in the bands of a wave that spreads once: band 0 lights first, around the origin. */
export function mosaicBands(width: number, height: number, origin: Point, grid: Grid, seed = 0, shown: Shown = { top: 0, bottom: height }): string[][] {
  const farthest = Math.hypot(Math.max(origin.x, width - origin.x), Math.max(origin.y - shown.top, shown.bottom - origin.y)) || 1;
  return mosaic(width, height, grid, seed, shown, HOVER_HIGHLIGHT_BANDS, (centre, noise) => {
    const turn = Math.hypot(centre.x - origin.x, centre.y - origin.y) / farthest + (noise - 0.5) * HOVER_HIGHLIGHT_EDGE_JITTER;
    return Math.min(HOVER_HIGHLIGHT_BANDS - 1, Math.max(0, Math.floor(turn * HOVER_HIGHLIGHT_BANDS)));
  });
}

/** The mosaic in the random groups of the pointer's wave, which hold for every origin, so a moving pointer redraws no square. */
export function mosaicWaveGroups(width: number, height: number, grid: Grid, seed = 0, shown: Shown = { top: 0, bottom: height }): string[][] {
  return mosaic(width, height, grid, seed, shown, HOVER_HIGHLIGHT_WAVE_GROUPS, (_, noise) => Math.floor(noise * HOVER_HIGHLIGHT_WAVE_GROUPS));
}

type Box = { left: number; top: number; width: number; height: number; radius: string; frameWidth: number };
type Glow = Box & { id: number; item: Element; tone: string; origin: Point; wave: boolean; groups: string[][]; lit: boolean };

const reducedMotion = () => window.matchMedia?.(REDUCE).matches ?? false;

/** An item's box in its host's scrolled content, so the mosaic scrolls with the item. */
function boxOf(host: HTMLElement, item: Element, layer: Element): Box {
  const at = host.getBoundingClientRect();
  const originX = at.left + host.clientLeft - host.scrollLeft;
  const originY = at.top + host.clientTop - host.scrollTop;
  let frameWidth = host.clientWidth;
  for (const child of host.children) if (child !== layer) frameWidth = Math.max(frameWidth, child.getBoundingClientRect().right - originX);
  const radius = getComputedStyle(item).borderRadius;
  if (item === host) return { left: 0, top: 0, width: frameWidth, height: host.clientHeight, radius, frameWidth };
  const r = item.getBoundingClientRect();
  return { left: r.left - originX, top: r.top - originY, width: r.width, height: r.height, radius, frameWidth };
}

function groupsOf(layer: Element, item: Element, box: Box, origin: Point, wave: boolean): string[][] {
  const style = getComputedStyle(layer);
  const token = (name: string) => parseFloat(style.getPropertyValue(`--tmb-hover-highlight-${name}`)) || 0;
  const size = box.height <= token('small-item') ? 'small-' : '';
  const grid = { cell: token(`${size}cell`), gap: token(`${size}gap`), radius: token(`${size}radius`) };
  const itemTop = item.getBoundingClientRect().top;
  const top = Math.min(box.height, Math.max(0, -itemTop));
  const shown = { top, bottom: Math.max(top, Math.min(box.height, window.innerHeight - itemTop)) };
  const seed = Math.round(box.top);
  return wave ? mosaicWaveGroups(box.width, box.height, grid, seed, shown) : mosaicBands(box.width, box.height, origin, grid, seed, shown);
}

/** Puts the running wave's origin at a point of the window, by transforms alone: the squares take the opposite move and so stay in place. */
function placeWave(layer: Element, at: Point): void {
  const source = layer.querySelector<HTMLElement>(`[data-lit] > .${WAVE_SOURCE}`);
  if (!source) return;
  const clip = source.parentElement!.getBoundingClientRect();
  const x = at.x - clip.left;
  const y = at.y - clip.top;
  source.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  for (const squares of source.querySelectorAll<HTMLElement>(`.${WAVE_SQUARES}`)) squares.style.transform = `translate3d(${-x}px, ${-y}px, 0)`;
}

/** Lights the items of one host and returns what stops it and what brings lit mosaics back in line with a changed page. */
function lightItems(host: HTMLElement, layer: HTMLElement, show: (glows: Glow[]) => void) {
  const held: Record<'pointer' | 'focus', Element | null> = { pointer: null, focus: null };
  let glows: Glow[] = [];
  let nextId = 0;
  let pointer: Point = { x: 0, y: 0 };
  let frame: number | null = null;
  let scrolling: ReturnType<typeof setTimeout> | null = null;
  let passing: Element | null = null;

  const set = (next: Glow[]) => {
    glows = next;
    show(next);
  };
  const light = (item: Element, from: Point | null) => {
    const wave = item === held.pointer && !reducedMotion();
    const before = glows.find((g) => g.lit && g.item === item);
    if (before?.wave === wave) return;
    const box = boxOf(host, item, layer);
    const r = item.getBoundingClientRect();
    const origin = from ? { x: from.x - r.left, y: from.y - r.top } : { x: box.width / 2, y: box.height / 2 };
    const glow: Glow = { ...box, id: before?.id ?? nextId++, item, tone: highlightTone(host, item), origin, wave, groups: groupsOf(layer, item, box, origin, wave), lit: true };
    set(before ? glows.map((g) => (g === before ? glow : g)) : [...glows, glow]);
    resizes?.observe(item);
  };
  const dim = (item: Element) => {
    if (item === held.pointer || item === held.focus) return light(item, null);
    if (item !== host) resizes?.unobserve(item);
    const fading = reducedMotion() ? glows.filter((g) => g.item !== item) : glows.map((g) => (g.item === item && g.lit ? { ...g, lit: false } : g));
    const old = fading.filter((g) => !g.lit).slice(0, -HOVER_HIGHLIGHT_TRAIL);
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
    const isGone = (item: Element) => !host.contains(item) || item.matches(DISABLED);
    for (const by of ['pointer', 'focus'] as const) if (held[by] && isGone(held[by])) held[by] = null;
    const next = glows.flatMap((g) => {
      if (isGone(g.item)) return [];
      const box = boxOf(host, g.item, layer);
      const tone = g.lit ? highlightTone(host, g.item) : g.tone;
      const resized = box.width !== g.width || box.height !== g.height;
      if (!resized && box.left === g.left && box.top === g.top && box.frameWidth === g.frameWidth && tone === g.tone) return [g];
      return [{ ...g, ...box, tone, groups: resized ? groupsOf(layer, g.item, box, g.origin, g.wave) : g.groups }];
    });
    if (next.length !== glows.length || next.some((g, i) => g !== glows[i])) set(next);
  };
  const resizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(realign);
  resizes?.observe(host);

  const place = () => {
    if (held.pointer) placeWave(layer, pointer);
  };
  const follow = () => {
    if (!held.pointer || frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      place();
    });
  };
  const enter = (e: PointerEvent) => {
    const mouse = e.pointerType !== 'touch' && e.target instanceof Element;
    if (mouse) pointer = { x: e.clientX, y: e.clientY };
    const item = mouse ? litItem(host, e.target as Element) : null;
    if (scrolling === null || item === held.pointer) return hold('pointer', item, pointer);
    passing = item;
    hold('pointer', null);
  };
  const rest = () => {
    scrolling = null;
    if (passing && host.contains(passing)) hold('pointer', passing, pointer);
    passing = null;
  };
  const scroll = () => {
    follow();
    if (scrolling !== null) clearTimeout(scrolling);
    scrolling = setTimeout(rest, HOVER_HIGHLIGHT_REST_MS);
  };
  const move = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    pointer = { x: e.clientX, y: e.clientY };
    follow();
  };
  const leave = () => {
    passing = null;
    hold('pointer', null);
  };
  const focus = (e: FocusEvent) => {
    const el = e.target as Element;
    hold('focus', el.matches(':focus-visible') ? focusedItem(host, el) : null);
  };
  const blur = (e: FocusEvent) => {
    if (!(e.relatedTarget instanceof Node && host.contains(e.relatedTarget))) hold('focus', null);
  };
  host.addEventListener('pointerover', enter);
  host.addEventListener('pointermove', move, { passive: true });
  host.addEventListener('pointerleave', leave);
  document.addEventListener('scroll', scroll, { capture: true, passive: true });
  host.addEventListener('focusin', focus);
  host.addEventListener('focusout', blur);
  return {
    realign,
    place,
    faded: (id: number) => set(glows.filter((g) => g.id !== id)),
    stop: () => {
      resizes?.disconnect();
      host.removeEventListener('pointerover', enter);
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', leave);
      document.removeEventListener('scroll', scroll, { capture: true });
      if (frame !== null) cancelAnimationFrame(frame);
      if (scrolling !== null) clearTimeout(scrolling);
      host.removeEventListener('focusin', focus);
      host.removeEventListener('focusout', blur);
    },
  };
}

/** A band's turn in the wave, 0 to 1, and its share of the highlight, 1 at the origin to 0 at the farthest edge. */
export function bandStyle(band: number): CSSProperties {
  const turn = band / (HOVER_HIGHLIGHT_BANDS - 1);
  return { '--tmb-hover-highlight-turn': turn, '--tmb-hover-highlight-near': (1 - turn) ** HOVER_HIGHLIGHT_FALLOFF } as CSSProperties;
}

const squarePaths = (levels: string[]) => levels.map((d, level) => d && <path key={level} d={d} fill={`var(--tmb-hover-highlight-${HOVER_HIGHLIGHT_LEVELS[level]})`} />);

/** The squares at rest, and over them the wave's brighter copy, seen only through a ring that grows around the source. */
function RunningWave({ groups }: { groups: string[][] }) {
  return (
    <>
      <svg className="tmb-hover-highlight-base">
        {groups.map((levels, i) => (
          <g key={i}>{squarePaths(levels)}</g>
        ))}
      </svg>
      <span className={WAVE_SOURCE}>
        {groups.map((levels, i) => (
          <span key={i} className="tmb-hover-highlight-ring" style={{ '--tmb-hover-highlight-late': i / (HOVER_HIGHLIGHT_WAVE_GROUPS - 1) } as CSSProperties}>
            <svg className={WAVE_SQUARES}>{squarePaths(levels)}</svg>
          </span>
        ))}
      </span>
    </>
  );
}

function SettledWave({ bands }: { bands: string[][] }) {
  return (
    <span className="tmb-hover-highlight-breath">
      {bands.map((levels, band) => (
        <svg key={band} className="tmb-hover-highlight-band" style={bandStyle(band)}>
          {squarePaths(levels)}
        </svg>
      ))}
    </span>
  );
}

export function HoverHighlight() {
  const ref = useRef<HTMLSpanElement>(null);
  const lights = useRef<ReturnType<typeof lightItems> | null>(null);
  const [glows, setGlows] = useState<Glow[]>([]);

  useLayoutEffect(() => {
    const layer = ref.current;
    const host = layer?.parentElement;
    if (!layer || !host) return;
    const started = lightItems(host, layer, setGlows);
    lights.current = started;
    return () => {
      started.stop();
      lights.current = null;
      setGlows([]);
    };
  }, []);

  useLayoutEffect(() => {
    lights.current?.realign();
    lights.current?.place();
  });

  return (
    <span ref={ref} aria-hidden="true" className="tmb-hover-highlight" hidden={!glows.length} style={glows.length ? { width: `${Math.max(...glows.map((g) => g.frameWidth))}px`, minHeight: `${Math.max(...glows.map((g) => g.top + g.height))}px` } : undefined}>
      {glows.map((g) => (
        <span
          key={g.id}
          className={`tmb-hover-highlight-clip tmb-tone-${g.tone}`}
          data-lit={g.lit ? '' : undefined}
          style={{ left: `${g.left}px`, top: `${g.top}px`, width: `${g.width}px`, height: `${g.height}px`, '--tmb-hover-highlight-item-radius': g.radius, '--tmb-hover-highlight-item-width': `${g.width}px`, '--tmb-hover-highlight-item-height': `${g.height}px` } as CSSProperties}
          onAnimationEnd={(e) => e.animationName === FADE_OUT && lights.current?.faded(g.id)}
        >
          {g.wave ? <RunningWave groups={g.groups} /> : <SettledWave bands={g.groups} />}
        </span>
      ))}
    </span>
  );
}
