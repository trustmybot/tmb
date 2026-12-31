// The pieces every chart shares: the series' fill patterns, the legend swatch, a focusable bar that
// grows once on first show, the tooltip and the frame that sizes a chart to its container.
import { useParentSize } from '@visx/responsive';
import { BarRounded } from '@visx/shape';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { type ChartLink, linkWords } from './csv.ts';
import { GROWN } from './spareHeight.ts';
import { BAR_GROW_MS, BAR_STAGGER_MS, CHIP_RADIUS, MAX_LEGEND_ENTRIES, patternId, type Series, type SeriesLook, seriesLook, type SeriesPattern, svgId, TOOLTIP_OFFSET } from './series.ts';

const PATTERN_SIZE = 6;
const OUTLINE_WIDTH = 1.5;
/** A chart drawn before its container is measured, as on the server, is drawn this wide and scales to fit. */
export const FALLBACK_WIDTH = 640;
export const LABEL_CLASS = 'fill-(--tmb-chart-label) text-[11px] tabular-nums';

const washStyle = (colour: string): CSSProperties => ({ fill: colour, fillOpacity: 'var(--tmb-chart-wash)' });

const LINE_WIDTH = 1.5;
const FINE_SIZE = 4;
const DENSE_SIZE = 3;

const WIDE_SIZE = 8;

/** The marks of the patterns that are one path on their tile: a line drawn along `d`, or a shape filled with it. */
const PATH_TILES: Partial<Record<SeriesPattern, { size: number; d: string; filled?: true }>> = {
  grid: { size: PATTERN_SIZE, d: 'M3 0V6M0 3H6' },
  rings: { size: WIDE_SIZE, d: 'M4 1.6A2.4 2.4 0 1 1 4 6.4A2.4 2.4 0 1 1 4 1.6Z' },
  squares: { size: PATTERN_SIZE, d: 'M1.5 1.5H4.5V4.5H1.5Z', filled: true },
  dashes: { size: PATTERN_SIZE, d: 'M0 1.5H3.5M3 4.5H6M0 4.5H0.5' },
  zigzag: { size: PATTERN_SIZE, d: 'M0 4.5L3 1.5L6 4.5' },
  triangles: { size: WIDE_SIZE, d: 'M4 1L7.2 7H0.8Z', filled: true },
  plus: { size: WIDE_SIZE, d: 'M4 1.5V6.5M1.5 4H6.5' },
  checks: { size: PATTERN_SIZE, d: 'M0 0H3V3H0ZM3 3H6V6H3Z', filled: true },
  bricks: { size: WIDE_SIZE, d: 'M0 0.75H8M0 4.75H8M2 0.75V4.75M6 4.75V8' },
  diamonds: { size: WIDE_SIZE, d: 'M4 0.8L7.2 4L4 7.2L0.8 4Z', filled: true },
  crosses: { size: WIDE_SIZE, d: 'M2 2L6 6M6 2L2 6' },
  waves: { size: WIDE_SIZE, d: 'M0 4C1.3 1 2.7 1 4 4S6.7 7 8 4' },
  'dotted-lines': { size: WIDE_SIZE, d: 'M0 1.5H8M1 5.5H3M5 5.5H7' },
  corners: { size: WIDE_SIZE, d: 'M1.5 6.5V1.5H6.5' },
  chevrons: { size: WIDE_SIZE, d: 'M2 0L6 4L2 8' },
};

/** The tile each pattern repeats: its size, its turn, and the marks drawn on the wash. */
function patternTile(pattern: SeriesPattern, colour: string): { size: number; turn?: string; marks: ReactNode } {
  const stroke = { stroke: colour, strokeWidth: LINE_WIDTH };
  const path = PATH_TILES[pattern];
  if (path) return { size: path.size, marks: <path d={path.d} style={path.filled ? { fill: colour } : { ...stroke, fill: 'none' }} /> };
  switch (pattern) {
    case 'solid':
      return { size: PATTERN_SIZE, marks: <rect width={PATTERN_SIZE} height={PATTERN_SIZE} style={{ fill: colour }} /> };
    case 'hatch':
      return { size: PATTERN_SIZE, turn: 'rotate(45)', marks: <line x1={1} x2={1} y1={0} y2={PATTERN_SIZE} style={{ stroke: colour, strokeWidth: 2 }} /> };
    case 'back-hatch':
      return { size: PATTERN_SIZE, turn: 'rotate(-45)', marks: <line x1={1} x2={1} y1={0} y2={PATTERN_SIZE} style={{ stroke: colour, strokeWidth: 2 }} /> };
    case 'dots':
      return { size: PATTERN_SIZE, marks: <circle cx={PATTERN_SIZE / 2} cy={PATTERN_SIZE / 2} r={1.4} style={{ fill: colour }} /> };
    case 'crosshatch':
      return {
        size: PATTERN_SIZE,
        turn: 'rotate(45)',
        marks: (
          <>
            <line x1={1} x2={1} y1={0} y2={PATTERN_SIZE} style={stroke} />
            <line x1={0} x2={PATTERN_SIZE} y1={1} y2={1} style={stroke} />
          </>
        ),
      };
    case 'vertical':
      return { size: FINE_SIZE, marks: <line x1={1} x2={1} y1={0} y2={FINE_SIZE} style={stroke} /> };
    case 'horizontal':
      return { size: FINE_SIZE, marks: <line x1={0} x2={FINE_SIZE} y1={1} y2={1} style={stroke} /> };
    case 'dense-dots':
      return { size: DENSE_SIZE, marks: <circle cx={DENSE_SIZE / 2} cy={DENSE_SIZE / 2} r={0.8} style={{ fill: colour }} /> };
    default:
      return { size: PATTERN_SIZE, marks: null };
  }
}

/** One <pattern> per series look, under ids made from `prefix`. */
export function SeriesPatterns({ prefix, looks }: { prefix: string; looks: readonly SeriesLook[] }) {
  return (
    <defs>
      {looks.map((look, i) => {
        const { size, turn, marks } = patternTile(look.pattern, look.colour);
        return (
          <pattern key={look.key} id={patternId(prefix, i)} data-pattern={look.pattern} width={size} height={size} patternUnits="userSpaceOnUse" patternTransform={turn}>
            {look.pattern !== 'solid' && <rect width={size} height={size} style={washStyle(look.colour)} />}
            {marks}
          </pattern>
        );
      })}
    </defs>
  );
}

/** The style that paints a bar of a look: its pattern, and for the outline pattern its stroke. */
export const barStyle = (prefix: string, index: number, look: SeriesLook): CSSProperties =>
  ({ fill: `url(#${patternId(prefix, index)})`, '--series': look.colour, '--series-stroke': look.pattern === 'outline' ? OUTLINE_WIDTH : 0 }) as CSSProperties;

/** A small sample of a series' pattern, for a legend or a list. */
export function Swatch({ look }: { look: SeriesLook }) {
  const prefix = svgId(useId());
  return (
    <svg width={26} height={14} aria-hidden="true" data-swatch={look.pattern} className="shrink-0">
      <SeriesPatterns prefix={prefix} looks={[look]} />
      <BarRounded x={0.75} y={0.75} width={24.5} height={12.5} radius={CHIP_RADIUS} all style={barStyle(prefix, 0, look)} className="stroke-(--series) [stroke-width:var(--series-stroke)]" />
    </svg>
  );
}

/** A small square in the colour of the series or period whose name stands beside it in words, which alone is read aloud. */
export const ColourMark = ({ colour }: { colour: string }) => <span aria-hidden="true" data-colour-mark="" className="tmb-colour-mark" style={{ background: colour }} />;

/** A series' name as a reader sees it: a status series shows its status's icon before its word. */
export function SeriesName({ look }: { look: SeriesLook }) {
  const Icon = look.icon;
  return (
    <span className={`inline-flex items-center gap-1 ${look.tone ? `tmb-tone-${look.tone}` : ''}`}>
      {Icon && (
        <span aria-hidden="true" className="inline-flex">
          <Icon size={12} className="shrink-0 text-(--tone-text)" />
        </span>
      )}
      <span className="text-fg">{look.label}</span>
    </span>
  );
}

export interface LegendEntry {
  series: Series;
  /** The series' total or share, shown beside its name. */
  value?: string;
}

/** Each series' pattern beside its word and value, in the chart's series order; past the limit, a count of the rest. */
export function Legend({ entries }: { entries: readonly LegendEntry[] }) {
  if (entries.length === 0) return null;
  const shown = entries.slice(0, MAX_LEGEND_ENTRIES);
  const rest = entries.length - shown.length;
  return (
    <ul aria-label="Legend" className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {shown.map((entry) => {
        const look = seriesLook(entry.series);
        return (
          <li key={look.key} data-series={look.key} className="inline-flex items-center gap-1.5">
            <Swatch look={look} />
            <SeriesName look={look} />
            {entry.value !== undefined && <span className="text-fg-muted tabular-nums">{entry.value}</span>}
          </li>
        );
      })}
      {rest > 0 && <li className="text-fg-muted">and {rest} more</li>}
    </ul>
  );
}

/** Whether bars mounting now should grow: only on the chart's first show, and never under reduced motion. */
export function useGrowOnce(): boolean {
  const calm = useReducedMotion();
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
  });
  return !calm && !shown.current;
}

export interface RowGrowth {
  calm: boolean;
  /** The places of the rows drawn so far. */
  seen: Set<number>;
}

/** What the rows of one chart, drawn as they come near the window, share to grow their bars once each. */
export function useRowGrowth(): RowGrowth {
  const calm = useReducedMotion() ?? false;
  const [seen] = useState(() => new Set<number>());
  return useMemo(() => ({ calm, seen }), [calm, seen]);
}

/** Whether the bar of the row at `place`, mounting now, should grow: when that place is first drawn, and in a chart drawn whole only on its first show. */
export function useGrowsAt({ calm, seen }: RowGrowth, place: number, isWhole: boolean): boolean {
  const [grows] = useState(() => !calm && (isWhole ? seen.size === 0 : !seen.has(place)));
  useEffect(() => void seen.add(place), [seen, place]);
  return grows;
}

const NEXT_KEYS = ['ArrowRight', 'ArrowDown'];
const PREVIOUS_KEYS = ['ArrowLeft', 'ArrowUp'];

/** The mark an arrow key, Home or End moves to from mark `current` of `count`; null when the key moves nowhere. */
export function steppedTo(key: string, current: number, count: number): number | null {
  const step = NEXT_KEYS.includes(key) ? 1 : PREVIOUS_KEYS.includes(key) ? -1 : 0;
  const to = key === 'Home' ? 0 : key === 'End' ? count - 1 : current + step;
  return to === current || to < 0 || to >= count ? null : to;
}

/** One tab stop for a chart of many marks: the arrow keys, Home and End move the focus among the `count` marks under `marks`. */
export function useArrowKeys(count: number, first = 0) {
  const [reached, reach] = useState(first);
  const marks = useRef<SVGGElement>(null);
  const current = Math.min(reached, count - 1);
  const onKeyDown = (e: KeyboardEvent) => {
    const to = steppedTo(e.key, current, count);
    if (to === null) return;
    e.preventDefault();
    reach(to);
    marks.current?.querySelectorAll<SVGElement>('[data-mark]')[to]?.focus();
  };
  return { marks, current, reach, onKeyDown };
}

export interface Tip {
  x: number;
  y: number;
  text: string;
  /** The colour of the series the text names, shown as a mark before it. */
  colour?: string;
}

const isSameTip = (a: Tip | null, b: Tip | null) => a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && a.text === b.text && a.colour === b.colour);

/** The tooltip a chart shows now, held outside its state: a new one draws `ChartTip` again and none of the marks. */
export class ShownTip {
  #now: Tip | null = null;
  readonly #listeners = new Set<() => void>();
  readonly now = () => this.#now;
  readonly show = (tip: Tip | null) => {
    if (isSameTip(this.#now, tip)) return;
    this.#now = tip;
    for (const heard of this.#listeners) heard();
  };
  /** Hides the tooltip; given `of`, only while that is the one shown. */
  readonly hide = (of: Tip | null = this.#now) => {
    if (isSameTip(of, this.#now)) this.show(null);
  };
  readonly subscribe = (heard: () => void) => {
    this.#listeners.add(heard);
    return () => void this.#listeners.delete(heard);
  };
}

export function useTip() {
  const [tip] = useState(() => new ShownTip());
  return { tip, show: tip.show, hide: tip.hide };
}

interface TipOfMark {
  tip: Tip;
  onShow?: (tip: Tip) => void;
  onHide?: (of?: Tip) => void;
  isDrawn?: boolean;
}

/** What a mark listens to for its tooltip, which goes with the mark: one taken away under the mouse or the focus hears no leave and no blur. */
function useTipOfMark({ tip, onShow, onHide, isDrawn = true }: TipOfMark) {
  const shown = useRef<Tip>(null);
  const show = () => {
    shown.current = tip;
    onShow?.(tip);
  };
  const hide = () => onHide?.();
  const taken = useEffectEvent(() => {
    if (shown.current) onHide?.(shown.current);
  });
  useEffect(() => (isDrawn ? () => taken() : undefined), [isDrawn]);
  return { onFocus: show, onBlur: hide, onMouseEnter: show, onMouseLeave: hide };
}

const TIP_EDGE_GAP = 8;
/** How far a tooltip moves sideways to stay whole inside a window of `width`. */
export const shiftInside = (left: number, right: number, width: number) => Math.max(TIP_EDGE_GAP - left, Math.min(0, width - TIP_EDGE_GAP - right));

export const ChartTip = ({ tip }: { tip: ShownTip }) => <TipBox tip={useSyncExternalStore(tip.subscribe, tip.now, tip.now)} />;

export function TipBox({ tip }: { tip: Tip | null }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!box.current) return;
    box.current.style.marginLeft = '0px';
    const { left, right } = box.current.getBoundingClientRect();
    box.current.style.marginLeft = `${shiftInside(left, right, document.documentElement.clientWidth)}px`;
  }, [tip]);
  if (!tip) return null;
  return (
    <div
      ref={box}
      role="tooltip"
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full w-max max-w-xs break-words rounded-chip border border-(--tmb-line-strong) bg-(--tmb-popover) px-2 py-1 text-xs text-fg tabular-nums shadow-(--tmb-shadow)"
      style={{ left: tip.x, top: tip.y - TOOLTIP_OFFSET }}
    >
      {tip.colour && <ColourMark colour={tip.colour} />}
      {tip.text}
    </div>
  );
}

type Corner = 'top' | 'right' | 'left' | 'none';

export interface BarProps {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The free end that takes the chip radius. */
  corner: Corner;
  /** The axis the bar grows along. */
  grows: 'up' | 'right' | 'left';
  grow: boolean;
  order: number;
  style: CSSProperties;
  label: string;
  tip: Tip;
  onShow: (tip: Tip) => void;
  /** Given the bar's own tooltip once the bar is no longer drawn: another's stays. */
  onHide: (of?: Tip) => void;
  /** The list the bar leads to, which makes it a link. */
  link?: ChartLink;
  /** What stands in a linked bar's link beside it, such as its own label. */
  children?: ReactNode;
}

const BAR_CLASS = 'stroke-(--series) [stroke-width:var(--series-stroke)] outline-none';

/** A focusable bar with its own label, showing its tooltip on focus and hover. */
export function Bar({ x, y, width, height, corner, grows, grow, order, style, label, tip, onShow, onHide, link, children }: BarProps) {
  const isDrawn = width > 0 && height > 0;
  const events = useTipOfMark({ tip, onShow, onHide, isDrawn });
  if (!isDrawn) return null;
  const scale = grows === 'up' ? { scaleY: 0 } : { scaleX: 0 };
  const done = grows === 'up' ? { scaleY: 1 } : { scaleX: 1 };
  const origin = grows === 'up' ? { originY: 1 } : { originX: grows === 'right' ? 0 : 1 };
  const own = link
    ? { className: `${BAR_CLASS} group-focus-visible/bar:stroke-(--tmb-chart-marker) group-focus-visible/bar:[stroke-width:2]` }
    : { tabIndex: 0, 'aria-label': label, className: `cursor-default ${BAR_CLASS} focus-visible:stroke-(--tmb-chart-marker) focus-visible:[stroke-width:2]`, ...events };
  const bar = (
    <motion.g data-bar="" initial={grow ? scale : false} animate={done} transition={{ duration: BAR_GROW_MS / 1000, delay: (order * BAR_STAGGER_MS) / 1000, ease: 'easeOut' }} style={origin}>
      <BarRounded
        x={x}
        y={y}
        width={width}
        height={height}
        radius={corner === 'none' ? 0 : CHIP_RADIUS}
        top={corner === 'top'}
        right={corner === 'right'}
        left={corner === 'left'}
        {...own}
        style={style}
      />
    </motion.g>
  );
  if (!link) return bar;
  return (
    <a href={link.href} aria-label={linkWords(label, link)} className="group/bar cursor-pointer outline-none" {...events}>
      {children}
      {bar}
    </a>
  );
}

export interface MarkProps {
  /** What the mark is and holds, read as its label and shown as its tooltip. */
  words: string;
  /** The page the mark opens. */
  href?: string;
  /** The list the mark leads to, named after its words. */
  link?: ChartLink;
  /** What pressing the mark does, when it opens no page. */
  onOpen?: () => void;
  tip: Omit<Tip, 'text'>;
  /** -1 for a mark the arrow keys reach, in a chart of too many for a tab stop each. */
  tabIndex?: 0 | -1;
  /** Left out, with `onHide`, in a chart that itself finds the mark to show a tooltip for. */
  onShow?: (tip: Tip) => void;
  /** Given the mark's own tooltip once the mark is no longer drawn: another's stays. */
  onHide?: (of?: Tip) => void;
  children: ReactNode;
}

/** A focused mark is outlined on its own shapes, not on what it only decorates itself with. */
const MARK_CLASS = 'outline-none [&:focus-visible>rect]:stroke-(--tmb-chart-marker) [&:focus-visible>rect]:[stroke-width:2] [&:focus-visible>path[data-shape]]:stroke-(--tmb-chart-marker) [&:focus-visible>path[data-shape]]:[stroke-width:2]';

/** A focusable area of a chart, a link, a button or neither, showing its tooltip on focus and hover. */
export function Mark({ words, link, href = link?.href, onOpen, tip, tabIndex = 0, onShow, onHide, children }: MarkProps) {
  const events = useTipOfMark({ tip: { ...tip, text: words }, onShow, onHide });
  const shared = { 'data-mark': '', 'aria-label': link ? linkWords(words, link) : words, tabIndex, ...events };
  if (href !== undefined) {
    return (
      <a href={href} {...shared} className={`cursor-pointer ${MARK_CLASS}`}>
        {children}
      </a>
    );
  }
  if (onOpen === undefined) {
    return (
      <g role="img" {...shared} className={`cursor-default ${MARK_CLASS}`}>
        {children}
      </g>
    );
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    onOpen();
  };
  return (
    <g role="button" {...shared} onClick={onOpen} onKeyDown={onKeyDown} className={`cursor-pointer ${MARK_CLASS}`}>
      {children}
    </g>
  );
}

/** A chart sized to its container's width: `children` gets the width to lay out at. */
export function ChartFrame({ children }: { children: (width: number) => ReactNode }) {
  const { parentRef, width } = useParentSize({ debounceTime: 50, ignoreDimensions: ['height', 'top', 'left'] });
  return (
    <div ref={parentRef} className="relative w-full min-w-0">
      {children(width > 0 ? width : FALLBACK_WIDTH)}
    </div>
  );
}

/** The chart's svg, its label stating its finding, scaled to the frame's width: a group when a mark in it takes focus, so that a screen reader reaches the marks, else one image. A chart that takes its card's spare height says in `grown` how much of it `height` holds. */
export function ChartSvg({ label, width, height, grown, focusable, picture, children }: { label: string; width: number; height: number; grown?: number; focusable: boolean; picture?: Ref<SVGSVGElement>; children: ReactNode }) {
  return (
    <svg ref={picture} role={focusable ? 'group' : 'img'} aria-label={label} viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="xMinYMin meet" className="block overflow-visible tabular-nums" {...{ [GROWN]: grown }}>
      {children}
    </svg>
  );
}

const CHAR_WIDTH = 6.6;

/** A rough text width, for laying out labels without measuring them. */
export const textWidth = (text: string) => text.length * CHAR_WIDTH;

/** Text cut in the middle to fit `width`, so both its start and its end stay readable. */
export function fitText(text: string, width: number): string {
  const max = Math.floor(width / CHAR_WIDTH);
  if (text.length <= max) return text;
  if (max <= 1) return max === 1 ? '…' : '';
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`;
}
