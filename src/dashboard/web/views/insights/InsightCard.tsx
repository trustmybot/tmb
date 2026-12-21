// One chart card over one read: the skin's loading state while the read loads, its error with a
// Retry button when it fails, the no-data text when the range has no rows, and otherwise the chart
// in a ChartCard with its table, legend and not-measured note.
import { GraphIcon, SyncIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import type { InsightRange } from '../../api/index.ts';
import { Blankslate, Box, BoxHeader, Button, ChartCard, Flash } from '../../ui/index.ts';
import { type CardModel, noDataText } from './mappings.ts';

export interface InsightQuery<T> {
  data?: T;
  error: Error | null;
  refetch: () => unknown;
}

function StateCard({ title, subtitle, state, action, children }: { title: string; subtitle: string; state: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Box spotlight={false} className="min-w-0" data-chart-card="" data-card-state={state}>
      <BoxHeader>
        <h3 className="text-sm font-semibold text-fg">{title}</h3>
        <p className="truncate text-xs text-fg-muted">{subtitle}</p>
      </BoxHeader>
      <div className="space-y-3 px-4 py-3">
        {children}
        {action && <p className="text-xs text-fg-muted">{action}</p>}
      </div>
    </Box>
  );
}

const Note = ({ note, action }: { note?: string; action?: ReactNode }) =>
  note || action ? (
    <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      {note && <span data-not-measured="">{note}</span>}
      {action}
    </span>
  ) : null;

export function InsightCard<T, M extends CardModel>({
  title,
  subtitle,
  q,
  range,
  model,
  action,
  children,
}: {
  title: string;
  subtitle: string;
  q: InsightQuery<T>;
  range: InsightRange;
  model: (data: T) => M;
  /** A link shown in the note line, such as to the chart's section on the Insights page. */
  action?: ReactNode;
  children: (model: M) => ReactNode;
}) {
  if (q.error) {
    return (
      <StateCard title={title} subtitle={subtitle} state="error" action={action}>
        <Flash variant="danger">{q.error.message}</Flash>
        <Button size="small" leadingVisual={SyncIcon} onClick={() => void q.refetch()}>
          Retry
        </Button>
      </StateCard>
    );
  }
  if (q.data === undefined) {
    return (
      <StateCard title={title} subtitle={subtitle} state="loading" action={action}>
        <p className="text-fg-muted">Loading…</p>
      </StateCard>
    );
  }
  const m = model(q.data);
  const note = <Note note={m.note} action={action} />;
  if (m.empty) {
    return (
      <StateCard title={title} subtitle={subtitle} state="empty" action={action}>
        <Blankslate icon={GraphIcon} heading={noDataText(range)} description={m.note} />
      </StateCard>
    );
  }
  return (
    <ChartCard title={title} subtitle={subtitle} table={m.table} legend={m.legend} note={m.note || action ? note : undefined}>
      {children(m)}
    </ChartCard>
  );
}
