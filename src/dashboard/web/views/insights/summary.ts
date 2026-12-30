// The Summary section's tiles: each headline measure's value, what it rests on, its line over the period,
// its value in every other period compared with each change from Period 1, and the card that explains it. The read computes every figure.
import type { InsightSummary, IntervalValue, MeasureChange, SummaryValue, UsageAmount } from '../../api/index.ts';
import { queryHref } from '../../shared/index.ts';
import type { KpiTileProps, SparklineProps } from '../../ui/index.ts';
import { changeText, periodLabel, valueWords, withPeriodColours } from './compare.ts';
import { bucketCell, bucketName, bucketPhrase, durationWords, exactCount, intervalWords, percentWords, plural, shortCount, NOT_MEASURED } from './format.ts';
import { DEFAULT_MEASURE, markedFigure, medianAmountTip, medianTokensTip, sourcedCoverage, type UsageMeasure } from './measure.ts';
import { type CardModel, perWords } from './mappings.ts';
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

/** The title of the card of what waits, and the page's words for the measure, whose name in the read speaks of the reader as somebody else. */
export const WAITING_ON_YOU = 'Waiting on you';

const AS_OF_NOW = 'As of now, whatever the period: the record does not hold what waited on earlier days.';

/** `before` is Period 1's value in words, and `later` those of Periods 3 and on, by place, each with its change from Period 1. */
export type SummaryTile = Omit<KpiTileProps, 'change'> & { key: string; change: MeasureChange | null; before?: string; later: Array<{ place: number; words: string; change: MeasureChange }> };
export type SummaryModel = CardModel & { tiles: SummaryTile[] };

/** A headline measure in the unit it is drawn in; an amount's values each say what they cover. */
type Tallied = { tally?: UsageAmount };
type Shown = Omit<SummaryValue, 'period' | 'series' | 'baseline' | 'later' | 'amount' | 'inAmount'> & { period: IntervalValue & Tallied; series: Array<NonNullable<SummaryValue['series']>[number] & Tallied> | null; baseline: (IntervalValue & Tallied) | null; later: Array<IntervalValue & Tallied & { change: MeasureChange }> };

const amountOf = (m: SummaryValue): Shown | null => (m.amount === null ? null : { ...m, ...m.inAmount!, ...m.amount, unit: 'amount' });

const endWords: Record<Exclude<SummaryValue['unit'], 'amount'>, (value: number) => string> = { rate: percentWords, duration: durationWords, tokens: shortCount, count: exactCount };

/** Only a rate and a median are samples a reader needs an interval of; a count is itself. */
const intervalOf = ({ unit, period }: Shown) => (period.interval === null || unit === 'count' ? undefined : intervalWords(period.interval, unit === 'amount' ? (value) => valueWords(value, unit, period.tally) : endWords[unit]));

const basisOf = (m: Shown, count: number) => plural(count, m.basis.one, m.basis.many);
/** A value in words; one with rows to rest on and yet no value was never measured, which is not a period with no data. */
const figureWords = ({ value, basis, tally }: Pick<IntervalValue, 'value' | 'basis'> & Tallied, unit: SummaryValue['unit']) => (value === null && basis > 0 && tally === undefined ? 'Not measured' : valueWords(value, unit, tally));
const coveredWords = ({ tally }: Tallied) => (tally === undefined ? '' : `, ${sourcedCoverage(tally)}`);

function sparklineOf(m: Shown, otherOf: (pointIndex: number) => string, granularity: InsightSummary['granularity']): SparklineProps | undefined {
  const measured = m.series?.filter((point) => point.value !== null) ?? [];
  if (measured.length === 0) return undefined;
  const [first, last] = [measured[0]!, measured.at(-1)!];
  return {
    label: measured.length === 1 ? `${m.name} over time: ${valueWords(last.value, m.unit, last.tally)} ${bucketPhrase(last, granularity)}, the only one measured.` : `${m.name} over time: ${valueWords(first.value, m.unit, first.tally)} ${bucketPhrase(first, granularity)}, ${valueWords(last.value, m.unit, last.tally)} ${bucketPhrase(last, granularity)}.`,
    points: m.series!.map((point, i) => ({ key: point.from, value: point.value, words: `${bucketName(point)}: ${valueWords(point.value, m.unit, point.tally)}${m.unit === 'count' ? '' : ` on ${basisOf(m, point.basis)}`}${coveredWords(point)}${otherOf(i)}` })),
  };
}

/** The place of the first period after Period 2. */
const FIRST_LATER = 2;

/** What a usage measure's tooltip adds of the measure not drawn, over `at`, the period or one point of its line. */
function otherWords(m: SummaryValue, drawn: UsageMeasure, at: (of: { period: IntervalValue; series: Array<{ value: number | null }> | null }) => { value: number | null } & Tallied): string {
  if (m.amount === null) return '';
  if (drawn === 'amount') return `, ${medianTokensTip(at(m).value)}`;
  const { value, tally } = at(m.amount);
  return `, ${medianAmountTip({ median: value, tally: tally! })}`;
}

export function summaryTiles(served: InsightSummary, measure: UsageMeasure = DEFAULT_MEASURE): SummaryModel {
  const read = { ...served, measures: served.measures.map((m) => (m.key === 'waitingOnHuman' ? { ...m, name: WAITING_ON_YOU } : m)) };
  const compares = read.baseline !== null;
  const later = read.later.map((_, i) => periodLabel(i + FIRST_LATER));
  const comparedWords = (m: Shown, place: number, held: IntervalValue & Tallied) => `${periodLabel(place)}: ${figureWords(held, m.unit)} on ${basisOf(m, held.basis)}${coveredWords(held)}${held.basis < read.minSample ? `, ${m.basis.few}` : ''}`;
  const buckets = read.measures.find((m) => m.series !== null)?.series ?? [];
  const tiles = read.measures.map((held): SummaryTile => {
    const m: Shown = (measure === 'amount' && amountOf(held)) || held;
    const { value, basis } = m.period;
    const now = m.series === null;
    return {
      key: m.key,
      title: m.name,
      href: queryHref({ [SECTION_PARAM]: MEASURE_CARD[m.key] }, sectionPath(sectionOfCard(MEASURE_CARD[m.key]).key)),
      value: m.period.tally !== undefined && value !== null ? markedFigure(value, m.period.tally) : figureWords(m.period, m.unit),
      ...(held.amount !== null ? { exact: `${value === null ? valueWords(value, m.unit, m.period.tally) : m.unit === 'tokens' ? `${exactCount(value)} output tokens` : valueWords(value, m.unit, m.period.tally)}${otherWords(held, measure, (of) => of.period)}` } : {}),
      basis: m.key === 'outputTokensPerRun' && m.period.tally ? sourcedCoverage(m.period.tally) : `on ${basisOf(m, basis)}${m.unit === 'amount' ? coveredWords(m.period) : m.notMeasured > 0 ? `, ${exactCount(m.notMeasured)} not measured` : ''}`,
      ...(!now && basis < read.minSample ? { few: m.basis.few } : {}),
      interval: intervalOf(m),
      sparkline: sparklineOf(m, (i) => otherWords(held, measure, (of) => of.series![i]!), read.granularity),
      note: now ? AS_OF_NOW : undefined,
      change: m.change,
      before: m.baseline === null ? undefined : comparedWords(m, 0, m.baseline),
      later: m.later.map((held, i) => ({ place: i + FIRST_LATER, words: comparedWords(m, i + FIRST_LATER, held), change: held.change })),
    };
  });
  const laterCells = (m: Shown, i: number) => {
    const held = m.later[i];
    return held === undefined ? ['', '', ''] : [figureWords(held, m.unit), `${basisOf(m, held.basis)}${coveredWords(held)}`, changeText(held.change, i + FIRST_LATER)];
  };
  return {
    tiles,
    empty: read.measures.every((m) => m.period.basis === 0 && (m.baseline?.basis ?? 0) === 0 && m.later.every((held) => held.basis === 0)),
    subtitle: compares ? `${later.length === 0 ? 'Period 2 and its change' : `Period 2, then ${later.join(', ')}, each with its change`} from Period 1, ${spanWords(read.baseline!.from, read.baseline!.to)}; each line ${perWords(read.granularity)}` : `The period's figures, each with its line ${perWords(read.granularity)}; press a name to see what is behind it`,
    label: tiles.map((t) => `${t.title}: ${t.value}`).join('; '),
    table: withPeriodColours({
      columns: ['Measure', 'Value', 'Rests on', 'Not measured', '95% interval', ...(compares ? ['Period 1', 'Period 1 rests on', later.length === 0 ? 'Change' : 'Period 2 change', ...later.flatMap((name) => [name, `${name} rests on`, `${name} change`])] : []), ...buckets.map(bucketCell)],
      rows: read.measures.flatMap((held): Shown[] => [held, ...[amountOf(held)].filter((shown) => shown !== null)]).map((m) => [
        m.name,
        m.period.value !== null && m.unit === 'tokens' ? exactCount(m.period.value) : figureWords(m.period, m.unit),
        [`${basisOf(m, m.period.basis)}${coveredWords(m.period)}`, m.series !== null && m.period.basis < read.minSample ? m.basis.few : undefined].filter(Boolean).join(', '),
        m.notMeasured,
        intervalOf(m)?.replace('95% interval ', '') ?? '',
        ...(compares ? [m.baseline === null ? '' : figureWords(m.baseline, m.unit), m.baseline === null ? '' : `${basisOf(m, m.baseline.basis)}${coveredWords(m.baseline)}`, m.change === null ? '' : changeText(m.change), ...later.flatMap((_, i) => laterCells(m, i))] : []),
        ...buckets.map((_, b) => (m.series === null ? '' : m.series[b]!.value === null ? (m.unit === 'amount' ? valueWords(null, m.unit, m.series[b]!.tally) : NOT_MEASURED) : valueWords(m.series[b]!.value, m.unit, m.series[b]!.tally))),
      ]),
    }),
  };
}
