// Values in order along one axis, each a point with its interval as a whisker and what it rests on
// printed under it. The points are joined only where the axis is time: a line between two versions
// would draw values that no version had. A point on too few rows is hollow and says so.
import { scaleLinear } from '@visx/scale';
import { motion } from 'motion/react';
import { labelStep } from './ColumnChart.tsx';
import { ChartFrame, ChartSvg, ChartTip, fitText, LABEL_CLASS, Mark, textWidth, useGrowOnce, useTip } from './parts.tsx';
import { BAR_GROW_MS, BAR_STAGGER_MS, defaultFormat, AXIS_LABEL_GAP, CAP, LINE_HEIGHT, SMALL, Y_TICKS } from './series.ts';
import { useSpareHeight } from './spareHeight.ts';

const PLOT = 130;
const TOP = 10;
const AXIS_GAP = 14;
const RIGHT = 6;
const POINT = 5;
const FEW_SHORT = 'few';

const SOLID = { fill: 'var(--tmb-chart-series-0)', stroke: 'var(--tmb-chart-series-0)' };
const HOLLOW = { fill: 'var(--tmb-popover)', stroke: 'var(--tmb-chart-series-0)' };
const WHISKER = { stroke: 'var(--tmb-chart-marker)' };
const JOIN = { stroke: 'var(--tmb-chart-series-0)' };
const AGAINST = { stroke: 'var(--tmb-chart-label)' };
const AGAINST_POINT = { fill: 'var(--tmb-popover)', stroke: 'var(--tmb-chart-label)' };
const SQUARE = 7;
const DASH = '5 3';

export interface LinePoint {
  key: string;
  label: string;
  /** The label where the whole one has no room. */
  short?: string;
  /** Null draws no point. */
  value: number | null;
  /** The interval the whisker spans; null draws none. */
  interval: { low: number; high: number } | null;
  /** What the point rests on, one count per name of `counts`. */
  counts: readonly number[];
  /** On too few rows: drawn hollow. */
  few: boolean;
  /** The point in words, for its tooltip and label. */
  words: string;
}

export interface LineChartProps {
  /** The chart's finding in words, read as its label. */
  label: string;
  points: readonly LinePoint[];
  /** The names of the counts printed under each point, such as "runs". */
  counts: readonly string[];
  /** What a hollow point is, such as "few runs". */
  fewLabel: string;
  format?: (value: number) => string;
  /** The value the axis ends on, such as 1 for a rate; the largest value or whisker when left out. */
  max?: number;
  /** The steps the axis may count in, smallest first, such as round times; round numbers when left out. */
  steps?: readonly number[];
  /** Whether the x axis is time, whose points a line then joins. */
  overTime?: boolean;
  /** What the points are, once a second line stands beside them. */
  name?: string;
  /** A second line on the same axis, such as the total the points climb to: its value at each point, dashed and with square points. Each point's words say both. */
  against?: { name: string; values: readonly (number | null)[] };
}

const partsOf = (name: string) => name.split(/(?<=[.-])/);

/** Each name without the start all of them share, cut after the first part that tells them all apart. */
export function shortNames(names: readonly string[]): string[] {
  const parts = names.map(partsOf);
  const longest = Math.max(0, ...parts.map((held) => held.length));
  let shared = 0;
  while (names.length > 1 && parts.every((held) => shared < held.length - 1 && held[shared] === parts[0]![shared])) shared += 1;
  for (let end = shared + 1; end <= longest; end++) {
    const cut = parts.map((held) => held.slice(shared, end).join('').replace(/[.-]$/, ''));
    if (new Set(cut).size === new Set(names).size) return cut;
  }
  return [...names];
}

function axisTicks(top: number, steps: readonly number[] | undefined): number[] {
  const step = steps?.find((s) => top / s <= Y_TICKS);
  if (step === undefined) return scaleLinear<number>({ domain: [0, top], nice: Y_TICKS }).ticks(Y_TICKS);
  return Array.from({ length: Math.ceil(top / step) + 1 }, (_, i) => i * step);
}

const Key = ({ points, fewLabel, overTime, name: valueName = 'the value', against }: Pick<LineChartProps, 'points' | 'fewLabel' | 'overTime' | 'name' | 'against'>) => {
  const samples = [
    { name: 'point', words: `filled point${overTime ? ', joined over time' : ''}: ${valueName}`, look: SOLID, shown: points.some((p) => p.value !== null && !p.few) },
    { name: 'few', words: `hollow point: ${fewLabel}`, look: HOLLOW, shown: points.some((p) => p.value !== null && p.few) },
  ];
  return (
    <ul aria-label="How to read a point" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
      {samples
        .filter((sample) => sample.shown)
        .map(({ name, words, look }) => (
          <li key={name} data-key={name} className="inline-flex items-center gap-1.5">
            <svg aria-hidden="true" width={14} height={14} className="shrink-0">
              <circle cx={7} cy={7} r={POINT} style={look} strokeWidth={2} />
            </svg>
            {words}
          </li>
        ))}
      {against && (
        <li data-key="against" className="inline-flex items-center gap-1.5">
          <svg aria-hidden="true" width={26} height={14} className="shrink-0">
            <path d="M0 7H26" style={AGAINST} strokeWidth={2} strokeDasharray={DASH} />
            <rect x={13 - SQUARE / 2} y={7 - SQUARE / 2} width={SQUARE} height={SQUARE} style={AGAINST_POINT} strokeWidth={2} />
          </svg>
          square on a dashed line: {against.name}
        </li>
      )}
      {points.some((p) => p.interval) && (
        <li data-key="whisker" className="inline-flex items-center gap-1.5">
          <svg aria-hidden="true" width={14} height={14} className="shrink-0">
            <path d="M2 1H12M7 1V13M2 13H12" fill="none" style={WHISKER} strokeWidth={1.5} />
          </svg>
          whisker: 95% interval
        </li>
      )}
    </ul>
  );
};

function Plot({ label, points, counts, fewLabel, format = defaultFormat, max, steps, overTime = false, name, against, width }: LineChartProps & { width: number }) {
  const grow = useGrowOnce();
  const grown = useSpareHeight();
  const plotHeight = PLOT + grown;
  const { tip, show, hide } = useTip();
  const drawn = points.filter((p) => p.value !== null);
  const highest = max ?? Math.max(...drawn.map((p) => Math.max(p.value!, p.interval?.high ?? 0)), ...(against?.values ?? []).map((value) => value ?? 0), 0);
  const ticks = axisTicks(highest > 0 ? highest : 1, steps);
  const floor = TOP + plotHeight;
  const y = scaleLinear<number>({ domain: [0, ticks.at(-1)!], range: [floor, TOP] });
  const left = Math.max(...[...ticks.map(format), ...counts].map(textWidth)) + AXIS_LABEL_GAP;
  const slot = (width - left - RIGHT) / Math.max(1, points.length);
  const x = (i: number) => left + slot * (i + 0.5);
  const fitIn = (room: number) => (words: string) => textWidth(words) + AXIS_LABEL_GAP <= room;
  const isFew = (p: LinePoint) => p.few && p.value !== null;
  const long = points.every((p) => fitIn(slot)(p.label));
  const shorts = points.map((p) => p.short ?? p.label);
  const under = [...points.flatMap((p) => p.counts.map(defaultFormat)), ...(points.some(isFew) ? [FEW_SHORT] : [])];
  const step = (long || shorts.every(fitIn(slot))) && under.every(fitIn(slot)) ? 1 : labelStep(points.length, width - left - RIGHT);
  const fits = fitIn(slot * step);
  // The point in the middle of each whole step carries its texts, so that none reaches over the chart's edge.
  const isLabelled = (i: number) => i % step === Math.floor((step - 1) / 2) && i + Math.floor(step / 2) < points.length;
  const labelled = points.filter((_, i) => isLabelled(i));
  const rows = counts.map((name, at) => ({ name, at })).filter(({ at }) => labelled.every((p) => fits(defaultFormat(p.counts[at]!))));
  const few = labelled.some(isFew);
  const fewWords = fits(fewLabel) ? fewLabel : FEW_SHORT;
  const height = floor + AXIS_GAP + LINE_HEIGHT * (rows.length + (few ? 1 : 0)) + LINE_HEIGHT / 2;
  const joined = drawn.map((p) => `${x(points.indexOf(p))} ${y(p.value!)}`);
  const secondLine = (against?.values ?? []).flatMap((value, i) => (value === null ? [] : [{ x: x(i), y: y(value) }]));

  return (
    <div className="space-y-2">
      <div className="relative">
        <ChartSvg label={label} width={width} height={height} grown={grown} focusable={drawn.length > 0}>
          {ticks.map((tick) => (
            <g key={tick} data-tick={tick}>
              <line x1={left} x2={width - RIGHT} y1={y(tick)} y2={y(tick)} className={tick === 0 ? 'stroke-(--tmb-chart-axis)' : 'stroke-(--tmb-chart-grid)'} />
              <text x={left - AXIS_LABEL_GAP} y={y(tick)} dy="0.32em" textAnchor="end" className={LABEL_CLASS}>
                {format(tick)}
              </text>
            </g>
          ))}
          {rows.map(({ name }, row) => (
            <text key={name} x={left - AXIS_LABEL_GAP} y={floor + AXIS_GAP + LINE_HEIGHT * (row + 1)} textAnchor="end" className={LABEL_CLASS}>
              {name}
            </text>
          ))}
          {secondLine.length > 1 && <path data-against="" d={`M${secondLine.map((p) => `${p.x} ${p.y}`).join('L')}`} fill="none" style={AGAINST} strokeWidth={2} strokeDasharray={DASH} />}
          {secondLine.map((p) => (
            <rect key={p.x} data-against-point="" x={p.x - SQUARE / 2} y={p.y - SQUARE / 2} width={SQUARE} height={SQUARE} style={AGAINST_POINT} strokeWidth={2} />
          ))}
          {overTime && joined.length > 1 && <path data-join="" d={`M${joined.join('L')}`} fill="none" style={JOIN} strokeWidth={2} />}
          {points.map((point, i) => (
            <g key={point.key} data-line-point={point.key} data-few={point.few ? '' : undefined}>
              {isLabelled(i) && (
                <text data-point-label="" x={x(i)} y={floor + AXIS_GAP} textAnchor="middle" className={`${LABEL_CLASS} fill-(--tmb-chart-marker)`}>
                  {long ? point.label : fitText(shorts[i]!, slot * step - AXIS_LABEL_GAP)}
                </text>
              )}
              {isLabelled(i) && rows.map(({ name, at }, row) => (
                <text key={name} data-count={name} x={x(i)} y={floor + AXIS_GAP + LINE_HEIGHT * (row + 1)} textAnchor="middle" className={LABEL_CLASS}>
                  {defaultFormat(point.counts[at]!)}
                </text>
              ))}
              {isLabelled(i) && isFew(point) && (
                <text data-few-words="" x={x(i)} y={floor + AXIS_GAP + LINE_HEIGHT * (rows.length + 1)} textAnchor="middle" className={LABEL_CLASS}>
                  {fewWords}
                </text>
              )}
              {point.value !== null && (
                <Mark words={point.words} tip={{ x: Math.min(Math.max(x(i), width / 3), (2 * width) / 3), y: y(point.interval?.high ?? point.value) }} onShow={show} onHide={hide}>
                  <rect x={x(i) - Math.min(slot, 40) / 2} y={TOP - 6} width={Math.min(slot, 40)} height={plotHeight + 6} style={{ fill: 'transparent' }} />
                  <motion.g className="pointer-events-none" initial={grow ? { scale: SMALL } : false} animate={{ scale: 1 }} transition={{ duration: BAR_GROW_MS / 1000, delay: (i * BAR_STAGGER_MS) / 1000, ease: 'easeOut' }}>
                    {point.interval && (
                      <path
                        data-whisker=""
                        fill="none"
                        style={WHISKER}
                        strokeWidth={1.5}
                        d={`M${x(i) - CAP} ${y(point.interval.low)}H${x(i) + CAP}M${x(i)} ${y(point.interval.low)}V${y(point.interval.high)}M${x(i) - CAP} ${y(point.interval.high)}H${x(i) + CAP}`}
                      />
                    )}
                    <circle data-point={point.few ? 'hollow' : 'filled'} cx={x(i)} cy={y(point.value)} r={POINT} style={point.few ? HOLLOW : SOLID} strokeWidth={2} />
                  </motion.g>
                </Mark>
              )}
            </g>
          ))}
        </ChartSvg>
        <ChartTip tip={tip} />
      </div>
      <Key points={points} fewLabel={fewLabel} overTime={overTime} name={name} against={against} />
    </div>
  );
}

export function LineChart(props: LineChartProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}
