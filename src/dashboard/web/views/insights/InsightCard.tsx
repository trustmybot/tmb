// One chart card over one read: the skin's loading state while the read loads, its error with a
// Retry button when it fails, the no-data text naming the period and the filters when they leave
// no rows, and otherwise the chart in a ChartCard with its table, legend and notes: how many rows it rests on, not measured,
// whether conversations are left out, sessions whose days are not recorded, and which filters in force it cannot apply.
import { GraphIcon, SyncIcon, XIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import type { Intent } from '../../api/index.ts';
import { type FilterChoice, queryHref } from '../../shared/index.ts';
import { Blankslate, Button, ChartCard, Flash, HoverHighlight } from '../../ui/index.ts';
import { activeFilterCount, clearFilterChanges, filtersBeyondIntent, filterWords, intentOnly } from './filters.ts';
import { type CardModel, noDataText } from './mappings.ts';
import { type InsightScope, useFilterOptions } from './reads.ts';
import { TooFewLine } from './TooFewLine.tsx';

export interface InsightQuery<T> {
  data?: T;
  error: Error | null;
  refetch: () => unknown;
}

const filtersInForce = (filters: FilterChoice, intents?: readonly Intent[]) => `Filters in force: ${filterWords(filters, intents).join(', ')}.`;

/** The filters in force with each intent by its title, which only the filters' read holds. */
function NamedFilters({ scope, applied }: { scope: InsightScope; applied: FilterChoice }) {
  return <>{filtersInForce(applied, useFilterOptions(scope).data?.intents)}</>;
}

const Note = ({ basis, coverage, note, leftOut, undated, ignored, action }: { basis?: string; coverage?: string; note?: string; leftOut?: string; undated?: string; ignored?: string; action?: ReactNode }) =>
  basis || coverage || note || leftOut || undated || ignored || action ? (
    <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      {basis && <span data-basis="">On {basis}</span>}
      {coverage && <span data-amount-coverage="">{coverage}</span>}
      {note && <span data-not-measured="">{note}</span>}
      {leftOut && <span data-conversations-left-out="">{leftOut}</span>}
      {undated && <span data-undated-sessions="">{undated}</span>}
      {ignored && <span data-filters-ignored="">{ignored}</span>}
      {action}
    </span>
  ) : null;

const CLEAR_FILTERS = 'tmb-control inline-flex h-(--tmb-ctl-h) items-center gap-2 px-3 text-[0.8125rem] text-fg hover:border-(--tmb-line-strong) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

/** A read's failure, with a button that reads again. */
export const ReadError = ({ q }: { q: Pick<InsightQuery<unknown>, 'error' | 'refetch'> }) => (
  <>
    <Flash variant="danger">{q.error?.message}</Flash>
    <Button size="small" leadingVisual={SyncIcon} onClick={() => void q.refetch()}>
      Retry
    </Button>
  </>
);

export function InsightCard<T, M extends CardModel>({
  title,
  subtitle,
  q,
  scope,
  model,
  controls,
  action,
  ignoredFilters,
  footer,
  children,
}: {
  title: string;
  subtitle: string;
  q: InsightQuery<T>;
  scope: InsightScope;
  model: (data: T) => M;
  /** What picks what the card draws, such as a switch between groupings. */
  controls?: ReactNode;
  /** A link shown in the note line, such as to the chart's section on the Insights page. */
  action?: ReactNode;
  /** What the card says while filters are in force that its read cannot apply. */
  ignoredFilters?: { note: string; all: boolean };
  /** What stands under the chart, and under its table. */
  footer?: (model: M) => ReactNode;
  children: (model: M) => ReactNode;
}) {
  // Every state is a ChartCard in one place, so that a card in full screen stays there from one to the next.
  if (q.error) {
    return (
      <ChartCard title={title} subtitle={subtitle} table={null} state="error" note={action}>
        <ReadError q={q} />
      </ChartCard>
    );
  }
  if (q.data === undefined) {
    return (
      <ChartCard title={title} subtitle={subtitle} table={null} state="loading" controls={controls} note={action}>
        <p className="text-fg-muted">Loading…</p>
      </ChartCard>
    );
  }
  const m = model(q.data);
  const shownSubtitle = m.subtitle ?? subtitle;
  const byIntent = intentOnly(scope.filters);
  const ignored = filtersBeyondIntent(scope.filters) ? ignoredFilters?.note : undefined;
  const applied = ignoredFilters?.all ? byIntent : scope.filters;
  const narrowed = activeFilterCount(applied) > 0;
  if (m.empty) {
    const words = [m.basis && `On ${m.basis}.`, m.coverage && `${m.coverage}.`, m.note && `${m.note}.`, m.leftOut].filter(Boolean).join(' ');
    const inForce = narrowed && (activeFilterCount(byIntent) > 0 ? <NamedFilters scope={scope} applied={applied} /> : filtersInForce(applied));
    return (
      <ChartCard title={title} subtitle={shownSubtitle} table={null} state="empty" controls={controls} note={action}>
        <Blankslate
          icon={GraphIcon}
          heading={m.emptyText ?? noDataText(scope.period)}
          description={
            words || inForce || ignored ? (
              <>
                {words} {inForce} {ignored}
              </>
            ) : undefined
          }
          action={
            narrowed && (
              <a data-hover-highlight-host="" href={queryHref(clearFilterChanges())} className={CLEAR_FILTERS}>
                <XIcon size={14} aria-hidden="true" />
                Clear filters
                <HoverHighlight />
              </a>
            )
          }
        />
      </ChartCard>
    );
  }
  return (
    <ChartCard
      title={title}
      subtitle={shownSubtitle}
      table={m.table}
      legend={m.legend}
      controls={controls}
      footer={footer?.(m)}
      note={m.basis || m.coverage || m.note || m.leftOut || m.undated || ignored || action ? <Note basis={m.basis} coverage={m.coverage} note={m.note} leftOut={m.leftOut} undated={m.undated} ignored={ignored} action={action} /> : undefined}
    >
      {children(m)}
      {m.tooFew && <TooFewLine {...m.tooFew} />}
    </ChartCard>
  );
}
