// Columns over an ordered category axis such as days, one series plain or several stacked, or side
// by side when grouped. A category with no value for a series draws it as 0, or, grouped, draws no
// column for it; a category not measured draws no column.
import { Group } from '@visx/group';
import { scaleBand, scaleLinear } from '@visx/scale';
import { useId } from 'react';
import { Bar, barStyle, ChartFrame, ChartSvg, ChartTip, fitText, LABEL_CLASS, SeriesPatterns, textWidth, useGrowOnce, useTip } from './parts.tsx';
import type { ChartLink } from './csv.ts';
import { defaultFormat, groupSeriesIntoOther, ownColour, type Series, seriesLooks, svgId, Y_TICKS } from './series.ts';
import { useSpareHeight } from './spareHeight.ts';

const HEIGHT = 200;
const MARGIN = { top: 8, right: 8, bottom: 22 };
const NOTE_LINE = 13;
const MIN_TICK_SPACING = 56;
const BAND_PADDING = 0.25;
const TICK_GAP = 8;

export interface ColumnCategory {
  key: string;
  label: string;
  /** Each series' value by its key; a series left out counts as 0. */
  values: Readonly<Record<string, number | undefined>>;
  notMeasured?: boolean;
  /** The words under the column when `label` is too long for the axis, `note` on a line of its own, such as "partial". */
  axis?: { text: string; note?: string };
  /** What the column rests on, added to its tooltips, such as "on 12 runs". */
  basis?: string;
  /** What else a series' tooltip says, after `basis`, by the key of its series. */
  tips?: Readonly<Record<string, string>>;
  /** The list each series' part of the column leads to, by the key of its series. */
  links?: Readonly<Record<string, ChartLink>>;
}

export interface ColumnChartProps {
  /** The chart's finding in words, read as the image's label. */
  label: string;
  /** One series draws plain columns; several stack in this order, the first at the bottom. Past the series a chart names the rest stack as one "other" series. */
  series: readonly Series[];
  categories: readonly ColumnCategory[];
  format?: (value: number) => string;
  /** The values in the tooltip and a column's label, such as the exact count where `format` rounds; `format` when left out. */
  tipFormat?: (value: number) => string;
  /** Draws each category's series side by side from zero, in series order, instead of stacked. */
  grouped?: boolean;
  /** The whole chart's height, without the line `axis.note` adds. */
  height?: number;
  /** The least value the top of the value axis reaches, so that charts one above another share a scale; the columns' own highest when left out. */
  max?: number;
  /** The least room left of the columns, so that charts over the same categories line up; the axis's own labels when left out. */
  axisRoom?: number;
  /** Lets the axis count in parts of one though every value is whole, as for money or a rate; otherwise whole values get whole-number ticks. */
  fractionalTicks?: boolean;
  /** Cuts a label under a column in the middle to the room it has, for names as long as a branch's; the tooltips keep it whole. */
  fitLabels?: boolean;
}

/** Every `step`-th category's label, so labels keep their spacing at any width. */
export const labelStep = (count: number, innerWidth: number) => Math.max(1, Math.ceil(count / Math.max(1, Math.floor(innerWidth / MIN_TICK_SPACING))));

function groupCategoriesIntoOther(given: readonly Series[], givenCategories: readonly ColumnCategory[]) {
  const { series, drawnKey } = groupSeriesIntoOther(given);
  if (series.length === given.length) return { series, categories: givenCategories };
  const categories = givenCategories.map((c) => {
    const values: Record<string, number> = {};
    for (const s of given) values[drawnKey(s.key)] = (values[drawnKey(s.key)] ?? 0) + (c.values[s.key] ?? 0);
    return { ...c, values };
  });
  return { series, categories };
}

const totalsOf = (series: readonly Series[], categories: readonly ColumnCategory[], grouped: boolean) =>
  categories.map((c) => (c.notMeasured ? 0 : grouped ? Math.max(0, ...series.map((s) => c.values[s.key] ?? 0)) : series.reduce((sum, s) => sum + (c.values[s.key] ?? 0), 0)));

const allWhole = (series: readonly Series[], categories: readonly ColumnCategory[]) => categories.every((c) => c.notMeasured || series.every((s) => Number.isInteger(c.values[s.key] ?? 0)));

function yAxisOf(totals: readonly number[], height: number, format: (value: number) => string, wholeTicks: boolean, max = 0) {
  const highest = Math.max(0, max, ...totals) || 1;
  const tickCount = wholeTicks ? Math.min(Y_TICKS, highest) : Y_TICKS;
  const y = scaleLinear<number>({ domain: [0, highest], range: [height - MARGIN.bottom, MARGIN.top], nice: tickCount });
  const ticks = y.ticks(tickCount);
  return { y, ticks, room: Math.max(...ticks.map((t) => textWidth(format(t)))) + TICK_GAP };
}

/** The room a chart's own axis labels take left of its columns. */
export const axisRoomOf = ({ series, categories, format = defaultFormat, grouped = false, height = HEIGHT, fractionalTicks = false, max }: ColumnChartProps) => yAxisOf(totalsOf(series, categories, grouped), height, format, !fractionalTicks && allWhole(series, categories), max).room;

function Plot({ label, series: givenSeries, categories: givenCategories, format = defaultFormat, tipFormat = format, grouped = false, height: usualHeight = HEIGHT, axisRoom = 0, max, fractionalTicks = false, fitLabels = false, width }: ColumnChartProps & { width: number }) {
  const grown = useSpareHeight();
  const plotHeight = usualHeight + grown;
  const { series, categories } = groupCategoriesIntoOther(givenSeries, givenCategories);
  const prefix = svgId(useId());
  const grow = useGrowOnce();
  const { tip, show, hide } = useTip();
  const looks = seriesLooks(series);
  const totals = totalsOf(series, categories, grouped);
  const { y, ticks, room } = yAxisOf(totals, plotHeight, format, !fractionalTicks && allWhole(series, categories), max);
  const left = Math.max(room, axisRoom);
  const x = scaleBand<string>({ domain: categories.map((c) => c.key), range: [left, width - MARGIN.right], padding: BAND_PADDING });
  const step = labelStep(categories.length, width - left - MARGIN.right);
  const axisText = ({ axis, label: name }: ColumnCategory) => (fitLabels ? fitText(axis?.text ?? name, step * x.step() - TICK_GAP) : (axis?.text ?? name));
  const stacked = series.length > 1;
  const inner = scaleBand<string>({ domain: series.map((s) => s.key), range: [0, x.bandwidth()], padding: grouped ? 0.1 : 0 });
  const height = plotHeight + (categories.some((c) => c.axis?.note) ? NOTE_LINE : 0);
  let order = 0;

  return (
    <>
      <ChartSvg label={label} width={width} height={height} grown={grown} focusable={totals.some((total) => total > 0)}>
        <SeriesPatterns prefix={prefix} looks={looks} />
        {ticks.map((t) => (
          <Group key={t} top={y(t)} data-tick={t}>
            <line x1={left} x2={width - MARGIN.right} className={t === 0 ? 'stroke-(--tmb-chart-axis)' : 'stroke-(--tmb-chart-grid)'} />
            <text x={left - 6} dy="0.32em" textAnchor="end" className={LABEL_CLASS}>
              {format(t)}
            </text>
          </Group>
        ))}
        {categories.map((c, i) => {
          const bx = x(c.key) ?? 0;
          let base = y(0);
          const top = series.reduce((last, s, si) => ((c.values[s.key] ?? 0) > 0 ? si : last), -1);
          return (
            <g key={c.key} data-category={c.key} data-not-measured={c.notMeasured ? '' : undefined}>
              {!c.notMeasured &&
                series.map((s, si) => {
                  const given = c.values[s.key];
                  if (grouped && given === undefined) return null;
                  const value = given ?? 0;
                  const barHeight = y(0) - y(value);
                  const barX = grouped ? bx + (inner(s.key) ?? 0) : bx;
                  const barWidth = grouped ? inner.bandwidth() : x.bandwidth();
                  base = grouped ? y(value) : base - barHeight;
                  const name = stacked ? `${c.label}, ${looks[si]!.label}` : c.label;
                  const text = `${name}: ${tipFormat(value)}${c.basis ? `, ${c.basis}` : ''}${c.tips?.[s.key] ? `, ${c.tips[s.key]}` : ''}`;
                  return (
                    <Bar
                      key={s.key}
                      x={barX}
                      y={base}
                      width={barWidth}
                      height={barHeight}
                      corner={grouped || si === top ? 'top' : 'none'}
                      grows="up"
                      grow={grow}
                      order={order++}
                      style={barStyle(prefix, si, looks[si]!)}
                      label={text}
                      tip={{ x: barX + barWidth / 2, y: base, text, colour: ownColour(s) }}
                      onShow={show}
                      onHide={hide}
                      link={c.links?.[s.key]}
                    />
                  );
                })}
              {i % step === 0 && (
                <text x={bx + x.bandwidth() / 2} y={plotHeight - 6} textAnchor="middle" className={LABEL_CLASS}>
                  {axisText(c)}
                </text>
              )}
              {c.axis?.note && (
                <text x={bx + x.bandwidth() / 2} y={plotHeight - 6 + NOTE_LINE} textAnchor="middle" className={LABEL_CLASS}>
                  {c.axis.note}
                </text>
              )}
            </g>
          );
        })}
      </ChartSvg>
      <ChartTip tip={tip} />
    </>
  );
}

export function ColumnChart(props: ColumnChartProps) {
  return <ChartFrame>{(width) => <Plot {...props} width={width} />}</ChartFrame>;
}
