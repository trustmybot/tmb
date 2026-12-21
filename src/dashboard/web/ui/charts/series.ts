// A chart series' identity: a fill pattern and a word, never a colour alone. Ordinary series step
// down the teal and end on the neutral grey; a status series takes its status's tone, icon and word,
// which the caller passes in from the dashboard's one status map.
import type { ComponentType } from 'react';

export const SERIES_PATTERNS = ['solid', 'hatch', 'dots', 'outline'] as const;
export type SeriesPattern = (typeof SERIES_PATTERNS)[number];

export const CHART_TONES = ['ok', 'run', 'bad', 'warn', 'neutral'] as const;
export type ChartTone = (typeof CHART_TONES)[number];

export const ORDINARY_COLOURS = ['var(--tmb-chart-series-0)', 'var(--tmb-chart-series-1)', 'var(--tmb-chart-series-2)', 'var(--tmb-chart-series-3)'] as const;
export const OTHER_COLOUR = 'var(--tmb-chart-other)';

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

/** The look of the series at `index` in its chart: the pattern steps with the index, so two series of one chart never share both pattern and colour. */
export function seriesLook(series: Series, index: number): SeriesLook {
  const pattern = SERIES_PATTERNS[index % SERIES_PATTERNS.length]!;
  if (series.kind === 'status') {
    return { key: series.key, label: series.word, pattern, colour: `var(--tone-${series.tone})`, tone: series.tone, icon: series.icon };
  }
  const colour = series.other ? OTHER_COLOUR : ORDINARY_COLOURS[index % ORDINARY_COLOURS.length]!;
  return { key: series.key, label: series.label, pattern, colour };
}

export const seriesLooks = (series: readonly Series[]) => series.map(seriesLook);

/** An id safe inside `url(#…)`, from React's useId. */
export const svgId = (reactId: string) => `tmb-chart-${reactId.replace(/[^\w-]/g, '')}`;

export const patternId = (prefix: string, index: number) => `${prefix}-p${index}`;

/** A share of a total as a whole percent; 0 of nothing is 0. */
export const sharePercent = (value: number, total: number) => (total > 0 ? Math.round((100 * value) / total) : 0);

export const defaultFormat = (value: number) => value.toLocaleString('en-US');
