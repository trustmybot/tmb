// A chart series' identity: a fill pattern and a word, never a colour alone. A series with a colour of
// its own, such as a period's, is a plain fill told apart by that colour and its word. Other ordinary series step
// down the teal and end on the neutral grey; a status series takes its status's tone, icon and word,
// which the caller passes in from the dashboard's one status map.
import type { ComponentType } from 'react';
import type { ChartLink } from './csv.ts';

export const SERIES_PATTERNS = [
  'solid', 'hatch', 'dots', 'outline', 'crosshatch', 'vertical', 'horizontal', 'dense-dots',
  'back-hatch', 'grid', 'rings', 'squares', 'dashes', 'zigzag', 'triangles', 'plus', 'checks', 'bricks', 'diamonds', 'crosses', 'waves', 'dotted-lines', 'corners', 'chevrons',
] as const;
export type SeriesPattern = (typeof SERIES_PATTERNS)[number];

export const CHART_TONES = ['ok', 'run', 'bad', 'warn', 'neutral'] as const;
export type ChartTone = (typeof CHART_TONES)[number];

export const ORDINARY_COLOURS = ['var(--tmb-chart-series-0)', 'var(--tmb-chart-series-1)', 'var(--tmb-chart-series-2)', 'var(--tmb-chart-series-3)'] as const;
export const OTHER_COLOUR = 'var(--tmb-chart-other)';
export const OTHER_KEY = 'other';
const OTHER_LABEL = 'other';

export const MAX_LEGEND_ENTRIES = 8;
/** How many series a chart names before the rest are grouped into "other", which takes the legend's last entry. */
export const MAX_NAMED_SERIES = MAX_LEGEND_ENTRIES - 1;
export const TOOLTIP_OFFSET = 8;
export const BAR_GROW_MS = 520;
export const BAR_STAGGER_MS = 18;
/** The skin's chip radius, the one corner a bar's free end takes. */
export const CHIP_RADIUS = 7;

/** The scale a mark grows in from. */
export const SMALL = 0.9;
/** A line of a chart's small text. */
export const LINE_HEIGHT = 14;
/** The space between the cells of a grid of cells. */
export const CELL_GAP = 3;
/** Half the length of the stroke that ends a whisker or an error bar. */
export const CAP = 5;
/** The room under a plot for one row of tick labels. */
export const AXIS_HEIGHT = 18;
/** The space between a tick label and its plot. */
export const AXIS_LABEL_GAP = 8;
/** About how many ticks a value axis takes. */
export const Y_TICKS = 4;

export type StatusIcon = ComponentType<{ size?: number; className?: string }>;

interface NamedSeries {
  key: string;
  /** The series' own place among every name of its kind, whichever of them a chart shows: its look follows it, so a filter never changes it. */
  slot: number;
  other?: false;
}

export interface OrdinarySeries extends NamedSeries {
  label: string;
  kind?: 'ordinary';
  /** A colour that names the series on the whole page, such as a period's, drawn as a plain fill; its tooltips show it too. The slot's colour and pattern when left out. */
  colour?: string;
}

/** The catch-all series, drawn in the neutral grey with the one pattern no slot takes. */
export interface OtherSeries {
  key: string;
  label: string;
  kind?: 'ordinary';
  other: true;
}

export interface StatusSeries extends NamedSeries {
  kind: 'status';
  tone: ChartTone;
  icon: StatusIcon;
  word: string;
}

export type Series = OrdinarySeries | OtherSeries | StatusSeries;

/** The one series of a chart that has no other to be told from. */
export type LoneSeries = Pick<OrdinarySeries, 'key' | 'label'>;

export interface SeriesLook {
  key: string;
  label: string;
  pattern: SeriesPattern;
  colour: string;
  tone?: ChartTone;
  icon?: StatusIcon;
}

const OTHER_PATTERN: SeriesPattern = 'dense-dots';
const SLOT_PATTERNS = SERIES_PATTERNS.filter((pattern) => pattern !== OTHER_PATTERN);

/**
 * The look of a series, from its slot alone, never its rank or the series beside it. Slots a whole
 * turn of the patterns apart share one; `groupSeriesIntoOther` keeps two such series out of one chart.
 */
export function seriesLook(series: Series): SeriesLook {
  if (series.other) return { key: series.key, label: series.label, pattern: OTHER_PATTERN, colour: OTHER_COLOUR };
  const pattern = SLOT_PATTERNS[series.slot % SLOT_PATTERNS.length]!;
  if (series.kind === 'status') return { key: series.key, label: series.word, pattern, colour: `var(--tone-${series.tone})`, tone: series.tone, icon: series.icon };
  if (series.colour !== undefined) return { key: series.key, label: series.label, pattern: 'solid', colour: series.colour };
  return { key: series.key, label: series.label, pattern, colour: ORDINARY_COLOURS[series.slot % ORDINARY_COLOURS.length]! };
}

/** The colour a series brings with it, if any. */
export const ownColour = (series: Series) => ('colour' in series ? series.colour : undefined);

export const seriesLooks = (series: readonly Series[]) => series.map(seriesLook);

export const loneLook = (series: LoneSeries) => seriesLook({ ...series, slot: 0 });

export interface SeriesGroupedIntoOther {
  series: Series[];
  /** The key of the drawn series a given series' values count toward. */
  drawnKey: (key: string) => string;
}

/**
 * The series a chart draws, no two with one pattern, or for series with colours of their own one colour:
 * the first `most` keep their place, and the rest, with any that would look like an earlier one, are grouped into one "other" series.
 */
export function groupSeriesIntoOther(series: readonly Series[], most: number = MAX_NAMED_SERIES): SeriesGroupedIntoOther {
  const named = series.filter((s) => s.key !== OTHER_KEY);
  const drawn = new Set<string>();
  const kept = named
    .filter((s) => {
      const look = ownColour(s) ?? seriesLook(s).pattern;
      return !drawn.has(look) && drawn.add(look);
    })
    .slice(0, most);
  if (kept.length === named.length) return { series: [...series], drawnKey: (key) => key };
  const keptKeys = new Set(kept.map((s) => s.key));
  return { series: [...kept, { key: OTHER_KEY, label: OTHER_LABEL, other: true }], drawnKey: (key) => (keptKeys.has(key) ? key : OTHER_KEY) };
}

export interface SeriesValue {
  series: Series;
  value: number;
  /** The list its mark leads to; the parts drawn as one "other" lead nowhere. */
  link?: ChartLink;
}

/** The parts of a whole a chart draws, those of the grouped series summed as one. */
export function groupValuesIntoOther(given: readonly SeriesValue[], most?: number): SeriesValue[] {
  const { series, drawnKey } = groupSeriesIntoOther(given.map((s) => s.series), most);
  if (series.length === given.length) return [...given];
  const values = new Map<string, number>();
  for (const s of given) values.set(drawnKey(s.series.key), (values.get(drawnKey(s.series.key)) ?? 0) + s.value);
  return series.map((s) => ({ ...(s.other ? {} : given.find((held) => held.series.key === s.key)), series: s, value: values.get(s.key) ?? 0 }));
}

/** An id safe inside `url(#…)`, from React's useId. */
export const svgId = (reactId: string) => `tmb-chart-${reactId.replace(/[^\w-]/g, '')}`;

export const patternId = (prefix: string, index: number) => `${prefix}-p${index}`;

/** A share of a total as a whole percent; 0 of nothing is 0. */
export const sharePercent = (value: number, total: number) => (total > 0 ? Math.round((100 * value) / total) : 0);

export const defaultFormat = (value: number) => value.toLocaleString('en-US');
