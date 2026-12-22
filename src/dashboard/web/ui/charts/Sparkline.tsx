// A measure over time beside its figure: one small line with no axis, broken where nothing was
// measured. Its scale starts at 0, its newest point is marked, and each point says its own words on
// hover or focus.
import { scaleLinear } from '@visx/scale';
import { ChartFrame, ChartSvg, ChartTip, Mark, useArrowKeys, useTip } from './parts.tsx';

const HEIGHT = 40;
const POINT = 3;
const EDGE = 5;
const LINE = { stroke: 'var(--tmb-chart-series-0)' };
const NEWEST = { fill: 'var(--tmb-chart-series-0)' };

export interface SparkPoint {
  key: string;
  /** Null where nothing was there to measure. */
  value: number | null;
  /** The point in words, for its tooltip and label. */
  words: string;
}

export interface SparklineProps {
  /** The line's finding in words, read as its label. */
  label: string;
  points: readonly SparkPoint[];
}

type Placed = { key: string; x: number; y: number; words: string };

function Plot({ label, points, width }: SparklineProps & { width: number }) {
  const { tip, show, hide } = useTip();
  const slot = (width - 2 * EDGE) / Math.max(1, points.length);
  const y = scaleLinear<number>({ domain: [0, Math.max(...points.map((p) => p.value ?? 0)) || 1], range: [HEIGHT - EDGE, EDGE] });
  const stretches: Placed[][] = [[]];
  points.forEach(({ key, value, words }, i) => {
    if (value === null) stretches.push([]);
    else stretches.at(-1)!.push({ key, words, x: EDGE + slot * (i + 0.5), y: y(value) });
  });
  const drawn = stretches.flat();
  const newest = drawn.at(-1);
  const { marks, current, reach, onKeyDown } = useArrowKeys(drawn.length, drawn.length - 1);

  return (
    <div className="relative" data-sparkline="">
      <ChartSvg label={label} width={width} height={HEIGHT} focusable={drawn.length > 0}>
        <line x1={EDGE} x2={width - EDGE} y1={y(0)} y2={y(0)} className="stroke-(--tmb-chart-grid)" />
        {stretches
          .filter((held) => held.length > 1)
          .map((held) => (
            <path key={held[0]!.key} data-stretch="" d={`M${held.map((p) => `${p.x} ${p.y}`).join('L')}`} fill="none" style={LINE} strokeWidth={2} strokeLinejoin="round" />
          ))}
        {stretches
          .filter((held) => held.length === 1 && held[0] !== newest)
          .map(([lone]) => (
            <circle key={lone!.key} data-lone-point="" cx={lone!.x} cy={lone!.y} r={POINT / 2} style={NEWEST} />
          ))}
        {newest && <circle data-newest="" cx={newest.x} cy={newest.y} r={POINT} style={NEWEST} />}
        <g ref={marks} onKeyDown={onKeyDown}>
          {drawn.map((point, i) => (
            <g key={point.key} data-spark-point={point.key} onFocus={() => reach(i)}>
              <Mark words={point.words} tabIndex={i === current ? 0 : -1} tip={{ x: Math.min(Math.max(point.x, width / 3), (2 * width) / 3), y: point.y }} onShow={show} onHide={hide}>
                <rect x={point.x - slot / 2} y={0} width={slot} height={HEIGHT} style={{ fill: 'transparent' }} />
              </Mark>
            </g>
          ))}
        </g>
      </ChartSvg>
      <ChartTip tip={tip} />
    </div>
  );
}

export function Sparkline(props: SparklineProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}
