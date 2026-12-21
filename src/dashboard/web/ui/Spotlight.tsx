// Forked from Motion Primitives Spotlight (github.com/ibelick/motion-primitives, MIT), adapted to one glow per card in a single tone, seen through a grid of small squares, clipped to the row under the pointer, fading in and out while a mouse is over its card and never under reduced motion.
import { motion, useReducedMotion, useSpring } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

/** Marks the element a Spotlight lights; it needs a stacking context and a position, as .tmb-card has. */
export const SPOT_HOST = 'data-spot-host';
/** Marks a row inside a host: the glow is clipped to it and takes its tone. */
export const SPOT_ROW = 'data-spot-row';
/** A host's or a row's own tone, which wins over the tone of a status badge inside it. */
export const SPOT_TONE = 'data-spot-tone';
/** The tone a status badge declares, so a row that renders one takes its tone. */
export const STATUS_TONE = 'data-status-tone';
export const DEFAULT_SPOT_TONE = 'ok';

const SPRING = { bounce: 0, duration: 0.12 };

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

type Lit = { tone: string; frame: string; clip: string; on: boolean };

const px = (n: number) => `${Math.round(n)}px`;

export function Spotlight({ size = 360 }: { size?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const calm = useReducedMotion();
  const [lit, setLit] = useState<Lit | null>(null);
  const x = useSpring(0, SPRING);
  const y = useSpring(0, SPRING);

  useEffect(() => {
    const host = ref.current?.parentElement;
    if (!host || calm) return;
    let shown = false;
    const off = () => {
      shown = false;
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
      const frame = `${host.scrollLeft} ${host.scrollTop} ${w} ${h}`;
      const nx = e.clientX - originX - size / 2;
      const ny = e.clientY - originY - size / 2;
      if (shown) {
        x.set(nx);
        y.set(ny);
      } else {
        x.jump(nx);
        y.jump(ny);
        shown = true;
      }
      setLit((p) => (p && p.on && p.tone === found.tone && p.clip === clip && p.frame === frame ? p : { tone: found.tone, clip, frame, on: true }));
    };
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerover', move);
    host.addEventListener('pointerleave', off);
    return () => {
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerover', move);
      host.removeEventListener('pointerleave', off);
    };
  }, [calm, size, x, y]);

  const [left, top, width, height] = lit ? lit.frame.split(' ') : [];
  return (
    <span ref={ref} aria-hidden="true" className="tmb-spot" hidden={!lit} data-lit={lit?.on ? '' : undefined} style={lit ? { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` } : undefined}>
      {lit && (
        <span className={`tmb-spot-clip tmb-tone-${lit.tone}`} style={{ clipPath: lit.clip }}>
          <motion.span className="tmb-spot-glow" style={{ x, y, width: size, height: size }} />
        </span>
      )}
    </span>
  );
}
