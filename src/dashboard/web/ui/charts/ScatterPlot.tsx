// Two measures of many items against each other, each item a point on two log axes, linking to its
// page. A point's shape and fill say its group, keyed in words, and points with the same count on
// the x axis stand side by side while their column has room. The chart is one tab stop: the arrow
// keys move between its points. A point is one path; the one link of the chart lies over the point the
// mouse or the keyboard is at.
import { scaleLog } from '@visx/scale';
import { type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { logTicks } from './BoxPlot.tsx';
import { ChartFrame, ChartSvg, ChartTip, LABEL_CLASS, Mark, steppedTo, textWidth, useTip } from './parts.tsx';
import { defaultFormat, AXIS_LABEL_GAP } from './series.ts';

const PLOT = 260;
const TOP = 22;
const BOTTOM = 36;
const RIGHT = 8;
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
  /** The least value the y axis can start at, where a smaller one is drawn: 1 when left out. */
  yLeast?: number;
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

interface PlacedPoint extends ScatterPoint {
  at: { x: number; y: number };
  shape: (typeof SHAPES)[number];
}

/** Finds the point whose hit area holds a place, the later of two; null where none does. The points are kept by square of the plot, so that a move looks at the few near it. */
function pointFinder(points: readonly PlacedPoint[]): (x: number, y: number) => number | null {
  const size = 2 * HIT;
  const squares = new Map<string, number[]>();
  const squareOf = (value: number) => Math.floor(value / size);
  points.forEach(({ at }, i) => {
    for (let column = squareOf(at.x - HIT); column <= squareOf(at.x + HIT); column++) {
      for (let row = squareOf(at.y - HIT); row <= squareOf(at.y + HIT); row++) {
        const square = `${column} ${row}`;
        const held = squares.get(square);
        if (held) held.push(i);
        else squares.set(square, [i]);
      }
    }
  });
  return (x, y) => squares.get(`${squareOf(x)} ${squareOf(y)}`)?.filter((i) => Math.abs(points[i]!.at.x - x) <= HIT && Math.abs(points[i]!.at.y - y) <= HIT).at(-1) ?? null;
}

/** Where a place in the window lies in the picture `box` holds, whose place is read again only once it may have moved. */
function usePictureBox(box: { current: HTMLDivElement | null }, width: number, height: number) {
  const known = useRef<DOMRect>(null);
  useEffect(() => {
    const stopping = new AbortController();
    const forget = () => void (known.current = null);
    const heard = { passive: true, capture: true, signal: stopping.signal };
    window.addEventListener('scroll', forget, heard);
    window.addEventListener('resize', forget, heard);
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(forget);
    sizes?.observe(box.current!);
    sizes?.observe(document.body);
    return () => {
      stopping.abort();
      sizes?.disconnect();
    };
  }, [box]);
  const placeOf = (e: MouseEvent) => {
    known.current ??= box.current!.querySelector('svg')!.getBoundingClientRect();
    const { left, top } = known.current;
    const scale = Math.max(width / known.current.width, height / known.current.height);
    return { x: (e.clientX - left) * scale, y: (e.clientY - top) * scale };
  };
  return { placeOf, forget: () => void (known.current = null) };
}

interface PointedPlotProps {
  label: string;
  points: readonly PlacedPoint[];
  width: number;
  height: number;
  /** The axes and the points, which stay as they are while the link moves over them. */
  children: ReactNode;
}

/** The plot with its one link and tooltip. The link is at the point under the mouse, else at the one the keyboard reached. */
function PointedPlot({ label, points, width, height, children }: PointedPlotProps) {
  const { tip, show, hide } = useTip();
  const box = useRef<HTMLDivElement>(null);
  const { placeOf, forget } = usePictureBox(box, width, height);
  const find = useMemo(() => pointFinder(points), [points]);
  const [reached, reach] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null);
  /** Counts the moves by key: each draws a new link to take the focus, so that a screen reader reads the point it came to. */
  const [steps, setSteps] = useState(0);
  const current = Math.min(reached, points.length - 1);
  const linked = hovered !== null && hovered < points.length ? hovered : current;
  const point = points[linked];
  const tipAt = (i: number) => {
    const { at, label: name, words } = points[i]!;
    return { x: Math.min(Math.max(at.x, width / 3), (2 * width) / 3), y: at.y - SHAPE, text: `${name}: ${words}` };
  };

  const hover = (found: number | null) => {
    // At once, so that a press or a tap that follows the move already meets the point's own link.
    if (found !== hovered) flushSync(() => setHovered(found));
  };
  const findAt = (e: MouseEvent) => {
    const { x, y } = placeOf(e);
    return find(x, y);
  };
  const onMouseMove = (e: MouseEvent) => {
    const found = findAt(e);
    hover(found);
    if (found === null) hide();
    else show(tipAt(found));
  };
  const onMouseLeave = () => {
    forget();
    hover(null);
    hide();
  };
  const onFocus = () => {
    setHovered(null);
    show(tipAt(current));
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const to = steppedTo(e.key, current, points.length);
    if (to === null) return;
    e.preventDefault();
    flushSync(() => {
      reach(to);
      setHovered(null);
      setSteps(steps + 1);
    });
    box.current!.querySelector<SVGElement>('[data-mark]')!.focus();
  };

  return (
    <div ref={box} className="relative" onPointerDown={(e) => hover(findAt(e))} onMouseMove={onMouseMove} onMouseLeave={onMouseLeave}>
      <ChartSvg label={label} width={width} height={height} focusable={points.length > 0}>
        {children}
        {point && (
          <g onMouseDown={() => reach(linked)} onFocus={onFocus} onBlur={hide} onKeyDown={onKeyDown}>
            <Mark key={steps} words={`${point.label}: ${point.words}`} href={point.href} tip={point.at}>
              <rect x={point.at.x - HIT} y={point.at.y - HIT} width={2 * HIT} height={2 * HIT} style={{ fill: 'transparent' }} />
              <path data-shape="" d={point.shape.path(point.at.x, point.at.y)} style={point.shape.style} strokeWidth={1.5} className="[:not(:focus-visible)>&]:opacity-0" />
            </Mark>
          </g>
        )}
      </ChartSvg>
      <ChartTip tip={tip} />
    </div>
  );
}

function Plot({ label, points, groups, xLabel, yLabel, xFormat = defaultFormat, yFormat = defaultFormat, yLeast = 1, width }: ScatterPlotProps & { width: number }) {
  // A log axis has no zero: a value under its axis's least is drawn at the axis's start, its own figure in the words.
  const [xs, ys] = [points.map((p) => Math.max(p.x, 1)), points.map((p) => Math.max(p.y, yLeast))];
  const xTicks = logTicks(Math.min(...xs), Math.max(...xs, 2)).filter(Number.isInteger);
  const yTicks = logTicks(Math.min(...ys), Math.max(...ys));
  const left = Math.max(...yTicks.map((tick) => textWidth(yFormat(tick)))) + AXIS_LABEL_GAP;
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
  const placed = points.map((point, i): PlacedPoint => ({ ...point, at: places[i]!, shape: shapeOf(point.group) }));

  return (
    <div className="space-y-2">
      <PointedPlot label={label} points={placed} width={width} height={floor + BOTTOM}>
        <text x={0} y={AXIS_LABEL_GAP + 3} className={LABEL_CLASS}>
          {yLabel}
        </text>
        {spaced(yTicks, y, () => TICK_SPACE).map((tick) => (
          <g key={tick} data-y-tick={tick}>
            <line x1={left} x2={width - RIGHT} y1={y(tick)} y2={y(tick)} className="stroke-(--tmb-chart-grid)" />
            <text x={left - AXIS_LABEL_GAP} y={y(tick)} dy="0.32em" textAnchor="end" className={LABEL_CLASS}>
              {yFormat(tick)}
            </text>
          </g>
        ))}
        <line x1={left} x2={width - RIGHT} y1={floor} y2={floor} className="stroke-(--tmb-chart-axis)" />
        {spaced(xTicks, x, (tick) => textWidth(xFormat(tick)) + AXIS_LABEL_GAP).map((tick) => (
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
        {placed.map(({ key, at, shape }) => (
          <path key={key} data-scatter-point={key} data-shape-name={shape.name} d={shape.path(at.x, at.y)} style={shape.style} strokeWidth={1.5} />
        ))}
      </PointedPlot>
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
