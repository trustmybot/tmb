// Started as a fork of Motion Primitives Spotlight (github.com/ibelick/motion-primitives, MIT); now a mosaic of rounded squares like GitHub's contribution graph, each at a fixed random level of the card's tone, lit as a soft wave that spreads from the pointer and eases after it, clipped to the row under the pointer, drawn on one small canvas only while a mouse is over its card, and never under reduced motion. Aceternity UI's card spotlight was a visual reference only.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

/** Marks the element a Spotlight lights; it needs a stacking context and a position, as .tmb-card has. */
export const SPOT_HOST = 'data-spot-host';
/** Marks a row inside a host: the glow is clipped to it and takes its tone. */
export const SPOT_ROW = 'data-spot-row';
/** A host's or a row's own tone, which wins over the tone of a status badge inside it. */
export const SPOT_TONE = 'data-spot-tone';
/** The tone a status badge declares, so a row that renders one takes its tone. */
export const STATUS_TONE = 'data-status-tone';
export const DEFAULT_SPOT_TONE = 'ok';

/** The skin's tokens for the mosaic: --tmb-spot-cell, -gap, -radius and -reach on .tmb-spot, and one colour per level on .tmb-spot-clip. */
export const SPOT_LEVELS = ['grey', 'light', 'mid', 'dark'] as const;
/** How often each level falls on a square, as on a quiet contribution graph: grey most, dark least. */
export const SPOT_LEVEL_WEIGHTS = [0.4, 0.3, 0.2, 0.1] as const;
/** The time constant of the lit centre's easing after the pointer. */
export const SPOT_FOLLOW_MS = 110;
/** The time constant of the wave's growth outward from where the pointer entered. */
export const SPOT_GROW_MS = 320;
/** How far each square's own edge of the wave may sit from the round one, as a share of the reach. */
export const SPOT_EDGE_JITTER = 0.35;
/** The ripple that runs outward through the lit squares: its depth, its wavelength in squares and its period. */
export const SPOT_RIPPLE = { depth: 0.22, cells: 5, periodMs: 2200 } as const;

const REDUCE = '(prefers-reduced-motion: reduce)';

export interface SpotTarget {
  tone: string;
  row: Element | null;
}

/** Which tone, and which row, the glow takes at a pointer target: none when the target belongs to another host. */
export function spotTarget(host: Element, target: Element): SpotTarget | null {
  if (target.closest(`[${SPOT_HOST}]`) !== host) return null;
  const row = target.closest(`[${SPOT_ROW}]`);
  const inRow = row && host.contains(row) ? row : null;
  const badges = inRow ? inRow.querySelectorAll(`[${STATUS_TONE}]`) : [];
  const badgeTone = badges.length ? badges[badges.length - 1]!.getAttribute(STATUS_TONE) : null;
  const tone = inRow?.getAttribute(SPOT_TONE) ?? badgeTone ?? host.getAttribute(SPOT_TONE) ?? DEFAULT_SPOT_TONE;
  return { tone, row: inRow };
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

/** How strongly a square at a distance from the lit centre shows, 0 to 1: a soft falloff to zero at its own edge of the reach, with the ripple running through it. */
export function waveStrength(distance: number, reach: number, edge: number, ripplePhase: number, pitch: number): number {
  if (reach <= 0) return 0;
  const t = distance / (reach * (1 - SPOT_EDGE_JITTER / 2 + SPOT_EDGE_JITTER * edge));
  if (t >= 1) return 0;
  const falloff = 1 - t * t * (3 - 2 * t);
  const ripple = 1 - SPOT_RIPPLE.depth * (0.5 + 0.5 * Math.cos(2 * Math.PI * (distance / (pitch * SPOT_RIPPLE.cells) - ripplePhase)));
  return falloff * ripple;
}

/** Eases a value toward its target over a time constant, the same at any frame rate. */
export const ease = (from: number, to: number, dtMs: number, tauMs: number) => from + (to - from) * (1 - Math.exp(-Math.max(0, dtMs) / tauMs));

type Lit = { tone: string; frame: string; clip: string; on: boolean };
type Mosaic = { cell: number; gap: number; radius: number; reach: number; pitch: number; side: number; colours: string[]; tone: string };

const px = (n: number) => `${Math.round(n)}px`;
const token = (style: CSSStyleDeclaration, name: string) => parseFloat(style.getPropertyValue(name)) || 0;

function subscribeCalm(change: () => void) {
  const query = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(REDUCE) : null;
  query?.addEventListener?.('change', change);
  return () => query?.removeEventListener?.('change', change);
}
const calmNow = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(REDUCE).matches : false);

function readMosaic(spot: HTMLElement, canvas: HTMLCanvasElement, tone: string): Mosaic {
  const style = getComputedStyle(spot);
  const cell = token(style, '--tmb-spot-cell');
  const gap = token(style, '--tmb-spot-gap');
  const pitch = cell + gap;
  const reach = token(style, '--tmb-spot-reach');
  const colours = SPOT_LEVELS.map((level) => {
    canvas.style.color = `var(--tmb-spot-${level})`;
    return getComputedStyle(canvas).color;
  });
  canvas.style.color = '';
  const side = pitch > 0 ? (Math.ceil((2 * reach) / pitch) + 2) * pitch : 0;
  return { cell, gap, radius: token(style, '--tmb-spot-radius'), reach, pitch, side, colours, tone };
}

export function Spotlight() {
  const ref = useRef<HTMLSpanElement>(null);
  const clipRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const calm = useSyncExternalStore(subscribeCalm, calmNow, () => false);
  const [lit, setLit] = useState<Lit | null>(null);

  useEffect(() => {
    const spot = ref.current;
    const host = spot?.parentElement;
    if (!spot || !host || calm) {
      setLit(null);
      return;
    }
    const pointer = { x: 0, y: 0 };
    const centre = { x: 0, y: 0 };
    let reach = 0;
    let over = false;
    let frame = 0;
    let last = 0;
    let mosaic: Mosaic | null = null;

    const draw = (now: number) => {
      frame = 0;
      if (!over) return;
      const dt = last ? now - last : 0;
      last = now;
      const canvas = canvasRef.current;
      const clip = clipRef.current;
      const tone = clip?.getAttribute('data-tone') ?? '';
      if (canvas && clip && (!mosaic || mosaic.tone !== tone)) mosaic = readMosaic(spot, canvas, tone);
      const ctx = canvas && mosaic && mosaic.pitch > 0 ? canvas.getContext?.('2d') : null;
      if (canvas && mosaic && ctx) {
        centre.x = ease(centre.x, pointer.x, dt, SPOT_FOLLOW_MS);
        centre.y = ease(centre.y, pointer.y, dt, SPOT_FOLLOW_MS);
        reach = ease(reach, mosaic.reach, dt, SPOT_GROW_MS);
        paint(canvas, ctx, mosaic, centre.x + host.scrollLeft, centre.y + host.scrollTop, host.scrollLeft, host.scrollTop, reach, now);
      }
      frame = requestAnimationFrame(draw);
    };

    const stop = () => {
      over = false;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    const off = () => {
      stop();
      setLit((p) => (p && p.on ? { ...p, on: false } : p));
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return off();
      const found = e.target instanceof Element ? spotTarget(host, e.target) : null;
      if (!found) return off();
      const box = host.getBoundingClientRect();
      const originX = box.left + host.clientLeft;
      const originY = box.top + host.clientTop;
      const w = host.clientWidth;
      const h = host.clientHeight;
      let clip = 'inset(0px 0px 0px 0px)';
      if (found.row) {
        const r = found.row.getBoundingClientRect();
        clip = `inset(${px(r.top - originY)} ${px(w - (r.right - originX))} ${px(h - (r.bottom - originY))} ${px(r.left - originX)})`;
      }
      const at = `${host.scrollLeft} ${host.scrollTop} ${w} ${h}`;
      pointer.x = e.clientX - originX;
      pointer.y = e.clientY - originY;
      if (!over) {
        over = true;
        centre.x = pointer.x;
        centre.y = pointer.y;
        reach = 0;
        last = 0;
        mosaic = null;
      }
      if (!frame) frame = requestAnimationFrame(draw);
      setLit((p) => (p && p.on && p.tone === found.tone && p.clip === clip && p.frame === at ? p : { tone: found.tone, clip, frame: at, on: true }));
    };
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerover', move);
    host.addEventListener('pointerleave', off);
    return () => {
      stop();
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerover', move);
      host.removeEventListener('pointerleave', off);
    };
  }, [calm]);

  const [left, top, width, height] = lit ? lit.frame.split(' ') : [];
  return (
    <span ref={ref} aria-hidden="true" className="tmb-spot" hidden={!lit} data-lit={lit?.on ? '' : undefined} style={lit ? { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` } : undefined}>
      {lit && (
        <span ref={clipRef} className={`tmb-spot-clip tmb-tone-${lit.tone}`} data-tone={lit.tone} style={{ clipPath: lit.clip }}>
          <canvas ref={canvasRef} className="tmb-spot-mosaic" />
        </span>
      )}
    </span>
  );
}

function paint(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, m: Mosaic, cx: number, cy: number, scrollX: number, scrollY: number, reach: number, now: number) {
  const dpr = window.devicePixelRatio || 1;
  const size = Math.round(m.side * dpr);
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size;
    canvas.height = size;
    canvas.style.width = `${m.side}px`;
    canvas.style.height = `${m.side}px`;
  }
  const col0 = Math.floor((cx - m.side / 2) / m.pitch);
  const row0 = Math.floor((cy - m.side / 2) / m.pitch);
  const originX = col0 * m.pitch;
  const originY = row0 * m.pitch;
  canvas.style.transform = `translate(${originX - scrollX}px, ${originY - scrollY}px)`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, m.side, m.side);
  const count = Math.round(m.side / m.pitch);
  const phase = now / SPOT_RIPPLE.periodMs;
  const inset = m.gap / 2;
  for (let j = 0; j < count; j++) {
    for (let i = 0; i < count; i++) {
      const col = col0 + i;
      const row = row0 + j;
      const x = i * m.pitch + inset;
      const y = j * m.pitch + inset;
      const strength = waveStrength(Math.hypot(originX + x + m.cell / 2 - cx, originY + y + m.cell / 2 - cy), reach, cellNoise(col, row, 7919), phase, m.pitch);
      if (strength <= 0.01) continue;
      ctx.globalAlpha = strength;
      ctx.fillStyle = m.colours[cellLevel(col, row)]!;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, m.cell, m.cell, m.radius);
      else ctx.rect(x, y, m.cell, m.cell);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}
