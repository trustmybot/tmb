// The digital rain background: teal and green glyph columns, redrawn whole on every step from each
// column's state, so every glyph's brightness is a function of its age alone and no region can glow
// brighter than the rest.
import { useEffect, useRef } from 'react';
import { isNight } from '../theme/index.ts';

const GLYPHS = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾜﾝ0123456789{}<>=/*+;:';
const PALETTE = {
  night: { teal: '#2dd4bf', green: '#3fb950' },
  day: { teal: '#0d9488', green: '#1a7f37' },
};
const CELL = 20;
const STEP_MS = 70;
const TRAIL = 26;
const MAX_PIXEL_RATIO = 2;

type Column = { head: number; glyphs: string[] };

const glyph = () => GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!;
const restartRow = (rows: number) => -Math.floor(Math.random() * rows * 0.6);

/** A column caught at a random point of its fall, so the first frame already looks like every later one. */
function newColumn(rows: number): Column {
  const head = Math.floor(Math.random() * (rows + TRAIL + rows * 0.6)) - Math.floor(rows * 0.6);
  return { head, glyphs: Array.from({ length: rows }, glyph) };
}

/** The brightness of a trail glyph `age` steps behind its head, 1 at the head down to near 0. */
export const trailAlpha = (age: number) => (1 - age / TRAIL) ** 1.6;

export function DigitalRain({ still }: { still: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let columns: Column[] = [];
    let rows = 0;
    let raf = 0;
    let last = 0;

    const draw = () => {
      const palette = isNight() ? PALETTE.night : PALETTE.day;
      const ratio = canvas.width / window.innerWidth;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      ctx.font = `${CELL - 4}px ui-monospace, Menlo, monospace`;
      ctx.textBaseline = 'bottom';
      columns.forEach((column, i) => {
        ctx.fillStyle = i % 3 === 0 ? palette.green : palette.teal;
        for (let age = 0; age < TRAIL; age++) {
          const row = column.head - age;
          if (row < 0 || row >= rows) continue;
          ctx.globalAlpha = trailAlpha(age);
          ctx.fillText(column.glyphs[row]!, i * CELL + 2, (row + 1) * CELL);
        }
      });
      ctx.globalAlpha = 1;
    };
    const step = () => {
      for (const column of columns) {
        column.head += 1;
        if (column.head >= 0 && column.head < rows) column.glyphs[column.head] = glyph();
        if (column.head - TRAIL >= rows) column.head = restartRow(rows);
      }
    };
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
      canvas.width = Math.max(1, Math.round(window.innerWidth * ratio));
      canvas.height = Math.max(1, Math.round(window.innerHeight * ratio));
      rows = Math.ceil(window.innerHeight / CELL);
      const count = Math.ceil(window.innerWidth / CELL);
      columns = columns.slice(0, count);
      for (const column of columns) while (column.glyphs.length < rows) column.glyphs.push(glyph());
      while (columns.length < count) columns.push(newColumn(rows));
      draw();
    };
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < STEP_MS) return;
      last = now;
      step();
      draw();
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && !still) raf = requestAnimationFrame(tick);
    };
    const mode = new MutationObserver(draw);

    resize();
    sync();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', sync);
    mode.observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-mode'] });
    return () => {
      cancelAnimationFrame(raf);
      mode.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [still]);
  return <canvas ref={ref} className="tmb-rain" aria-hidden="true" />;
}
