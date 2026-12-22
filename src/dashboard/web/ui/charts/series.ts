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
  /** How many times its usual size the pattern is drawn, over 1 only past the last pattern. */
  scale: number;
  colour: string;
  tone?: ChartTone;
  icon?: StatusIcon;
}

/** The patterns that look different when drawn larger: a solid fill and an outline do not. */
const SCALING_PATTERNS = SERIES_PATTERNS.filter((pattern) => pattern !== 'solid' && pattern !== 'outline');

/** The fill of the series at `index`: each pattern once, then the scaling ones again at twice their size, three times, and so on, so no two series share a fill. */
function seriesFill(index: number): Pick<SeriesLook, 'pattern' | 'scale'> {
  if (index < SERIES_PATTERNS.length) return { pattern: SERIES_PATTERNS[index]!, scale: 1 };
  const past = index - SERIES_PATTERNS.length;
  return { pattern: SCALING_PATTERNS[past % SCALING_PATTERNS.length]!, scale: 2 + Math.floor(past / SCALING_PATTERNS.length) };
}

/** The look of the series at `index` in its chart: a fill no other series of the chart has, a status series too. */
export function seriesLook(series: Series, index: number): SeriesLook {
  const fill = seriesFill(index);
  if (series.kind === 'status') {
    return { key: series.key, label: series.word, ...fill, colour: `var(--tone-${series.tone})`, tone: series.tone, icon: series.icon };
  }
  const colour = series.other ? OTHER_COLOUR : ORDINARY_COLOURS[index % ORDINARY_COLOURS.length]!;
  return { key: series.key, label: series.label, ...fill, colour };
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
