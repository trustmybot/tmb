// Compare Periods' results: one card with each measure for every period and its change from Period 1, sortable from its headers,
// and output tokens, or the amount, of every period by day or week number. A change shows an arrow, its signed amount and its
// word, and the periods are named on the chart as well as coloured, so none is told by colour alone.
import { ArrowDownIcon, ArrowUpIcon, DashIcon, InfoIcon, SyncIcon } from '@primer/octicons-react';
import type { ComparedMeasure, InsightCompare, MeasureChange } from '../../api/index.ts';
import { useApi } from '../../api/index.ts';
import { type ColumnOf, DataTable, useRepoFilter } from '../../shared/index.ts';
import { browserTzOffset, Box, BoxHeader, Button, ColumnChart, Flash, periodColour } from '../../ui/index.ts';
import {
  betterWords,
  changeLook,
  compareRead,
  type CompareRow,
  compareRows,
  NO_CLEAR_DIFFERENCE,
  noDataWords,
  notMeasuredWords,
  overlapWords,
  periodKey,
  periodLabel,
  periodsChart,
  periodTitle,
  unboundReviewWords,
  valueBasis,
  valueTip,
  valueWords,
} from './compare.ts';
import { durationWords, percentileBasis, TOO_FEW } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { byMeasure, markedFigure } from './measure.ts';
import { filtersBeyondIntent, IGNORED_FILTERS, conversationsLeftOutWords } from './filters.ts';
import type { InsightScope } from './reads.ts';

const ARROWS = { up: ArrowUpIcon, down: ArrowDownIcon, flat: DashIcon } as const;
const WORD_TONE: Record<string, string | undefined> = { better: 'tmb-tone-ok', worse: 'tmb-tone-bad' };

/** A change in words: an arrow or, for one not called, an information icon, its signed amount and its word; `place` is that of the period it leads to. */
export function ChangeWords({ change, place }: { change: MeasureChange; place?: number }) {
  const look = changeLook(change, place);
  const Arrow = look.arrow === 'none' ? InfoIcon : ARROWS[look.arrow];
  const tone = WORD_TONE[look.word];
  return (
    <span className={`inline-flex items-center gap-1.5 tabular-nums ${tone ?? ''}`} data-change={look.word}>
      <Arrow size={14} aria-hidden="true" className={tone ? 'shrink-0 text-(--tone-text)' : 'shrink-0 text-fg-muted'} />
      {look.amount && <span className="text-fg">{look.amount}</span>}
      <span className={tone ? 'text-(--tone-text)' : 'text-fg-muted'}>{look.word}</span>
    </span>
  );
}

export function ChangeCell({ measure, place }: { measure: ComparedMeasure; place: number }) {
  const { change } = measure.periods[place]!;
  return change && <ChangeWords change={change} place={place} />;
}

export function ValueCell({ measure, place, minSample, tip }: { measure: ComparedMeasure; place: number; minSample: number; tip?: string }) {
  const held = measure.periods[place]!;
  const { value, p90, tally } = held;
  const basis = valueBasis(held, measure.basis, minSample);
  return (
    <span className="flex flex-col">
      <span className="tabular-nums text-fg" title={tip}>
        {tally !== undefined && value !== null ? markedFigure(value, tally) : valueWords(value, measure.unit, tally)}
      </span>
      {p90 !== undefined && p90 !== null && <span className="text-xs text-fg-muted tabular-nums">p90 {durationWords(p90)}</span>}
      <span className="text-xs text-fg-muted">{tally ? '' : 'on '}{p90 === undefined || value === null ? basis : percentileBasis(basis, measure.basis.few, { name: '90th', value: p90, count: held.basis, minSample })}</span>
    </span>
  );
}

const measureOf = (row: Record<string, unknown>) => row.measureRow as ComparedMeasure;

/** Each period's text wraps from three periods on, so that six fit the card at a common desktop width. */
const periodCell = (periods: number) => `ml-auto flex flex-col gap-1 ${periods > 3 ? 'w-40 whitespace-normal' : periods === 3 ? 'w-72 whitespace-normal' : ''}`;

/** Two periods have their change in a column of its own, which sorts; more have each change under its period's value, so that the table keeps to its card. */
export const columnsOf = (read: InsightCompare): ColumnOf<CompareRow>[] => [
  {
    key: 'measure',
    header: 'Measure',
    sortValue: (r) => r.order as number,
    cell: (r) => (
      <span className="flex flex-col">
        <span className="text-fg">{measureOf(r).name}</span>
        <span className="text-xs text-fg-muted">{betterWords(measureOf(r))}</span>
      </span>
    ),
  },
  ...read.periods.map((_, place): ColumnOf<CompareRow> => ({
    key: periodKey(place),
    header: periodLabel(place),
    title: periodTitle(place),
    colour: periodColour(place),
    align: 'end',
    cell: (r) => (
      <span className={periodCell(read.periods.length)}>
        <ValueCell measure={measureOf(r)} place={place} minSample={read.minSample} tip={valueTip(read, measureOf(r), place)} />
        {read.periods.length > 2 && <ChangeCell measure={measureOf(r)} place={place} />}
      </span>
    ),
  })),
  ...(read.periods.length > 2 ? [] : [{ key: 'change', header: 'Change', title: 'From Period 1 to Period 2', cell: (r) => <ChangeCell measure={measureOf(r)} place={1} /> } satisfies ColumnOf<CompareRow>]),
];

/** The comparison card and the output tokens chart, over the compare read. */
export function CompareResults({ scope }: { scope: InsightScope }) {
  const { chosen, ready } = useRepoFilter();
  const q = useApi<InsightCompare>(compareRead(scope.compared, scope.filters, browserTzOffset(), chosen), { enabled: ready });
  if (q.error) {
    return (
      <Box hoverHighlight={false} data-compare="" data-card-state="error">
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
      <Box hoverHighlight={false} data-compare="" data-card-state="loading">
        <p className="px-4 py-3 text-fg-muted">Loading…</p>
      </Box>
    );
  }
  const read = q.data;
  const allPeriods = read.periods.length === 2 ? 'both periods' : `all ${read.periods.length} periods`;
  const overlap = overlapWords(read);
  const thresholds = `A change is called better or worse only past ${read.thresholds.percent}% of Period 1, or ${read.thresholds.points} percentage point for a rate; within that it is about the same. ${byMeasure(scope.measure, { tokens: 'More or fewer tokens', amount: 'A larger or smaller amount' })} is neither better nor worse. Only a clear change is called at all: with fewer than ${read.minSample} rows behind either value there are ${TOO_FEW}, and where the two values' 95% intervals overlap there is ${NO_CLEAR_DIFFERENCE}.`;
  const notMeasured = notMeasuredWords(read);
  const unboundReviews = unboundReviewWords(read);
  const leftOut = conversationsLeftOutWords(read.conversationsLeftOut);
  return (
    <div className="min-w-0 space-y-6" data-compare="">
      <Box hoverHighlight={false} className="min-w-0">
        <BoxHeader>
          <h3 className="text-sm font-semibold text-fg">Compare Periods</h3>
          <p className="text-xs text-fg-muted">Each measure in every period, and its change from {periodTitle(0)}</p>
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
          {unboundReviews && (
            <p className="text-xs text-fg-muted" data-reviews-left-out="">
              {unboundReviews}
            </p>
          )}
          {leftOut && (
            <p className="text-xs text-fg-muted" data-conversations-left-out="">
              {leftOut}
            </p>
          )}
          {filtersBeyondIntent(scope.filters) && (
            <p className="text-xs text-fg-muted" data-filters-ignored="">
              {IGNORED_FILTERS.compare.note}
            </p>
          )}
        </div>
      </Box>
      <InsightCard title={byMeasure(scope.measure, { tokens: `Output tokens, ${allPeriods}`, amount: `Amount, ${allPeriods}` })} subtitle="" q={q} scope={scope} model={(data) => periodsChart(data, scope.measure)}>
        {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} format={m.view.format} tipFormat={m.view.exact} grouped fractionalTicks={m.view.measure === 'amount'} />}
      </InsightCard>
    </div>
  );
}
