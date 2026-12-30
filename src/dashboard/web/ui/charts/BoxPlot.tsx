// How a measure spreads, one row per item on one shared log axis: a box over the middle half, a line at
// the median, a diamond at the average and whiskers from the 10th to the 90th percentile where there
// are enough values for them, and every value as a point where there are too few for a box.
import { scaleLog } from '@visx/scale';
import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { ChartFrame, ChartSvg, ChartTip, fitText, LABEL_CLASS, Mark, textWidth, useGrowOnce, useTip } from './parts.tsx';
import { BAR_GROW_MS, BAR_STAGGER_MS, CHIP_RADIUS, defaultFormat, AXIS_HEIGHT, CAP, SMALL } from './series.ts';
import { useSpareHeight } from './spareHeight.ts';

const ROW = 62;
const NAME_LINE = 11;
const BAND_TOP = 17;
const BAND = 20;
/** The band's height in a card with height to spare. */
const LARGEST_BAND = 44;
const TEXT_GAP = 13;
const EDGE = 7;
const DIAMOND = 5;
const POINT = 3.5;
/** Points take turns at these heights, so that equal values stay apart. */
const POINT_LANES = [0, -5, 5];
const LABEL_GAP = 10;

const BOX = { fill: 'var(--tmb-chart-heat-2)', stroke: 'var(--tmb-chart-series-0)' };
const POINT_LOOK = { fill: 'var(--tmb-chart-heat-3)', stroke: 'var(--tmb-chart-series-0)' };
const LINE_LOOK = { stroke: 'var(--tmb-chart-marker)' };
const MEAN_LOOK = { fill: 'var(--tmb-popover)', stroke: 'var(--tmb-chart-marker)' };

export interface BoxPlotRow {
  key: string;
  label: string;
  median: number | null;
  mean: number | null;
  /** The quartiles, null for a row drawn as points. */
  q1: number | null;
  q3: number | null;
  /** The whiskers' ends, null where too few values give one. */
  p10: number | null;
  p90: number | null;
  /** Every value, for a row on too few for a box. */
  values: readonly number[] | null;
  /** What the row rests on, such as "40 runs". */
  basis: string;
  /** What else the row's tooltip and label say, after `basis`. */
  tip?: string;
}

export interface BoxPlotProps {
  /** The chart's finding in words, read as its label. */
  label: string;
  rows: readonly BoxPlotRow[];
  /** What a row of points is called, such as "few runs". */
  fewLabel: string;
  format?: (value: number) => string;
  /** The values in the tooltip and a row's label; `format` when left out. */
  tipFormat?: (value: number) => string;
  /** The values the axis may mark, smallest first; 1, 2 and 5 of each power of ten when left out. */
  ticks?: readonly number[];
  /** The least value the axis can start at, where a smaller one is drawn: 1 when left out. */
  least?: number;
}

/** 1, 2 and 5 of each power of ten, from the one at or below `low` to the one at or above `high`. */
export function logTicks(low: number, high: number): number[] {
  const ticks: number[] = [];
  for (let power = Math.floor(Math.log10(low)); power <= Math.ceil(Math.log10(high)); power++) for (const step of [1, 2, 5]) ticks.push(step * 10 ** power);
  return within(ticks, low, high);
}

/** The ticks the axis runs over: from the last at or below `low` to the first at or above `high`, two at least. */
function within(ticks: readonly number[], low: number, high: number): number[] {
  const first = Math.max(0, ticks.filter((tick) => tick <= low).length - 1);
  const reached = ticks.findIndex((tick) => tick >= high);
  const last = Math.max(reached === -1 ? ticks.length - 1 : reached, first + 1);
  return ticks.slice(first === ticks.length - 1 ? first - 1 : first, last + 1);
}

const drawnValues = (row: BoxPlotRow) => row.values ?? [row.p10, row.q1, row.median, row.mean, row.q3, row.p90].filter((value) => value !== null);

const diamond = (x: number, y: number) => `M${x} ${y - DIAMOND}L${x + DIAMOND} ${y}L${x} ${y + DIAMOND}L${x - DIAMOND} ${y}Z`;

function rowWords(row: BoxPlotRow, format: (value: number) => string, fewLabel: string): string {
  if (row.values !== null) return `${fewLabel}, each a point: ${row.values.map(format).join(', ')}`;
  const parts = [`median ${format(row.median!)}`, `average ${format(row.mean!)}`, `middle half ${format(row.q1!)} to ${format(row.q3!)}`];
  if (row.p10 !== null && row.p90 !== null) parts.push(`10th to 90th percentile ${format(row.p10)} to ${format(row.p90)}`);
  return parts.join(', ');
}

/** The ticks whose labels have room, the ends of the axis first. */
function labelledTicks(ticks: readonly number[], x: (value: number) => number, format: (value: number) => string, width: number) {
  const placed: { tick: number; text: string; left: number; right: number; anchor: 'start' | 'middle' | 'end' }[] = [];
  for (const tick of [ticks[0]!, ticks.at(-1)!, ...ticks.slice(1, -1)]) {
    const text = format(tick);
    const size = textWidth(text);
    const anchor = tick === ticks[0] ? 'start' : tick === ticks.at(-1) ? 'end' : 'middle';
    const left = anchor === 'start' ? 0 : anchor === 'end' ? width - size : x(tick) - size / 2;
    if (placed.every((other) => left > other.right + LABEL_GAP || left + size + LABEL_GAP < other.left)) placed.push({ tick, text, left, right: left + size, anchor });
  }
  return placed;
}

const Sample = ({ name, children, words }: { name: string; children: ReactNode; words: string }) => (
  <li data-key={name} className="inline-flex items-center gap-1.5">
    <svg aria-hidden="true" width={26} height={14} className="shrink-0">
      {children}
    </svg>
    {words}
  </li>
);

function Key({ rows, fewLabel }: { rows: readonly BoxPlotRow[]; fewLabel: string }) {
  const boxed = rows.some((row) => row.values === null);
  return (
    <ul aria-label="How to read a row" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
      {boxed && (
        <>
          <Sample name="box" words="box: middle half">
            <rect x={0.75} y={0.75} width={24.5} height={12.5} rx={CHIP_RADIUS} style={BOX} />
          </Sample>
          <Sample name="median" words="line: median">
            <line x1={13} x2={13} y1={0} y2={14} style={LINE_LOOK} strokeWidth={2.5} />
          </Sample>
          <Sample name="mean" words="diamond: average">
            <path d={diamond(13, 7)} style={MEAN_LOOK} strokeWidth={1.5} />
          </Sample>
        </>
      )}
      {rows.some((row) => row.p90 !== null) && (
        <Sample name="whiskers" words="whiskers: 10th to 90th percentile">
          <path d="M1 2V12M1 7H25M25 2V12" fill="none" style={LINE_LOOK} />
        </Sample>
      )}
      {rows.some((row) => row.values !== null) && (
        <Sample name="points" words={`points: ${fewLabel}, each on its own`}>
          <circle cx={7} cy={7} r={POINT} style={POINT_LOOK} />
          <circle cx={19} cy={7} r={POINT} style={POINT_LOOK} />
        </Sample>
      )}
    </ul>
  );
}

function Plot({ label, rows, fewLabel, format = defaultFormat, tipFormat = format, ticks: marks, least = 1, width }: BoxPlotProps & { width: number }) {
  const grow = useGrowOnce();
  const { tip, show, hide } = useTip();
  // A log axis has no zero: a value under `least` is drawn at the axis's start, its own figure in the words.
  const values = rows.flatMap(drawnValues).map((value) => Math.max(value, least));
  const [low, high] = values.length === 0 ? [least, 10 * least] : [Math.min(...values), Math.max(...values)];
  const ticks = marks === undefined ? logTicks(low, high) : within(marks, low, high);
  const x = scaleLog<number>({ domain: [ticks[0]!, ticks.at(-1)!], range: [EDGE, width - EDGE], clamp: true });
  const at = (value: number) => x(Math.max(value, least));
  const labelled = labelledTicks(ticks, at, format, width);
  const spare = useSpareHeight();
  const taller = Math.min(LARGEST_BAND - BAND, Math.floor(spare / Math.max(1, rows.length)));
  const [rowHeight, bandHeight] = [ROW + taller, BAND + taller];
  const height = rows.length * rowHeight + AXIS_HEIGHT;

  return (
    <div className="space-y-2">
      <div className="relative">
        <ChartSvg label={label} width={width} height={height} grown={rows.length * taller} focusable={rows.length > 0}>
          {rows.map((row, i) => {
            const top = i * rowHeight;
            const band = top + BAND_TOP;
            const middle = band + bandHeight / 2;
            const few = row.values !== null;
            const text = few ? fewLabel : `median ${format(row.median!)} · average ${format(row.mean!)}`;
            return (
              <g key={row.key} data-row={row.key}>
                <text x={0} y={top + NAME_LINE} className={`${LABEL_CLASS} fill-(--tmb-chart-marker)`}>
                  {fitText(row.label, width - textWidth(row.basis) - LABEL_GAP)}
                </text>
                <text x={width} y={top + NAME_LINE} textAnchor="end" className={LABEL_CLASS}>
                  {row.basis}
                </text>
                {labelled.map(({ tick }) => (
                  <line key={tick} x1={at(tick)} x2={at(tick)} y1={band} y2={band + bandHeight} className="stroke-(--tmb-chart-grid)" />
                ))}
                <Mark words={`${row.label}: ${rowWords(row, tipFormat, fewLabel)}, on ${row.basis}${row.tip ? `, ${row.tip}` : ''}`} tip={{ x: Math.min(Math.max(at(row.median ?? least), width / 3), (2 * width) / 3), y: band }} onShow={show} onHide={hide}>
                  <rect x={1} y={band - 2} width={Math.max(width - 2, 0)} height={bandHeight + 4} rx={CHIP_RADIUS} style={{ fill: 'transparent' }} />
                  <motion.g className="pointer-events-none" initial={grow ? { scale: SMALL } : false} animate={{ scale: 1 }} transition={{ duration: BAR_GROW_MS / 1000, delay: (i * BAR_STAGGER_MS) / 1000, ease: 'easeOut' }}>
                    {few ? (
                      row.values!.map((value, j) => <circle key={j} data-point="" cx={at(value)} cy={middle + POINT_LANES[j % POINT_LANES.length]!} r={POINT} style={POINT_LOOK} />)
                    ) : (
                      <>
                        {row.p10 !== null && row.p90 !== null && (
                          <path
                            data-whiskers=""
                            fill="none"
                            style={LINE_LOOK}
                            d={`M${at(row.p10)} ${middle - CAP}V${middle + CAP}M${at(row.p10)} ${middle}H${at(row.q1!)}M${at(row.q3!)} ${middle}H${at(row.p90)}M${at(row.p90)} ${middle - CAP}V${middle + CAP}`}
                          />
                        )}
                        <rect data-box="" x={at(row.q1!)} y={band + 1} width={Math.max(at(row.q3!) - at(row.q1!), 1)} height={bandHeight - 2} rx={CHIP_RADIUS} style={BOX} />
                        <line data-median="" x1={at(row.median!)} x2={at(row.median!)} y1={band - 1} y2={band + bandHeight + 1} style={LINE_LOOK} strokeWidth={2.5} />
                        <path data-mean="" d={diamond(at(row.mean!), middle)} style={MEAN_LOOK} strokeWidth={1.5} />
                      </>
                    )}
                  </motion.g>
                </Mark>
                <text x={0} y={band + bandHeight + TEXT_GAP} className={LABEL_CLASS}>
                  {fitText(text, width)}
                </text>
              </g>
            );
          })}
          {labelled.map(({ tick, text, anchor }) => (
            <text key={tick} x={anchor === 'start' ? 0 : anchor === 'end' ? width : at(tick)} y={height - 5} textAnchor={anchor} data-tick={tick} className={LABEL_CLASS}>
              {text}
            </text>
          ))}
        </ChartSvg>
        <ChartTip tip={tip} />
      </div>
      <Key rows={rows} fewLabel={fewLabel} />
    </div>
  );
}

export function BoxPlot(props: BoxPlotProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}
