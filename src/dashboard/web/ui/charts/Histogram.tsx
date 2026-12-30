// Buckets of a measure with values of note, such as its median and p90, each marked by an arrow and a text label, the
// labels set in lanes above the bars so that no two overlap.
import { scaleLinear } from '@visx/scale';
import { useId } from 'react';
import { Bar, barStyle, ChartFrame, ChartSvg, ChartTip, LABEL_CLASS, SeriesPatterns, textWidth, useGrowOnce, useTip } from './parts.tsx';
import { defaultFormat, type LoneSeries, loneLook, svgId } from './series.ts';
import { useSpareHeight } from './spareHeight.ts';

const PLOT_HEIGHT = 150;
const LANE = 16;
const ARROW_W = 7;
const ARROW_H = 5;
const LABEL_GAP = 6;
const AXIS_HEIGHT = 20;
const BAR_GAP = 2;
const MIN_TICK_SPACING = 64;
const TICK_GAP = 12;

export interface HistogramBucket {
  from: number;
  to: number;
  count: number;
  /** What else the bucket's tooltip and label say, after its count. */
  tip?: string;
}

export interface HistogramProps {
  label: string;
  buckets: readonly HistogramBucket[];
  /** The values marked on the buckets, each by its name; one past the last bucket is marked at its end. */
  markers: readonly { label: string; value: number }[];
  series?: LoneSeries;
  /** The counted thing's name for a count, such as n => n === 1 ? 'run' : 'runs'. */
  noun?: (count: number) => string;
  format?: (value: number) => string;
}

export interface MarkerLabel {
  key: string;
  x: number;
  text: string;
}

export interface PlacedMarker extends MarkerLabel {
  lane: number;
  left: number;
  right: number;
}

/** Each marker's label in the first lane where it overlaps no other, centred on its x and kept inside 0..width. */
export function placeMarkers(markers: readonly MarkerLabel[], width: number): PlacedMarker[] {
  const lanes: number[] = [];
  return [...markers]
    .sort((a, b) => a.x - b.x)
    .map((m) => {
      const w = textWidth(m.text);
      const left = Math.min(Math.max(0, m.x - w / 2), Math.max(0, width - w));
      const right = left + w;
      let lane = lanes.findIndex((end) => end + LABEL_GAP <= left);
      if (lane === -1) lane = lanes.length;
      lanes[lane] = right;
      return { ...m, lane, left, right };
    });
}

/** Where a value falls along the buckets, in bucket widths from the first bucket's start. */
export function bucketPosition(buckets: readonly HistogramBucket[], value: number): number {
  const i = buckets.findIndex((b) => value <= b.to);
  if (i === -1) return buckets.length;
  const b = buckets[i]!;
  const span = b.to - b.from;
  return i + (span > 0 ? Math.min(1, Math.max(0, (value - b.from) / span)) : 0);
}

const defaultNoun = (count: number) => (count === 1 ? 'item' : 'items');

function Plot({ label, buckets, markers: marked, series = { key: 'count', label: 'Count' }, noun = defaultNoun, format = defaultFormat, width }: HistogramProps & { width: number }) {
  const prefix = svgId(useId());
  const grow = useGrowOnce();
  const grown = useSpareHeight();
  const plotHeight = PLOT_HEIGHT + grown;
  const { tip, show, hide } = useTip();
  const look = loneLook(series);
  const n = Math.max(1, buckets.length);
  const band = width / n;
  const xAt = (position: number) => position * band;
  const markers = placeMarkers(
    marked.map((m) => ({ key: m.label, x: xAt(bucketPosition(buckets, m.value)), text: `${m.label} ${format(m.value)}` })),
    width,
  );
  const lanes = Math.max(-1, ...markers.map((m) => m.lane)) + 1;
  const plotTop = lanes * LANE + ARROW_H + 4;
  const height = plotTop + plotHeight + AXIS_HEIGHT;
  const y = scaleLinear<number>({ domain: [0, Math.max(1, ...buckets.map((b) => b.count))], range: [plotTop + plotHeight, plotTop] });
  const spacing = Math.max(MIN_TICK_SPACING, ...buckets.map((b) => textWidth(format(b.from)) + TICK_GAP));
  const step = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(width / spacing))));

  return (
    <>
      <ChartSvg label={label} width={width} height={height} grown={grown} focusable={buckets.some((b) => b.count > 0)}>
        <SeriesPatterns prefix={prefix} looks={[look]} />
        <line x1={0} x2={width} y1={y(0)} y2={y(0)} className="stroke-(--tmb-chart-axis)" />
        {buckets.map((b, i) => {
          const range = `${format(b.from)} to ${format(b.to)}`;
          const text = `${range}: ${b.count.toLocaleString('en-US')} ${noun(b.count)}${b.tip ? `, ${b.tip}` : ''}`;
          return (
            <g key={`${b.from}-${b.to}`}>
              <Bar
                x={xAt(i) + BAR_GAP / 2}
                y={y(b.count)}
                width={Math.max(1, band - BAR_GAP)}
                height={y(0) - y(b.count)}
                corner="top"
                grows="up"
                grow={grow}
                order={i}
                style={barStyle(prefix, 0, look)}
                label={text}
                tip={{ x: xAt(i + 0.5), y: y(b.count), text }}
                onShow={show}
                onHide={hide}
              />
              {i % step === 0 && (
                <text x={xAt(i)} y={height - 6} textAnchor={i === 0 ? 'start' : 'middle'} className={LABEL_CLASS}>
                  {format(b.from)}
                </text>
              )}
            </g>
          );
        })}
        {markers.map((m) => {
          const labelY = (lanes - 1 - m.lane) * LANE + 11;
          const tipY = plotTop - 2;
          return (
            <g key={m.key} data-marker={m.key} className="pointer-events-none">
              <text x={m.left} y={labelY} className={`${LABEL_CLASS} fill-(--tmb-chart-marker)`}>
                {m.text}
              </text>
              <line x1={m.x} x2={m.x} y1={labelY + 3} y2={tipY - ARROW_H} className="stroke-(--tmb-chart-marker)" />
              <path d={`M${m.x - ARROW_W / 2},${tipY - ARROW_H}H${m.x + ARROW_W / 2}L${m.x},${tipY}Z`} className="fill-(--tmb-chart-marker)" />
              <line x1={m.x} x2={m.x} y1={tipY} y2={y(0)} className="stroke-(--tmb-chart-marker) [stroke-dasharray:2_3]" />
            </g>
          );
        })}
      </ChartSvg>
      <ChartTip tip={tip} />
    </>
  );
}

export function Histogram(props: HistogramProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}
