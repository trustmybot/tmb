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
export const TOOLTIP_OFFSET = 8;
export const BAR_GROW_MS = 520;
export const BAR_STAGGER_MS = 18;
/** The skin's chip radius, the one corner a bar's free end takes. */
export const CHIP_RADIUS = 7;

export type StatusIcon = ComponentType<{ size?: number; className?: string }>;

export interface OrdinarySeries {
  key: string;
  label: string;
  kind?: 'ordinary';
  /** The catch-all series, such as "other", drawn in the neutral grey. */
  other?: boolean;
}

export interface StatusSeries {
  key: string;
  kind: 'status';
  tone: ChartTone;
  icon: StatusIcon;
  word: string;
}

export type Series = OrdinarySeries | StatusSeries;

export interface SeriesLook {
  key: string;
  label: string;
  pattern: SeriesPattern;
  colour: string;
  tone?: ChartTone;
  icon?: StatusIcon;
}

/** The look of the series at `index` in its chart: up to MAX_LEGEND_ENTRIES series, each takes a pattern no other series of the chart has, a status series too. */
export function seriesLook(series: Series, index: number): SeriesLook {
  const pattern = SERIES_PATTERNS[index % SERIES_PATTERNS.length]!;
  if (series.kind === 'status') {
    return { key: series.key, label: series.word, pattern, colour: `var(--tone-${series.tone})`, tone: series.tone, icon: series.icon };
  }
  const colour = series.other ? OTHER_COLOUR : ORDINARY_COLOURS[index % ORDINARY_COLOURS.length]!;
  return { key: series.key, label: series.label, pattern, colour };
}

export const seriesLooks = (series: readonly Series[]) => series.map(seriesLook);

export interface FoldedSeries {
  series: Series[];
  /** The key of the drawn series a given series' values count toward. */
  drawnKey: (key: string) => string;
}

/** The series a chart draws: past MAX_LEGEND_ENTRIES, the first ones keep their place and the rest fold into one "other" series. */
export function foldSeries(series: readonly Series[]): FoldedSeries {
  if (series.length <= MAX_LEGEND_ENTRIES) return { series: [...series], drawnKey: (key) => key };
  const kept = series.filter((s) => s.key !== OTHER_KEY).slice(0, MAX_LEGEND_ENTRIES - 1);
  const keptKeys = new Set(kept.map((s) => s.key));
  return { series: [...kept, { key: OTHER_KEY, label: OTHER_LABEL, other: true }], drawnKey: (key) => (keptKeys.has(key) ? key : OTHER_KEY) };
}

/** An id safe inside `url(#…)`, from React's useId. */
export const svgId = (reactId: string) => `tmb-chart-${reactId.replace(/[^\w-]/g, '')}`;

export const patternId = (prefix: string, index: number) => `${prefix}-p${index}`;

/** A share of a total as a whole percent; 0 of nothing is 0. */
export const sharePercent = (value: number, total: number) => (total > 0 ? Math.round((100 * value) / total) : 0);

export const defaultFormat = (value: number) => value.toLocaleString('en-US');
