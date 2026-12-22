// Horizontal bars, one row per item with its label and value as text, an optional marker on each
// bar, such as a p50 inside a p95 bar, and an optional line under it saying what the value rests on.
import { scaleLinear } from '@visx/scale';
import { useId } from 'react';
import { Bar, barStyle, ChartFrame, ChartSvg, ChartTip, fitText, LABEL_CLASS, SeriesPatterns, textWidth, useGrowOnce, useTip } from './parts.tsx';
import { defaultFormat, type LoneSeries, loneLook, svgId } from './series.ts';

const ROW = 34;
const BASIS_LINE = 14;
const BAR_TOP = 16;
const BAR_HEIGHT = 12;
const MARKER_OVERHANG = 3;
const LABEL_GAP = 12;

export interface BarListItem {
  key: string;
  label: string;
  value: number;
  /** A second value marked on the bar, with its name, such as { label: 'p50', value: 3 }. */
  marker?: { label: string; value: number };
  /** The page the item's label links to. */
  href?: string;
  /** What the value rests on, written under its bar, such as "on 12 runs". */
  basis?: string;
}

export interface BarListProps {
  label: string;
  items: readonly BarListItem[];
  /** The one series every bar belongs to; an ordinary teal series when left out. */
  series?: LoneSeries;
  /** The value's name in each row's text, such as "p95". */
  valueLabel?: string;
  format?: (value: number) => string;
  /** The values in the tooltip and a bar's label, such as the exact count where `format` rounds; `format` when left out. */
  tipFormat?: (value: number) => string;
  /** Labels in the monospace font, as for commands. */
  mono?: boolean;
}

const DEFAULT_SERIES: LoneSeries = { key: 'value', label: 'Value' };

export const rowText = (item: BarListItem, format: (value: number) => string, valueLabel?: string) =>
  [valueLabel ? `${valueLabel} ${format(item.value)}` : format(item.value), item.marker ? `${item.marker.label} ${format(item.marker.value)}` : null].filter(Boolean).join(' · ');

function Plot({ label, items, series = DEFAULT_SERIES, valueLabel, format = defaultFormat, tipFormat = format, mono = false, width }: BarListProps & { width: number }) {
  const prefix = svgId(useId());
  const grow = useGrowOnce();
  const { tip, show, hide } = useTip();
  const look = loneLook(series);
  const max = Math.max(1, ...items.map((i) => Math.max(i.value, i.marker?.value ?? 0)));
  const x = scaleLinear<number>({ domain: [0, max], range: [0, width - 1] });
  const row = items.some((i) => i.basis) ? ROW + BASIS_LINE : ROW;
  const height = items.length * row;

  return (
    <>
      <ChartSvg label={label} width={width} height={height} focusable={items.some((i) => i.href || i.value > 0)}>
        <SeriesPatterns prefix={prefix} looks={[look]} />
        {items.map((item, i) => {
          const top = i * row;
          const text = rowText(item, format, valueLabel);
          const tipText = `${item.label}: ${rowText(item, tipFormat, valueLabel)}${item.basis ? `, ${item.basis}` : ''}`;
          const shown = fitText(item.label, width - textWidth(text) - LABEL_GAP);
          const name = (
            <text x={0} y={top + 11} className={`${LABEL_CLASS} fill-(--tmb-chart-marker)${mono ? ' font-mono' : ''}${item.href ? ' underline' : ''}`}>
              {shown !== item.label && <title>{item.label}</title>}
              {shown}
            </text>
          );
          return (
            <g key={item.key} data-item={item.key}>
              {item.href ? (
                <a href={item.href} aria-label={item.label} className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)">
                  {name}
                </a>
              ) : (
                name
              )}
              <text x={width} y={top + 11} textAnchor="end" className={LABEL_CLASS}>
                {text}
              </text>
              <line x1={0} x2={width} y1={top + BAR_TOP + BAR_HEIGHT / 2} y2={top + BAR_TOP + BAR_HEIGHT / 2} className="stroke-(--tmb-chart-grid)" />
              <Bar
                x={0.5}
                y={top + BAR_TOP}
                width={x(item.value)}
                height={BAR_HEIGHT}
                corner="right"
                grows="right"
                grow={grow}
                order={i}
                style={barStyle(prefix, 0, look)}
                label={tipText}
                tip={{ x: Math.max(x(item.value) / 2, 40), y: top + BAR_TOP, text: tipText }}
                onShow={show}
                onHide={hide}
              />
              {item.basis && (
                <text x={0} y={top + BAR_TOP + BAR_HEIGHT + BASIS_LINE} className={LABEL_CLASS}>
                  {item.basis}
                </text>
              )}
              {item.marker && (
                <line
                  data-marker={item.marker.label}
                  x1={x(item.marker.value)}
                  x2={x(item.marker.value)}
                  y1={top + BAR_TOP - MARKER_OVERHANG}
                  y2={top + BAR_TOP + BAR_HEIGHT + MARKER_OVERHANG}
                  className="pointer-events-none stroke-(--tmb-chart-marker) [stroke-width:2]"
                />
              )}
            </g>
          );
        })}
      </ChartSvg>
      <ChartTip tip={tip} />
    </>
  );
}

export function BarList(props: BarListProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}
