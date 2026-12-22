// Compare Periods: Period 1, the baseline, and Period 2 picked side by side with a Swap button, then
// one card with each measure for both periods and its change, sortable from its headers, and tokens
// per day of both periods by day number. A change shows an arrow, its signed amount and its word, and
// the two periods differ on the chart by pattern as well as colour, so none is told by colour alone.
import { ArrowDownIcon, ArrowSwitchIcon, ArrowUpIcon, DashIcon, InfoIcon, SyncIcon } from '@primer/octicons-react';
import type { ComparedMeasure, InsightCompare } from '../../api/index.ts';
import { useApi } from '../../api/index.ts';
import { type Column, DataTable, goQuery, useRepoFilter } from '../../shared/index.ts';
import { Box, BoxHeader, Button, ChartCard, ColumnChart, Flash } from '../../ui/index.ts';
import {
  basisWords,
  betterWords,
  changeLook,
  compareRead,
  compareRows,
  dayAligned,
  dayChartLabel,
  daySeries,
  dayTable,
  noDataWords,
  overlapWords,
  PERIOD_1,
  PERIOD_2,
  swapChanges,
  valueWords,
} from './compare.ts';
import { exactCount, shortCount } from './format.ts';
import { SESSION_SCOPE_NOTE } from './mappings.ts';
import { BASELINE_NAMES, type InsightPeriod } from './period.ts';
import { PeriodControl } from './PeriodControl.tsx';
import { browserTzOffset, type InsightScope } from './reads.ts';

/** Period 1 and Period 2's pickers and the Swap button that exchanges them. */
export function ComparePickers({ scope, period1 }: { scope: InsightScope; period1: InsightPeriod }) {
  return (
    <div className="space-y-2" data-compare-pickers="">
      <PickerRow label={PERIOD_1}>
        <PeriodControl period={period1} today={scope.today} names={BASELINE_NAMES} label={PERIOD_1} />
      </PickerRow>
      <PickerRow label={PERIOD_2}>
        <PeriodControl period={scope.period} today={scope.today} label={PERIOD_2} />
      </PickerRow>
      <Button size="small" leadingVisual={ArrowSwitchIcon} onClick={() => goQuery(swapChanges(period1, scope.period))} data-compare-swap="">
        Swap periods
      </Button>
    </div>
  );
}

function PickerRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="w-36 shrink-0 text-sm font-semibold text-fg">{label}</span>
      {children}
    </div>
  );
}

const ARROWS = { up: ArrowUpIcon, down: ArrowDownIcon, flat: DashIcon } as const;
const WORD_TONE: Record<string, string | undefined> = { better: 'tmb-tone-ok', worse: 'tmb-tone-bad' };

export function ChangeCell({ measure }: { measure: ComparedMeasure }) {
  const look = changeLook(measure.change);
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

function ValueCell({ measure, period }: { measure: ComparedMeasure; period: 'period1' | 'period2' }) {
  const { value, basis } = measure[period];
  const exact = value !== null && measure.unit === 'tokens' ? exactCount(value) : undefined;
  return (
    <span className="flex flex-col">
      <span className="tabular-nums text-fg" title={exact}>
        {valueWords(value, measure.unit)}
      </span>
      <span className="text-xs text-fg-muted">on {basisWords(basis, measure.basis)}</span>
    </span>
  );
}

const measureOf = (row: Record<string, unknown>) => row.measureRow as ComparedMeasure;

const COLUMNS: Column[] = [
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
  { key: 'period1', header: 'Period 1', title: PERIOD_1, cell: (r) => <ValueCell measure={measureOf(r)} period="period1" /> },
  { key: 'period2', header: 'Period 2', title: PERIOD_2, cell: (r) => <ValueCell measure={measureOf(r)} period="period2" /> },
  { key: 'change', header: 'Change', title: 'From Period 1 to Period 2', cell: (r) => <ChangeCell measure={measureOf(r)} /> },
];

/** The comparison card and the tokens-per-day chart, over the compare read. */
export function CompareResults({ scope, period1 }: { scope: InsightScope; period1: InsightPeriod }) {
  const { chosen, ready } = useRepoFilter();
  const q = useApi<InsightCompare>(compareRead(period1, scope.period, scope.filters, browserTzOffset(), chosen), { enabled: ready });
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
  const thresholds = `A change is called better or worse only past ${read.thresholds.percent}% of Period 1, or ${read.thresholds.points} percentage point for a rate; within that it is about the same.`;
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
          {(chosen !== null || scope.filters.effort?.length > 0) && <p className="text-xs text-fg-muted">{SESSION_SCOPE_NOTE}</p>}
          <DataTable rows={compareRows(read)} columns={COLUMNS} filter={false} />
          <p className="text-xs text-fg-muted">{thresholds}</p>
        </div>
      </Box>
      <ChartCard
        title="Tokens per day, both periods"
        subtitle="Every token, cache included, on each day of each period, day 1 being its first"
        table={dayTable(read)}
        legend={daySeries(read).map((series) => ({ series }))}
      >
        <ColumnChart label={dayChartLabel(read)} series={daySeries(read)} categories={dayAligned(read)} format={shortCount} tipFormat={exactCount} grouped />
      </ChartCard>
    </div>
  );
}
