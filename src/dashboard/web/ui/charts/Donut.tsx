// A whole as a ring of slices, the largest first from the top, with its total as text in the middle.
// Each slice has its series' pattern and its name and share beside it; one with no room for them is
// named in the legend under the ring.
import { Arc } from '@visx/shape';
import { motion } from 'motion/react';
import { useId } from 'react';
import { barStyle, ChartFrame, ChartSvg, ChartTip, LABEL_CLASS, Legend, Mark, SeriesPatterns, textWidth, useGrowOnce, useTip } from './parts.tsx';
import { BAR_GROW_MS, defaultFormat, groupValuesIntoOther, seriesLooks, type SeriesValue, sharePercent, svgId, LINE_HEIGHT, SMALL } from './series.ts';
import { useSpareHeight } from './spareHeight.ts';

/** How many slices the ring names before the rest are one "other" slice. */
export const MAX_SLICES = 5;
const RADIUS = 78;
const HOLE = 46;
const MARGIN = 38;
const HEIGHT = 2 * (RADIUS + MARGIN);
/** The ring's radius in a card with height to spare. */
const LARGEST_RADIUS = 2 * RADIUS;
const LABEL_OFFSET = 10;
const SLICE_GAP = 0.03;
/** A slice whose middle is this near the top or the bottom has its label centred there. */
const UPRIGHT = 0.25;

export type DonutSlice = SeriesValue;

export interface DonutProps {
  /** The chart's finding in words, read as its label. */
  label: string;
  /** Largest first; past the first few, the rest are drawn as one "other" slice. */
  slices: readonly DonutSlice[];
  /** What the total counts, written under it, such as "runs". */
  unit: string;
  format?: (value: number) => string;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Where a slice's two label lines stand, outside the ring at the slice's middle angle. */
function labelSpot(angle: number, width: number, centre: number, radius: number) {
  const out = radius + LABEL_OFFSET;
  const x = centre + Math.sin(angle) * out;
  const y = radius + MARGIN - Math.cos(angle) * out;
  const upright = Math.abs(Math.sin(angle)) < UPRIGHT;
  const right = Math.sin(angle) >= 0;
  const anchor: 'start' | 'middle' | 'end' = upright ? 'middle' : right ? 'start' : 'end';
  const left = anchor === 'middle' ? x - width / 2 : anchor === 'start' ? x : x - width;
  const top = y - LINE_HEIGHT * (1 + Math.cos(angle));
  return { x, anchor, box: { left, right: left + width, top, bottom: top + 2 * LINE_HEIGHT } };
}

function Plot({ label, slices: given, unit, format = defaultFormat, width }: DonutProps & { width: number }) {
  const prefix = svgId(useId());
  const grow = useGrowOnce();
  const { tip, show, hide } = useTip();
  const slices = groupValuesIntoOther(given.filter((s) => s.value > 0), MAX_SLICES);
  const looks = seriesLooks(slices.map((s) => s.series));
  const total = slices.reduce((sum, s) => sum + s.value, 0);
  const centre = width / 2;
  const spare = useSpareHeight();
  const grown = Math.max(0, Math.min(spare, 2 * (LARGEST_RADIUS - RADIUS), width - 2 * HEIGHT));
  const height = HEIGHT + grown;
  const radius = RADIUS + grown / 2;
  const placed: Box[] = [];
  let turned = 0;
  const drawn = slices.map((slice, i) => {
    const start = turned;
    turned += (2 * Math.PI * slice.value) / total;
    const name = looks[i]!.label;
    const share = `${sharePercent(slice.value, total)}%`;
    const spot = labelSpot((start + turned) / 2, Math.max(textWidth(name), textWidth(share)), centre, radius);
    const fits = spot.box.left >= 0 && spot.box.right <= width && !placed.some((box) => overlaps(box, spot.box));
    if (fits) placed.push(spot.box);
    return { ...slice, look: looks[i]!, start, end: turned, name, share, spot, fits };
  });

  return (
    <div className="space-y-2">
      <div className="relative">
        <ChartSvg label={label} width={width} height={height} grown={grown} focusable={drawn.length > 0}>
          <SeriesPatterns prefix={prefix} looks={looks} />
          <motion.g initial={grow ? { scale: SMALL } : false} animate={{ scale: 1 }} transition={{ duration: BAR_GROW_MS / 1000, ease: 'easeOut' }}>
            {drawn.map((slice, i) => (
              <g key={slice.look.key} data-slice={slice.look.key}>
                <g transform={`translate(${centre} ${height / 2})`}>
                  <Mark words={`${slice.name}: ${format(slice.value)} of ${format(total)} ${unit}, ${slice.share}`} link={slice.link} tip={{ x: centre, y: height / 2 - radius }} onShow={show} onHide={hide}>
                    <Arc
                      data-shape=""
                      startAngle={slice.start}
                      endAngle={slice.end}
                      innerRadius={(HOLE * radius) / RADIUS}
                      outerRadius={radius}
                      padAngle={drawn.length > 1 ? SLICE_GAP : 0}
                      style={barStyle(prefix, i, slice.look)}
                      className="stroke-(--series) [stroke-width:var(--series-stroke)]"
                    />
                  </Mark>
                </g>
                {slice.fits && (
                  <text x={slice.spot.x} y={slice.spot.box.top + 11} textAnchor={slice.spot.anchor} className={`${LABEL_CLASS} pointer-events-none fill-(--tmb-chart-marker)`}>
                    <tspan className="font-semibold">{slice.name}</tspan>
                    <tspan x={slice.spot.x} dy={LINE_HEIGHT}>
                      {slice.share}
                    </tspan>
                  </text>
                )}
              </g>
            ))}
          </motion.g>
          <text x={centre} y={height / 2 + 2} textAnchor="middle" className="fill-(--tmb-chart-marker) text-xl font-semibold tabular-nums" data-donut-total="">
            {format(total)}
          </text>
          <text x={centre} y={height / 2 + 2 + LINE_HEIGHT} textAnchor="middle" className={LABEL_CLASS}>
            {unit}
          </text>
        </ChartSvg>
        <ChartTip tip={tip} />
      </div>
      <Legend entries={drawn.filter((slice) => !slice.fits).map((slice) => ({ series: slice.series, value: slice.share }))} />
    </div>
  );
}

export function Donut(props: DonutProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}
