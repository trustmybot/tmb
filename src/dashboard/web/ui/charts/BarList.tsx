// Horizontal bars, one row per item with its label and value as text, an optional marker on each
// bar, such as a p50 inside a p95 bar, and an optional line under it saying what the value rests on. Every row is equally
// tall, and a long list draws only the rows near the window.
import { scaleLinear } from '@visx/scale';
import { type ComponentType, memo, type ReactNode, useId, useMemo } from 'react';
import { DRAWN_FIRST } from '../rowsNear.ts';
import { useEvenRows } from './evenRows.ts';
import { Bar, barStyle, ChartFrame, ChartSvg, ChartTip, fitText, LABEL_CLASS, Mark, type RowGrowth, SeriesPatterns, textWidth, type Tip, useGrowsAt, useRowGrowth, useTip } from './parts.tsx';
import type { ChartLink } from './csv.ts';
import { fitApart } from './tellApart.ts';
import { defaultFormat, type LoneSeries, loneLook, type OrdinarySeries, seriesLook, type SeriesLook, svgId, AXIS_HEIGHT } from './series.ts';

const BASIS_LINE = 14;
const BAR_TOP = 16;
const BAR_HEIGHT = 12;
/** The space under an entry, clearly more than that between its name, its bar and its line of words. */
const ENTRY_GAP = 16;
const ROW = BAR_TOP + BAR_HEIGHT + ENTRY_GAP;
const MARKER_OVERHANG = 3;
const LABEL_GAP = 12;
const WHISKER_LINE = 12;
const WHISKER_CAP = 3;

export interface BarListItem {
  key: string;
  label: string;
  value: number;
  /** A second value marked on the bar, with its name, such as { label: 'p50', value: 3 }. */
  marker?: { label: string; value: number };
  /** The page the item's label links to. */
  href?: string;
  /** The list the bar and its label lead to. */
  link?: ChartLink;
  /** The ends of the value's interval, drawn as a whisker under the bar; null draws none. */
  interval?: { low: number; high: number } | null;
  /** What the value rests on, written under its bar, such as "on 12 runs". */
  basis?: string;
  /** What else the bar's tooltip and label say, after `basis`. */
  tip?: string;
  /** Words in place of the value, such as "no amount", or in the diverging form in place of the change, such as "no clear difference". */
  verdict?: string;
  /** In the diverging form, the series the item's bar takes its look from; the list's one series when left out. */
  series?: OrdinarySeries;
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
  /** The value the axis ends on, such as 1 for a rate; the largest one drawn when left out. */
  max?: number;
  /** Labels in the monospace font, as for commands. */
  mono?: boolean;
  /** A label too long for its row keeps the part that tells it from the others, as for commands that differ in a path. */
  tellApart?: boolean;
  /** Each value is a change in percent, drawn from a zero line in the middle: more to the right, fewer to the left. */
  diverging?: boolean;
  /** In the diverging form, the percent its axis reaches either way, so that lists side by side share one scale; the largest change when left out. */
  reach?: number;
}

/** The diverging axis ends on a whole multiple of this many percent. */
const REACH_STEP = 10;
/** No value can fall by more than this many percent, so the axis marks no lower end. */
const ALL = 100;
const NO_CHANGE = 'no change';
const ARROW = { more: '↑', fewer: '↓' };

/** A change in percent in words with its arrow, neither good nor bad: "↑ 25% more". */
export function changeWords(percent: number): string {
  const word = percent > 0 ? 'more' : 'fewer';
  return percent === 0 ? NO_CHANGE : `${ARROW[word]} ${defaultFormat(Math.round(Math.abs(percent) * 10) / 10)}% ${word}`;
}

const DEFAULT_SERIES: LoneSeries = { key: 'value', label: 'Value' };

export const rowText = (item: BarListItem, format: (value: number) => string, valueLabel?: string) =>
  item.verdict ?? [valueLabel ? `${valueLabel} ${format(item.value)}` : format(item.value), item.marker ? `${item.marker.label} ${format(item.marker.value)}` : null].filter(Boolean).join(' · ');

const tipEnd = ({ basis, tip }: BarListItem) => [basis, tip].map((words) => (words ? `, ${words}` : '')).join('');

/** What the rows of one list share: the same object from one draw to the next while the chart stays as it is, so that a row drawn already is not drawn again. */
interface SharedPlan {
  prefix: string;
  width: number;
  mono: boolean;
  growth: RowGrowth;
  show: (tip: Tip) => void;
  hide: (of?: Tip) => void;
}

interface PlacedRow<Plan> {
  item: BarListItem;
  /** The row's place among all, from 0. */
  place: number;
  isWhole: boolean;
  plan: Plan;
}

/** A bar's turn to grow: down a list drawn whole, and in a longer one among the few drawn with it. */
const turnOf = (place: number, isWhole: boolean) => (isWhole ? place : place % DRAWN_FIRST);

/** The list's picture with the rows near the window drawn in it, `under` standing below them all. */
function RowsPicture<Plan extends SharedPlan>({ label, items, stops, rowHeight, under = 0, plan, looks, Row, children }: { label: string; items: readonly BarListItem[]; stops: readonly number[]; rowHeight: number; under?: number; plan: Plan; looks: readonly SeriesLook[]; Row: ComponentType<PlacedRow<Plan>>; children?: ReactNode }) {
  const keys = useMemo(() => items.map((item) => item.key), [items]);
  const { picture, spans, isWhole } = useEvenRows<SVGSVGElement>({ keys, stops, rowHeight });
  return (
    <ChartSvg picture={picture} label={label} width={plan.width} height={items.length * rowHeight + under} focusable={stops.length > 0}>
      <SeriesPatterns prefix={plan.prefix} looks={looks} />
      {spans.flatMap(([from, to]) => items.slice(from, to).map((item, i) => <Row key={item.key} item={item} place={from + i} isWhole={isWhole} plan={plan} />))}
      {children}
    </ChartSvg>
  );
}

/** The places of the items that hold something Tab stops at. */
const stopsOf = (items: readonly BarListItem[], isStop: (item: BarListItem) => boolean) => items.flatMap((item, place) => (isStop(item) ? [place] : []));

interface PlainPlan extends SharedPlan {
  look: SeriesLook;
  fitLabel: (label: string, width: number) => string;
  x: (value: number) => number;
  row: number;
  whiskerLine: number;
  valueLabel?: string;
  format: (value: number) => string;
  tipFormat: (value: number) => string;
}

const PlainRow = memo(function PlainRow({ item, place, isWhole, plan }: PlacedRow<PlainPlan>) {
  const { prefix, width, mono, growth, show, hide, look, fitLabel, x, row, whiskerLine, valueLabel, format, tipFormat } = plan;
  const grows = useGrowsAt(growth, place, isWhole);
  const order = turnOf(place, isWhole);
  const top = place * row;
  const text = rowText(item, format, valueLabel);
  const tipText = `${item.label}: ${rowText(item, tipFormat, valueLabel)}${tipEnd(item)}`;
  const shown = fitLabel(item.label, width - textWidth(text) - LABEL_GAP);
  const whiskerY = top + BAR_TOP + BAR_HEIGHT + WHISKER_LINE / 2;
  const linked = item.link !== undefined && item.value > 0;
  const name = (
    <text x={0} y={top + 11} className={`${LABEL_CLASS} fill-(--tmb-chart-marker)${mono ? ' font-mono' : ''}${item.href || linked ? ' underline [a:is(:hover,:focus-visible)_&]:no-underline' : ''}`}>
      {shown !== item.label && <title>{item.label}</title>}
      {shown}
    </text>
  );
  return (
    <g data-item={item.key}>
      {item.href ? (
        <a href={item.href} aria-label={item.label} className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)">
          {name}
        </a>
      ) : (
        !linked && name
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
        grow={grows}
        order={order}
        style={barStyle(prefix, 0, look)}
        label={tipText}
        tip={{ x: Math.max(x(item.value) / 2, 40), y: top + BAR_TOP, text: tipText }}
        onShow={show}
        onHide={hide}
        link={item.link}
      >
        {linked && name}
      </Bar>
      {item.interval && (
        <Mark words={tipText} tip={{ x: Math.min(Math.max(x((item.interval.low + item.interval.high) / 2), width / 4), (3 * width) / 4), y: top + BAR_TOP }} onShow={show} onHide={hide}>
          <rect x={1} y={whiskerY - WHISKER_LINE / 2} width={Math.max(width - 2, 0)} height={WHISKER_LINE} style={{ fill: 'transparent' }} />
          <path
            data-whisker=""
            d={`M${x(item.interval.low)} ${whiskerY - WHISKER_CAP}V${whiskerY + WHISKER_CAP}M${x(item.interval.low)} ${whiskerY}H${x(item.interval.high)}M${x(item.interval.high)} ${whiskerY - WHISKER_CAP}V${whiskerY + WHISKER_CAP}`}
            className="pointer-events-none fill-none stroke-(--tmb-chart-marker) [stroke-width:1.5]"
          />
        </Mark>
      )}
      {item.basis && (
        <text x={0} y={top + BAR_TOP + BAR_HEIGHT + whiskerLine + BASIS_LINE} className={LABEL_CLASS}>
          {fitText(item.basis, width)}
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
});

function Plot({ label, items, series = DEFAULT_SERIES, valueLabel, format = defaultFormat, tipFormat = format, mono = false, tellApart = false, max: end, width }: BarListProps & { width: number }) {
  const prefix = svgId(useId());
  const growth = useRowGrowth();
  const { tip, show, hide } = useTip();
  const plan = useMemo((): PlainPlan => {
    const max = end ?? (Math.max(0, ...items.map((i) => Math.max(i.value, i.marker?.value ?? 0, i.interval?.high ?? 0))) || 1);
    const whiskerLine = items.some((i) => i.interval) ? WHISKER_LINE : 0;
    return {
      prefix,
      width,
      mono,
      growth,
      show,
      hide,
      look: loneLook(series),
      fitLabel: tellApart ? fitApart(items.map((item) => item.label)) : fitText,
      x: scaleLinear<number>({ domain: [0, max], range: [0, width - 1] }),
      row: (items.some((i) => i.basis) ? ROW + BASIS_LINE : ROW) + whiskerLine,
      whiskerLine,
      valueLabel,
      format,
      tipFormat,
    };
  }, [items, series, valueLabel, format, tipFormat, mono, tellApart, end, width, prefix, growth, show, hide]);
  const stops = useMemo(() => stopsOf(items, (item) => Boolean(item.href || item.value > 0 || item.interval)), [items]);

  return (
    <>
      <RowsPicture label={label} items={items} stops={stops} rowHeight={plan.row} plan={plan} looks={[plan.look]} Row={PlainRow} />
      <ChartTip tip={tip} />
    </>
  );
}

interface DivergingPlan extends SharedPlan {
  lookOf: (item: BarListItem) => SeriesLook;
  looks: readonly SeriesLook[];
  /** The percent the axis reaches either way. */
  most: number;
  x: (value: number) => number;
}

const DIVERGING_ROW = ROW + BASIS_LINE;

const DivergingRow = memo(function DivergingRow({ item, place, isWhole, plan }: PlacedRow<DivergingPlan>) {
  const { prefix, width, mono, growth, show, hide, lookOf, looks, x } = plan;
  const grows = useGrowsAt(growth, place, isWhole);
  const order = turnOf(place, isWhole);
  const zero = x(0);
  const top = place * DIVERGING_ROW;
  const look = lookOf(item);
  const words = item.verdict ?? changeWords(item.value);
  const tipText = `${item.label}: ${words}${tipEnd(item)}`;
  const shown = fitText(item.label, width - textWidth(words) - LABEL_GAP);
  const up = item.value > 0;
  const left = up ? zero : x(item.value);
  const barWidth = Math.abs(x(item.value) - zero);
  return (
    <g data-item={item.key} data-direction={item.value === 0 ? 'none' : up ? 'more' : 'fewer'}>
      <text x={0} y={top + 11} className={`${LABEL_CLASS} fill-(--tmb-chart-marker)${mono ? ' font-mono' : ''}`}>
        {shown !== item.label && <title>{item.label}</title>}
        {shown}
      </text>
      <text x={width} y={top + 11} textAnchor="end" className={LABEL_CLASS}>
        {words}
      </text>
      <line x1={0} x2={width} y1={top + BAR_TOP + BAR_HEIGHT / 2} y2={top + BAR_TOP + BAR_HEIGHT / 2} className="stroke-(--tmb-chart-grid)" />
      {item.value === 0 && (
        <Mark words={tipText} tip={{ x: zero, y: top + BAR_TOP, colour: item.series?.colour }} onShow={show} onHide={hide}>
          <rect x={1} y={top + BAR_TOP - 2} width={Math.max(width - 2, 0)} height={BAR_HEIGHT + 4} style={{ fill: 'transparent' }} />
        </Mark>
      )}
      <Bar
        x={left}
        y={top + BAR_TOP}
        width={barWidth}
        height={BAR_HEIGHT}
        corner={up ? 'right' : 'left'}
        grows={up ? 'right' : 'left'}
        grow={grows}
        order={order}
        style={barStyle(prefix, looks.findIndex(({ key }) => key === look.key), look)}
        label={tipText}
        tip={{ x: Math.min(Math.max(left + barWidth / 2, width / 4), (3 * width) / 4), y: top + BAR_TOP, text: tipText, colour: item.series?.colour }}
        onShow={show}
        onHide={hide}
      />
      <line data-zero-line="" x1={zero} x2={zero} y1={top + BAR_TOP - MARKER_OVERHANG} y2={top + BAR_TOP + BAR_HEIGHT + MARKER_OVERHANG} className="pointer-events-none stroke-(--tmb-chart-marker) [stroke-width:1.5]" />
      {item.basis && (
        <text x={0} y={top + BAR_TOP + BAR_HEIGHT + BASIS_LINE} className={LABEL_CLASS}>
          {fitText(item.basis, width)}
        </text>
      )}
    </g>
  );
});

function DivergingPlot({ label, items, series = DEFAULT_SERIES, mono = false, reach = 0, width }: BarListProps & { width: number }) {
  const prefix = svgId(useId());
  const growth = useRowGrowth();
  const { tip, show, hide } = useTip();
  const plan = useMemo((): DivergingPlan => {
    const lookOf = (item: BarListItem) => (item.series ? seriesLook(item.series) : loneLook(series));
    const most = REACH_STEP * Math.ceil(Math.max(1, reach, ...items.map((item) => Math.abs(item.value))) / REACH_STEP);
    return {
      prefix,
      width,
      mono,
      growth,
      show,
      hide,
      lookOf,
      looks: [...new Map(items.map(lookOf).map((look) => [look.key, look])).values()],
      most,
      x: scaleLinear<number>({ domain: [-most, most], range: [1, width - 1] }),
    };
  }, [items, series, mono, reach, width, prefix, growth, show, hide]);
  const stops = useMemo(() => stopsOf(items, () => true), [items]);
  const { most, x } = plan;
  const zero = x(0);
  const rowsHeight = items.length * DIVERGING_ROW;
  const fewest = `${Math.min(most, ALL)}% fewer`;
  const fewestAt = x(-Math.min(most, ALL)) - 1;
  const fewestFits = fewestAt + textWidth(fewest) + LABEL_GAP < zero - textWidth(NO_CHANGE) / 2;

  return (
    <>
      <RowsPicture label={label} items={items} stops={stops} rowHeight={DIVERGING_ROW} under={AXIS_HEIGHT} plan={plan} looks={plan.looks} Row={DivergingRow}>
        {fewestFits && (
          <text x={fewestAt} y={rowsHeight + 12} className={LABEL_CLASS}>
            {fewest}
          </text>
        )}
        <text x={zero} y={rowsHeight + 12} textAnchor="middle" className={LABEL_CLASS}>
          {NO_CHANGE}
        </text>
        <text x={width} y={rowsHeight + 12} textAnchor="end" className={LABEL_CLASS}>
          {defaultFormat(most)}% more
        </text>
      </RowsPicture>
      <ChartTip tip={tip} />
    </>
  );
}

export function BarList(props: BarListProps) {
  return <ChartFrame>{(width) => (props.diverging ? <DivergingPlot {...props} width={width} /> : <Plot {...props} width={width} />)}</ChartFrame>;
}
