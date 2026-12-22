// The pieces every chart shares: the series' fill patterns, the legend swatch, a focusable bar that
// grows once on first show, the tooltip and the frame that sizes a chart to its container.
import { useParentSize } from '@visx/responsive';
import { BarRounded } from '@visx/shape';
import { motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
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

/** The tile each pattern repeats: its size, its turn, and the marks drawn on the wash. */
function patternTile(pattern: SeriesPattern, colour: string): { size: number; turn?: string; marks: ReactNode } {
  const stroke = { stroke: colour, strokeWidth: LINE_WIDTH };
  switch (pattern) {
    case 'solid':
      return { size: PATTERN_SIZE, marks: <rect width={PATTERN_SIZE} height={PATTERN_SIZE} style={{ fill: colour }} /> };
    case 'hatch':
      return { size: PATTERN_SIZE, turn: 'rotate(45)', marks: <line x1={1} x2={1} y1={0} y2={PATTERN_SIZE} style={{ stroke: colour, strokeWidth: 2 }} /> };
    case 'dots':
      return { size: PATTERN_SIZE, marks: <circle cx={PATTERN_SIZE / 2} cy={PATTERN_SIZE / 2} r={1.4} style={{ fill: colour }} /> };
    case 'outline':
      return { size: PATTERN_SIZE, marks: null };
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
  }
}

/** One <pattern> per series look, under ids made from `prefix`. */
export function SeriesPatterns({ prefix, looks }: { prefix: string; looks: readonly SeriesLook[] }) {
  return (
    <defs>
      {looks.map((look, i) => {
        const { size, turn, marks } = patternTile(look.pattern, look.colour);
        const transform = [turn, look.scale > 1 && `scale(${look.scale})`].filter(Boolean).join(' ') || undefined;
        return (
          <pattern key={look.key} id={patternId(prefix, i)} data-pattern={look.pattern} data-pattern-scale={look.scale > 1 ? look.scale : undefined} width={size} height={size} patternUnits="userSpaceOnUse" patternTransform={transform}>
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
    <svg width={16} height={10} aria-hidden="true" data-swatch={look.pattern} className="shrink-0">
      <SeriesPatterns prefix={prefix} looks={[look]} />
      <BarRounded x={0.75} y={0.75} width={14.5} height={8.5} radius={CHIP_RADIUS} all style={barStyle(prefix, 0, look)} className="stroke-(--series) [stroke-width:var(--series-stroke)]" />
    </svg>
  );
}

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

/** Each series' pattern beside its word and value, in the chart's series order; past the limit, a count of the rest, unless `everySeries` names them all. */
export function Legend({ entries, everySeries = false }: { entries: readonly LegendEntry[]; everySeries?: boolean }) {
  if (entries.length === 0) return null;
  const shown = everySeries ? entries : entries.slice(0, MAX_LEGEND_ENTRIES);
  const rest = entries.length - shown.length;
  return (
    <ul aria-label="Legend" className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {shown.map((entry, i) => {
        const look = seriesLook(entry.series, i);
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

export interface Tip {
  x: number;
  y: number;
  text: string;
}

export function useTip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const hide = useCallback(() => setTip(null), []);
  return { tip, show: setTip, hide };
}

export function ChartTip({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full w-max max-w-xs break-words rounded-chip border border-(--tmb-line-strong) bg-(--tmb-popover) px-2 py-1 text-xs text-fg tabular-nums shadow-(--tmb-shadow)"
      style={{ left: tip.x, top: tip.y - TOOLTIP_OFFSET }}
    >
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
  grows: 'up' | 'right';
  grow: boolean;
  order: number;
  style: CSSProperties;
  label: string;
  tip: Tip;
  onShow: (tip: Tip) => void;
  onHide: () => void;
}

/** A focusable bar with its own label, showing its tooltip on focus and hover. */
export function Bar({ x, y, width, height, corner, grows, grow, order, style, label, tip, onShow, onHide }: BarProps) {
  if (width <= 0 || height <= 0) return null;
  const scale = grows === 'up' ? { scaleY: 0 } : { scaleX: 0 };
  const done = grows === 'up' ? { scaleY: 1 } : { scaleX: 1 };
  const origin = grows === 'up' ? { originY: 1 } : { originX: 0 };
  return (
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
        tabIndex={0}
        aria-label={label}
        style={style}
        className="cursor-default stroke-(--series) [stroke-width:var(--series-stroke)] outline-none focus-visible:stroke-(--tmb-chart-marker) focus-visible:[stroke-width:2]"
        onFocus={() => onShow(tip)}
        onBlur={onHide}
        onMouseEnter={() => onShow(tip)}
        onMouseLeave={onHide}
      />
    </motion.g>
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

/** The chart's svg: an image whose label states its finding, or a group when it holds links, scaled to the frame's width. */
export function ChartSvg({ label, width, height, role = 'img', children }: { label: string; width: number; height: number; role?: 'img' | 'group'; children: ReactNode }) {
  return (
    <svg role={role} aria-label={label} viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="xMinYMin meet" className="block overflow-visible tabular-nums">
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
