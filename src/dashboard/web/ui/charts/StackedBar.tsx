// One horizontal bar split into segments, each named in a list below with its value and share.
import { scaleLinear } from '@visx/scale';
import { useId } from 'react';
import { Bar, barStyle, ChartFrame, ChartSvg, ChartTip, SeriesName, SeriesPatterns, Swatch, useGrowOnce, useTip } from './parts.tsx';
import { defaultFormat, foldSeries, type Series, seriesLooks, sharePercent, svgId } from './series.ts';

const HEIGHT = 18;
const SEGMENT_GAP = 2;

export interface StackedSegment {
  series: Series;
  value: number;
}

export interface StackedBarProps {
  label: string;
  /** Past the series a chart names, the rest are drawn as one "other" segment. */
  segments: readonly StackedSegment[];
  format?: (value: number) => string;
}

function foldSegments(given: readonly StackedSegment[]): StackedSegment[] {
  const { series, drawnKey } = foldSeries(given.map((s) => s.series));
  if (series.length === given.length) return [...given];
  const values = new Map<string, number>();
  for (const s of given) values.set(drawnKey(s.series.key), (values.get(drawnKey(s.series.key)) ?? 0) + s.value);
  return series.map((s) => ({ series: s, value: values.get(s.key) ?? 0 }));
}

function Plot({ label, segments: givenSegments, format = defaultFormat, width }: StackedBarProps & { width: number }) {
  const segments = foldSegments(givenSegments);
  const prefix = svgId(useId());
  const grow = useGrowOnce();
  const { tip, show, hide } = useTip();
  const looks = seriesLooks(segments.map((s) => s.series));
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  const x = scaleLinear<number>({ domain: [0, Math.max(1, total)], range: [0, width] });
  const drawn = segments.map((s, i) => ({ s, i })).filter(({ s }) => s.value > 0);
  let start = 0;

  return (
    <div className="space-y-2">
      <div className="relative">
        <ChartSvg label={label} width={width} height={HEIGHT} focusable={drawn.length > 0}>
          <SeriesPatterns prefix={prefix} looks={looks} />
          {drawn.map(({ s, i }, d) => {
            const left = x(start);
            start += s.value;
            const segmentWidth = x(start) - left - (d < drawn.length - 1 ? SEGMENT_GAP : 0);
            const text = `${looks[i]!.label}: ${format(s.value)} (${sharePercent(s.value, total)}%)`;
            const corner = drawn.length === 1 ? 'right' : d === 0 ? 'left' : d === drawn.length - 1 ? 'right' : 'none';
            return (
              <Bar
                key={looks[i]!.key}
                x={left}
                y={0}
                width={segmentWidth}
                height={HEIGHT}
                corner={corner}
                grows="right"
                grow={grow}
                order={d}
                style={barStyle(prefix, i, looks[i]!)}
                label={text}
                tip={{ x: left + segmentWidth / 2, y: 0, text }}
                onShow={show}
                onHide={hide}
              />
            );
          })}
        </ChartSvg>
        <ChartTip tip={tip} />
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label={`${label}, by segment`}>
        {segments.map((s, i) => (
          <li key={looks[i]!.key} data-segment={looks[i]!.key} className="inline-flex items-center gap-1.5">
            <Swatch look={looks[i]!} />
            <SeriesName look={looks[i]!} />
            <span className="text-fg-muted tabular-nums">
              {format(s.value)} ({sharePercent(s.value, total)}%)
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function StackedBar(props: StackedBarProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}
