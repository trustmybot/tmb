// A chart series' identity: a fill pattern and a word, never a colour alone. Ordinary series step
// down the teal and end on the neutral grey; a status series takes its status's tone, icon and word,
// which the caller passes in from the dashboard's one status map.
import type { ComponentType } from 'react';

export const SERIES_PATTERNS = ['solid', 'hatch', 'dots', 'outline', 'crosshatch', 'vertical', 'horizontal', 'dense-dots'] as const;
export type SeriesPattern = (typeof SERIES_PATTERNS)[number];

export const CHART_TONES = ['ok', 'run', 'bad', 'warn', 'neutral'] as const;
export type ChartTone = (typeof CHART_TONES)[number];

export const ORDINARY_COLOURS = ['var(--tmb-chart-series-0)', 'var(--tmb-chart-series-1)', 'var(--tmb-chart-series-2)', 'var(--tmb-chart-series-3)'] as const;
export const OTHER_COLOUR = 'var(--tmb-chart-other)';
export const OTHER_KEY = 'other';
const OTHER_LABEL = 'other';

export const MAX_LEGEND_ENTRIES = 8;
/** How many series a chart names before the rest fold into "other", which takes the legend's last entry. */
export const MAX_NAMED_SERIES = MAX_LEGEND_ENTRIES - 1;
export const TOOLTIP_OFFSET = 8;
export const BAR_GROW_MS = 520;
export const BAR_STAGGER_MS = 18;
/** The skin's chip radius, the one corner a bar's free end takes. */
export const CHIP_RADIUS = 7;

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
 * The look of a series, from its slot alone. Patterns and tints repeat after 7 and after 4 slots, so
 * two slots under 28 apart never share both: past the seventh, a repeated pattern has a tint of
 * another lightness, and is never redrawn at another size.
 */
export function seriesLook(series: Series): SeriesLook {
  if (series.other) return { key: series.key, label: series.label, pattern: OTHER_PATTERN, colour: OTHER_COLOUR };
  const pattern = SLOT_PATTERNS[series.slot % SLOT_PATTERNS.length]!;
  if (series.kind === 'status') return { key: series.key, label: series.word, pattern, colour: `var(--tone-${series.tone})`, tone: series.tone, icon: series.icon };
  return { key: series.key, label: series.label, pattern, colour: ORDINARY_COLOURS[series.slot % ORDINARY_COLOURS.length]! };
}

export const seriesLooks = (series: readonly Series[]) => series.map(seriesLook);

export const loneLook = (series: LoneSeries) => seriesLook({ ...series, slot: 0 });

export interface FoldedSeries {
  series: Series[];
  /** The key of the drawn series a given series' values count toward. */
  drawnKey: (key: string) => string;
}

/** The series a chart draws: past MAX_NAMED_SERIES, the first ones keep their place and the rest fold into one "other" series. */
export function foldSeries(series: readonly Series[]): FoldedSeries {
  const named = series.filter((s) => s.key !== OTHER_KEY);
  if (named.length <= MAX_NAMED_SERIES) return { series: [...series], drawnKey: (key) => key };
  const kept = named.slice(0, MAX_NAMED_SERIES);
  const keptKeys = new Set(kept.map((s) => s.key));
  return { series: [...kept, { key: OTHER_KEY, label: OTHER_LABEL, other: true }], drawnKey: (key) => (keptKeys.has(key) ? key : OTHER_KEY) };
}

/** An id safe inside `url(#…)`, from React's useId. */
export const svgId = (reactId: string) => `tmb-chart-${reactId.replace(/[^\w-]/g, '')}`;

export const patternId = (prefix: string, index: number) => `${prefix}-p${index}`;

/** A share of a total as a whole percent; 0 of nothing is 0. */
export const sharePercent = (value: number, total: number) => (total > 0 ? Math.round((100 * value) / total) : 0);

export const defaultFormat = (value: number) => value.toLocaleString('en-US');
