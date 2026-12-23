// Compare Periods' results: one card with each measure for both periods and its change, sortable from its headers, and output
// tokens, or the amount, of both periods by day or week number. A change shows an arrow, its signed amount and its word, and
// the two periods differ on the chart by pattern as well as colour, so none is told by colour alone.
import { ArrowDownIcon, ArrowUpIcon, DashIcon, InfoIcon, SyncIcon } from '@primer/octicons-react';
import type { ComparedMeasure, InsightCompare, MeasureChange } from '../../api/index.ts';
import { useApi } from '../../api/index.ts';
import { type Column, DataTable, useRepoFilter } from '../../shared/index.ts';
import { Box, BoxHeader, Button, ColumnChart, Flash } from '../../ui/index.ts';
import {
  betterWords,
  changeLook,
  compareRead,
  compareRows,
  noDataWords,
  notMeasuredWords,
  overlapWords,
  PERIOD_1,
  PERIOD_2,
  periodsChart,
  tooFewWords,
  valueBasis,
  valueTip,
  valueWords,
} from './compare.ts';
import { durationWords, percentileBasis } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { byMeasure } from './measure.ts';
import { sessionsLeftOutWords } from './filters.ts';
import type { InsightPeriod } from './period.ts';
import { browserTzOffset, type InsightScope } from './reads.ts';

const ARROWS = { up: ArrowUpIcon, down: ArrowDownIcon, flat: DashIcon } as const;
const WORD_TONE: Record<string, string | undefined> = { better: 'tmb-tone-ok', worse: 'tmb-tone-bad' };

/** A change in words: an arrow or, for one not called, an information icon, its signed amount, its word, and what else there is to say. */
export function ChangeWords({ change, detail }: { change: MeasureChange; detail?: string | null }) {
  const look = changeLook(change);
  const Arrow = look.arrow === 'none' ? InfoIcon : ARROWS[look.arrow];
  const tone = WORD_TONE[look.word];
  return (
    <span className={`inline-flex items-center gap-1.5 tabular-nums ${tone ?? ''}`} data-change={look.word}>
      <Arrow size={14} aria-hidden="true" className={tone ? 'shrink-0 text-(--tone-text)' : 'shrink-0 text-fg-muted'} />
      {look.amount && <span className="text-fg">{look.amount}</span>}
      <span className={tone ? 'text-(--tone-text)' : 'text-fg-muted'}>
        {look.word}
        {detail && <span className="block text-xs text-fg-muted">{detail}</span>}
      </span>
    </span>
  );
}

export const ChangeCell = ({ measure }: { measure: ComparedMeasure }) => <ChangeWords change={measure.change} detail={tooFewWords(measure)} />;

export function ValueCell({ measure, period, minSample, tip }: { measure: ComparedMeasure; period: 'period1' | 'period2'; minSample: number; tip?: string }) {
  const { value, p90, tally } = measure[period];
  const basis = valueBasis(measure[period], measure.basis, minSample);
  return (
    <span className="flex flex-col">
      <span className="tabular-nums text-fg" title={tip}>
        {valueWords(value, measure.unit, tally)}
      </span>
      {p90 !== undefined && p90 !== null && <span className="text-xs text-fg-muted tabular-nums">p90 {durationWords(p90)}</span>}
      <span className="text-xs text-fg-muted">{tally ? '' : 'on '}{p90 === undefined || value === null ? basis : percentileBasis(basis, measure.basis.few, { name: '90th', value: p90, count: measure[period].basis, minSample })}</span>
    </span>
  );
}

const measureOf = (row: Record<string, unknown>) => row.measureRow as ComparedMeasure;

const columnsOf = (read: InsightCompare): Column[] => [
  {
    key: 'measure',
    header: 'Measure',
    sortValue: (r) => r.order,
    cell: (r) => (
      <span className="flex flex-col">
        <span className="text-fg">{measureOf(r).name}</span>
        <span className="text-xs text-fg-muted">{betterWords(measureOf(r))}</span>
      </span>
    ),
  },
  { key: 'period1', header: 'Period 1', title: PERIOD_1, cell: (r) => <ValueCell measure={measureOf(r)} period="period1" minSample={read.minSample} tip={valueTip(read, measureOf(r), 'period1')} /> },
  { key: 'period2', header: 'Period 2', title: PERIOD_2, cell: (r) => <ValueCell measure={measureOf(r)} period="period2" minSample={read.minSample} tip={valueTip(read, measureOf(r), 'period2')} /> },
  { key: 'change', header: 'Change', title: 'From Period 1 to Period 2', cell: (r) => <ChangeCell measure={measureOf(r)} /> },
];

/** The comparison card and the output tokens chart, over the compare read. */
export function CompareResults({ scope, period1 }: { scope: InsightScope; period1: InsightPeriod }) {
  const { chosen, ready } = useRepoFilter();
  const q = useApi<InsightCompare>(compareRead(period1, scope.period, scope.filters, browserTzOffset(), chosen, scope.by), { enabled: ready });
  if (q.error) {
    return (
      <Box spotlight={false} data-compare="" data-card-state="error">
        <div className="space-y-3 px-4 py-3">
          <Flash variant="danger">{q.error.message}</Flash>
          <Button size="small" leadingVisual={SyncIcon} onClick={() => void q.refetch()}>
            Retry
          </Button>
        </div>
      </Box>
    );
  }
  if (q.data === undefined) {
    return (
      <Box spotlight={false} data-compare="" data-card-state="loading">
        <p className="px-4 py-3 text-fg-muted">Loading…</p>
      </Box>
    );
  }
  const read = q.data;
  const overlap = overlapWords(read);
  const thresholds = `A change is called better or worse only past ${read.thresholds.percent}% of Period 1, or ${read.thresholds.points} percentage point for a rate; within that it is about the same. ${byMeasure(scope.measure, { tokens: 'More or fewer tokens', amount: 'A larger or smaller amount' })} is neither better nor worse. Only a clear change is called at all: with fewer than ${read.minSample} rows behind either value, or where the two values' 95% intervals overlap, there is no clear difference.`;
  const notMeasured = notMeasuredWords(read);
  const leftOut = sessionsLeftOutWords(read.sessionsLeftOut);
  return (
    <div className="space-y-6" data-compare="">
      <Box spotlight={false} className="min-w-0">
        <BoxHeader>
          <h3 className="text-sm font-semibold text-fg">Compare Periods</h3>
          <p className="text-xs text-fg-muted">Each measure in {PERIOD_1} and {PERIOD_2}, and its change from Period 1</p>
        </BoxHeader>
        <div className="space-y-3 px-4 py-3">
          {overlap && (
            <p className="flex items-center gap-1.5 text-sm text-fg" data-compare-overlap="">
              <InfoIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
              {overlap}
            </p>
          )}
          {noDataWords(read).map((line) => (
            <p key={line} className="flex items-center gap-1.5 text-sm text-fg" data-compare-no-data="">
              <InfoIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
              {line}
            </p>
          ))}
          <DataTable rows={compareRows(read, scope.measure)} columns={columnsOf(read)} filter={false} />
          <p className="text-xs text-fg-muted">{thresholds}</p>
          {notMeasured && (
            <p className="text-xs text-fg-muted" data-not-measured="">
              {notMeasured}
            </p>
          )}
          {leftOut && (
            <p className="text-xs text-fg-muted" data-sessions-left-out="">
              {leftOut}
            </p>
          )}
        </div>
      </Box>
      <InsightCard title={byMeasure(scope.measure, { tokens: 'Output tokens, both periods', amount: 'Amount, both periods' })} subtitle="" q={q} scope={scope} model={(data) => periodsChart(data, scope.measure)}>
        {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} format={m.view.format} tipFormat={m.view.exact} grouped />}
      </InsightCard>
    </div>
  );
}
