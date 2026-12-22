// The Summary section's tiles: each headline measure's value, what it rests on, its line over the period,
// its change from Period 1, and the card that explains it. The read computes every figure.
import type { InsightSummary, MeasureChange, SummaryValue } from '../../api/index.ts';
import { queryHref } from '../../shared/index.ts';
import type { KpiTileProps, SparklineProps } from '../../ui/index.ts';
import { changeLook, valueWords } from './compare.ts';
import { bucketCell, bucketName, bucketPhrase, durationWords, exactCount, intervalWords, percentWords, plural, shortCount } from './format.ts';
import { type CardModel, NOT_MEASURED, perWords } from './mappings.ts';
import { spanWords } from './period.ts';
import { SECTION_PARAM } from './reads.ts';
import { type InsightCardKey, sectionOfCard, sectionPath } from './sections.ts';

/** The card that explains each measure. */
export const MEASURE_CARD: Record<SummaryValue['key'], InsightCardKey> = {
  firstCheckRate: 'first-checks',
  reopenRate: 'rework-rates',
  closedTasks: 'closed-tasks',
  medianLeadMs: 'lead-time',
  tokensPerClosedIssue: 'issue-tokens',
  outputTokensPerRun: 'output-tokens-per-run',
  waitingOnHuman: 'waiting',
};

const AS_OF_NOW = 'As of now, whatever the period: the record does not hold what waited on earlier days.';

export type SummaryTile = Omit<KpiTileProps, 'change'> & { key: string; change: MeasureChange | null; before?: string };
export type SummaryModel = CardModel & { tiles: SummaryTile[] };

const endWords: Record<SummaryValue['unit'], (value: number) => string> = { rate: percentWords, duration: durationWords, tokens: shortCount, count: exactCount };

/** Only a rate and a median are samples a reader needs an interval of; a count is itself. */
const intervalOf = ({ unit, period }: SummaryValue) => (period.interval === null || unit === 'count' ? undefined : intervalWords(period.interval, endWords[unit]));

const basisOf = (m: SummaryValue, count: number) => plural(count, m.basis.one, m.basis.many);

function sparklineOf(m: SummaryValue, granularity: InsightSummary['granularity']): SparklineProps | undefined {
  const measured = m.series?.filter((point) => point.value !== null) ?? [];
  if (measured.length === 0) return undefined;
  const [first, last] = [measured[0]!, measured.at(-1)!];
  return {
    label: measured.length === 1 ? `${m.name} over time: ${valueWords(last.value, m.unit)} ${bucketPhrase(last, granularity)}, the only one measured.` : `${m.name} over time: ${valueWords(first.value, m.unit)} ${bucketPhrase(first, granularity)}, ${valueWords(last.value, m.unit)} ${bucketPhrase(last, granularity)}.`,
    points: m.series!.map((point) => ({ key: point.from, value: point.value, words: `${bucketName(point)}: ${valueWords(point.value, m.unit)}${m.unit === 'count' ? '' : ` on ${basisOf(m, point.basis)}`}` })),
  };
}

const changeText = (change: MeasureChange) => {
  const { amount, word } = changeLook(change);
  return [amount, word].filter(Boolean).join(' ');
};

export function summaryTiles(read: InsightSummary): SummaryModel {
  const compares = read.baseline !== null;
  const buckets = read.measures.find((m) => m.series !== null)?.series ?? [];
  const tiles = read.measures.map((m): SummaryTile => {
    const { value, basis } = m.period;
    const now = m.series === null;
    return {
      key: m.key,
      title: m.name,
      href: queryHref({ [SECTION_PARAM]: MEASURE_CARD[m.key] }, sectionPath(sectionOfCard(MEASURE_CARD[m.key]).key)),
      value: valueWords(value, m.unit),
      ...(value !== null && m.unit === 'tokens' ? { exact: exactCount(value) } : {}),
      basis: `on ${basisOf(m, basis)}${m.notMeasured > 0 ? `, ${exactCount(m.notMeasured)} not measured` : ''}`,
      ...(!now && basis < read.minSample ? { few: m.basis.few } : {}),
      interval: intervalOf(m),
      sparkline: sparklineOf(m, read.granularity),
      note: now ? AS_OF_NOW : undefined,
      change: m.change,
      before: m.baseline === null ? undefined : `Period 1: ${valueWords(m.baseline.value, m.unit)} on ${basisOf(m, m.baseline.basis)}${m.baseline.basis < read.minSample ? `, ${m.basis.few}` : ''}`,
    };
  });
  return {
    tiles,
    empty: read.measures.every((m) => m.period.basis === 0 && (m.baseline?.basis ?? 0) === 0),
    subtitle: compares ? `Period 2 and its change from Period 1, ${spanWords(read.baseline!.from, read.baseline!.to)}; each line ${perWords(read.granularity)}` : `The period's figures, each with its line ${perWords(read.granularity)}; press a name to see what is behind it`,
    label: tiles.map((t) => `${t.title}: ${t.value}`).join('; '),
    table: {
      columns: ['Measure', 'Value', 'Rests on', 'Not measured', '95% interval', ...(compares ? ['Period 1', 'Period 1 rests on', 'Change'] : []), ...buckets.map(bucketCell)],
      rows: read.measures.map((m, i) => [
        m.name,
        m.period.value !== null && m.unit === 'tokens' ? exactCount(m.period.value) : tiles[i]!.value,
        [basisOf(m, m.period.basis), tiles[i]!.few].filter(Boolean).join(', '),
        m.notMeasured,
        tiles[i]!.interval?.replace('95% interval ', '') ?? '',
        ...(compares ? [m.baseline === null ? '' : valueWords(m.baseline.value, m.unit), m.baseline === null ? '' : basisOf(m, m.baseline.basis), m.change === null ? '' : changeText(m.change)] : []),
        ...buckets.map((_, b) => (m.series === null ? '' : m.series[b]!.value === null ? NOT_MEASURED : valueWords(m.series[b]!.value, m.unit))),
      ]),
    },
  };
}
