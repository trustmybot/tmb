// Two measures of many items against each other, each item a point on two log axes, linking to its
// page. A point's shape and fill say its group, keyed in words, and points with the same count on
// the x axis stand side by side while their column has room. The chart is one tab stop: the arrow
// keys move between its points.
import { scaleLog } from '@visx/scale';
import { type CSSProperties, type KeyboardEvent, useRef, useState } from 'react';
import { logTicks } from './BoxPlot.tsx';
import { ChartFrame, ChartSvg, ChartTip, LABEL_CLASS, Mark, textWidth, useTip } from './parts.tsx';
import { defaultFormat } from './series.ts';

const PLOT = 260;
const TOP = 22;
const BOTTOM = 36;
const RIGHT = 8;
const LABEL_GAP = 8;
const TICK_SPACE = 16;
const SHAPE = 5;
const HIT = 8;
/** How far apart two points of one column stand before the later one moves aside. */
const CLEARANCE = 11;
/** The most a column spreads to either side of its count. */
const SPREAD = 60;

/** The shapes a scatter plot tells groups by, each with a fill of its own; it draws no more groups than these. */
const SHAPES: ReadonlyArray<{ name: string; path: (x: number, y: number) => string; style: CSSProperties }> = [
  { name: 'circle', path: (x, y) => `M${x - SHAPE} ${y}A${SHAPE} ${SHAPE} 0 1 1 ${x + SHAPE} ${y}A${SHAPE} ${SHAPE} 0 1 1 ${x - SHAPE} ${y}Z`, style: { fill: 'var(--tmb-chart-heat-3)', stroke: 'var(--tmb-chart-series-0)' } },
  { name: 'diamond', path: (x, y) => `M${x} ${y - SHAPE - 1}L${x + SHAPE + 1} ${y}L${x} ${y + SHAPE + 1}L${x - SHAPE - 1} ${y}Z`, style: { fill: 'var(--tmb-chart-marker)', stroke: 'var(--tmb-popover)' } },
  { name: 'triangle', path: (x, y) => `M${x} ${y - SHAPE}L${x + SHAPE} ${y + SHAPE - 1}L${x - SHAPE} ${y + SHAPE - 1}Z`, style: { fill: 'var(--tmb-popover)', stroke: 'var(--tmb-chart-label)' } },
];

export interface ScatterGroup {
  key: string;
  label: string;
}

export interface ScatterPoint {
  key: string;
  label: string;
  x: number;
  y: number;
  /** The key of the point's group. */
  group: string;
  /** The page the point opens. */
  href?: string;
  /** What the point holds, for its tooltip and label, after its name. */
  words: string;
}

export interface ScatterPlotProps {
  /** The chart's finding in words, read as its label. */
  label: string;
  points: readonly ScatterPoint[];
  /** Three groups at most, each keeping its shape whichever the points hold. */
  groups: readonly [ScatterGroup, ScatterGroup?, ScatterGroup?];
  xLabel: string;
  yLabel: string;
  xFormat?: (value: number) => string;
  yFormat?: (value: number) => string;
}

/** Where each point of one column stands beside its count: the nearest place to the middle that no point near its height holds, within `spread`. */
function sideSteps(heights: readonly number[], spread: number): number[] {
  const lanes = Math.max(0, Math.floor(spread / CLEARANCE));
  const places = [0, ...Array.from({ length: lanes }, (_, i) => [(i + 1) * CLEARANCE, -(i + 1) * CLEARANCE]).flat()];
  const lastAt = new Map<number, number>();
  const steps: number[] = new Array(heights.length).fill(0);
  for (const i of heights.map((_, index) => index).sort((a, b) => heights[a]! - heights[b]!)) {
    const free = places.find((place) => !lastAt.has(place) || heights[i]! - lastAt.get(place)! >= CLEARANCE) ?? places.reduce((a, b) => (lastAt.get(b)! < lastAt.get(a)! ? b : a));
    lastAt.set(free, heights[i]!);
    steps[i] = free;
  }
  return steps;
}

/** The ticks whose places are far enough apart to read, the first and the last kept. */
function spaced(ticks: readonly number[], at: (tick: number) => number, room: (tick: number) => number): number[] {
  const kept: number[] = [];
  for (const tick of [ticks[0]!, ticks.at(-1)!, ...ticks.slice(1, -1)]) if (kept.every((other) => Math.abs(at(other) - at(tick)) >= (room(other) + room(tick)) / 2)) kept.push(tick);
  return kept;
}

const NEXT_KEYS = ['ArrowRight', 'ArrowDown'];
const PREVIOUS_KEYS = ['ArrowLeft', 'ArrowUp'];

function Plot({ label, points, groups, xLabel, yLabel, xFormat = defaultFormat, yFormat = defaultFormat, width }: ScatterPlotProps & { width: number }) {
  const { tip, show, hide } = useTip();
  const [reached, setReached] = useState(0);
  const marks = useRef<SVGGElement>(null);
  const current = Math.min(reached, points.length - 1);
  // A log axis has no zero: a value under 1 is drawn at the axis's start, its own figure in the words.
  const [xs, ys] = [points.map((p) => Math.max(p.x, 1)), points.map((p) => Math.max(p.y, 1))];
  const xTicks = logTicks(Math.min(...xs), Math.max(...xs, 2)).filter(Number.isInteger);
  const yTicks = logTicks(Math.min(...ys), Math.max(...ys));
  const left = Math.max(...yTicks.map((tick) => textWidth(yFormat(tick)))) + LABEL_GAP;
  const floor = TOP + PLOT;
  const y = scaleLog<number>({ domain: [yTicks[0]!, yTicks.at(-1)!], range: [floor - SHAPE, TOP + SHAPE] });
  const inner = width - left - RIGHT;
  const spread = Math.min(SPREAD, inner / (2 * xTicks.length));
  const x = scaleLog<number>({ domain: [xTicks[0]!, xTicks.at(-1)!], range: [left + spread + SHAPE, width - RIGHT - spread - SHAPE] });
  const places = points.map(() => ({ x: 0, y: 0 }));
  for (const count of new Set(xs)) {
    const column = xs.flatMap((held, i) => (held === count ? [i] : []));
    const steps = sideSteps(column.map((i) => y(ys[i]!)), spread);
    column.forEach((i, at) => (places[i] = { x: x(count) + steps[at]!, y: y(ys[i]!) }));
  }
  const shapeOf = (group: string) => SHAPES[Math.max(0, groups.findIndex((held) => held?.key === group))]!;

  const onKeyDown = (e: KeyboardEvent) => {
    const step = NEXT_KEYS.includes(e.key) ? 1 : PREVIOUS_KEYS.includes(e.key) ? -1 : 0;
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? points.length - 1 : current + step;
    if (to === current || to < 0 || to >= points.length) return;
    e.preventDefault();
    setReached(to);
    marks.current?.querySelectorAll<SVGElement>('[data-mark]')[to]?.focus();
  };

  return (
    <div className="space-y-2">
      <div className="relative">
        <ChartSvg label={label} width={width} height={floor + BOTTOM} focusable={points.length > 0}>
          <text x={0} y={LABEL_GAP + 3} className={LABEL_CLASS}>
            {yLabel}
          </text>
          {spaced(yTicks, y, () => TICK_SPACE).map((tick) => (
            <g key={tick} data-y-tick={tick}>
              <line x1={left} x2={width - RIGHT} y1={y(tick)} y2={y(tick)} className="stroke-(--tmb-chart-grid)" />
              <text x={left - LABEL_GAP} y={y(tick)} dy="0.32em" textAnchor="end" className={LABEL_CLASS}>
                {yFormat(tick)}
              </text>
            </g>
          ))}
          <line x1={left} x2={width - RIGHT} y1={floor} y2={floor} className="stroke-(--tmb-chart-axis)" />
          {spaced(xTicks, x, (tick) => textWidth(xFormat(tick)) + LABEL_GAP).map((tick) => (
            <g key={tick} data-x-tick={tick}>
              <line x1={x(tick)} x2={x(tick)} y1={floor} y2={floor + 4} className="stroke-(--tmb-chart-axis)" />
              <text x={x(tick)} y={floor + 16} textAnchor="middle" className={LABEL_CLASS}>
                {xFormat(tick)}
              </text>
            </g>
          ))}
          <text x={left + inner / 2} y={floor + BOTTOM - 4} textAnchor="middle" className={LABEL_CLASS}>
            {xLabel}
          </text>
          <g ref={marks} onKeyDown={onKeyDown}>
            {points.map((point, i) => {
              const place = places[i]!;
              const shape = shapeOf(point.group);
              return (
                <g key={point.key} data-scatter-point={point.key} data-shape-name={shape.name} onFocus={() => setReached(i)}>
                  <Mark words={`${point.label}: ${point.words}`} href={point.href} tabIndex={i === current ? 0 : -1} tip={{ x: Math.min(Math.max(place.x, width / 3), (2 * width) / 3), y: place.y - SHAPE }} onShow={show} onHide={hide}>
                    <rect x={place.x - HIT} y={place.y - HIT} width={2 * HIT} height={2 * HIT} style={{ fill: 'transparent' }} />
                    <path data-shape="" d={shape.path(place.x, place.y)} style={shape.style} strokeWidth={1.5} />
                  </Mark>
                </g>
              );
            })}
          </g>
        </ChartSvg>
        <ChartTip tip={tip} />
      </div>
      <ul aria-label="What each shape is" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {groups.map((group, i) => {
          const held = points.filter((point) => point.group === group?.key).length;
          return (
            group !== undefined &&
            held > 0 && (
              <li key={group.key} data-group={group.key} className="inline-flex items-center gap-1.5">
                <svg aria-hidden="true" width={16} height={14} className="shrink-0">
                  <path d={SHAPES[i]!.path(8, 7)} style={SHAPES[i]!.style} strokeWidth={1.5} />
                </svg>
                {SHAPES[i]!.name}: {group.label}, {defaultFormat(held)}
              </li>
            )
          );
        })}
      </ul>
    </div>
  );
}

export function ScatterPlot(props: ScatterPlotProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}
