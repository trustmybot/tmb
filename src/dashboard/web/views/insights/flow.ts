// The Flow section's charts of issues and runs: today's issues by status, a milestone's burn-up, the
// issues closed each day and the runs by weekday and hour. The read computes every count and step;
// these only pick and name.
import type { InsightFlow } from '../../api/index.ts';
import type { Choice, LineChartProps, LinePoint, StackedSegment } from '../../ui/index.ts';
import { bucketCell, bucketName, exactCount, GRANULARITY_NAME, measuredWords, plural, TOO_FEW, NOT_MEASURED } from './format.ts';
import { bucketColumn, type CardModel, joined, statusSeries } from './mappings.ts';
import { type InsightPeriod, periodPhrase } from './period.ts';

const ISSUES = { one: 'issue', many: 'issues', few: TOO_FEW };
const NO_STATUS = 'no status';

const total = (counts: readonly number[]) => counts.reduce((sum, n) => sum + n, 0);

/** The issues as they stand now, the open ones by status where the record holds one. */
export function statusToday(read: InsightFlow): CardModel & { segments: StackedSegment[]; remarks: string[] } {
  const now = read.statusToday;
  const segments: StackedSegment[] = now.held
    ? now.statuses.map(({ status, slot, count }) => ({ series: status === null ? { key: 'none', label: NO_STATUS, other: true } : statusSeries(status, slot), value: count }))
    : [{ series: statusSeries('open', 0), value: now.open }, { series: statusSeries('closed', 1), value: now.closed }];
  const issues = total(segments.map((s) => s.value));
  const nameOf = ({ series }: StackedSegment) => ('word' in series ? series.word : series.label);
  const noun = now.held ? 'open issue' : 'issue';
  return {
    segments,
    remarks: now.held ? [] : ['This record holds no issue status yet, so the bar shows only which issues are open and which are closed.'],
    empty: issues === 0,
    emptyText: now.held ? 'No issue is open now' : 'The record holds no issue',
    label: `${plural(issues, noun)} now: ${segments.map((s) => `${nameOf(s)} ${exactCount(s.value)}`).join(', ')}.`,
    table: { columns: ['Status', 'Issues'], rows: segments.map((s) => [nameOf(s), s.value]) },
    basis: measuredWords(issues, { one: noun, many: `${noun}s`, few: TOO_FEW }, read.minSample),
  };
}

type Milestones = InsightFlow['burnUp']['milestones'];

/** Each milestone to pick, with what tells two of one name apart. */
export const milestoneChoices = (milestones: Milestones): Choice[] =>
  milestones.map((m) => ({ value: m.id, name: m.title, hint: [m.repo, m.state === 'open' ? undefined : m.state, `${exactCount(m.open)} open, ${exactCount(m.closed)} closed`].filter(Boolean).join(' · ') }));

const COUNT_STEPS = [1, 2, 5].flatMap((n) => [1, 10, 100, 1000, 10_000].map((size) => n * size)).sort((a, b) => a - b);

/** The chosen milestone's closed issues over time against all it holds. */
export function burnUp(read: InsightFlow, period: InsightPeriod): CardModel & { points: LinePoint[]; total: NonNullable<LineChartProps['against']>; steps: number[]; remarks: string[] } {
  const { milestones, chosen, buckets, notMeasured } = read.burnUp;
  const title = milestones.find((m) => m.id === chosen)?.title;
  const held = buckets.filter((b) => b.total !== null);
  const last = held.at(-1);
  const issues = last?.total ?? 0;
  const before = buckets.length - held.length;
  const states = (b: (typeof buckets)[number]) => `${exactCount(b.closed!)} of ${plural(b.total!, 'issue')} closed`;
  return {
    points: buckets.map((b) => ({ key: b.from, label: bucketName(b), short: bucketColumn(b).axis.text, value: b.closed, interval: null, counts: [], few: false, words: b.total === null ? NOT_MEASURED : `${bucketName(b)}: ${states(b)}` })),
    total: { name: 'all issues of the milestone', values: buckets.map((b) => b.total) },
    steps: COUNT_STEPS,
    remarks: title === undefined ? [] : [`${title}: the issues it holds today, over the whole chart. The record keeps no history of a milestone's issues, so one moved in or out later counts as if it always stood where it does now.`],
    empty: issues === 0,
    emptyText: title === undefined ? 'The record holds no milestone' : `${title} has no measured issue ${periodPhrase(period)}`,
    label: last === undefined || title === undefined ? 'No burn-up' : `${title}: ${states(last)} at the end of the period.`,
    table: { columns: [GRANULARITY_NAME[read.granularity], 'Closed', 'All issues'], rows: buckets.map((b) => [bucketCell(b), b.closed ?? NOT_MEASURED, b.total ?? NOT_MEASURED]) },
    basis: measuredWords(issues, ISSUES, read.minSample),
    note: joined(before > 0 ? `${plural(before, read.granularity)} before the record held issues not measured` : undefined, notMeasured > 0 ? `${plural(notMeasured, 'issue')} recorded as closed already not measured` : undefined),
  };
}
