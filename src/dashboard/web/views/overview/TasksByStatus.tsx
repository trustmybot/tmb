import { TasklistIcon } from '@primer/octicons-react';
import type { Summary } from '../../api/index.ts';
import { Badge, statusVariant } from '../../shared/index.ts';
import { Blankslate, Box, BoxHeader, BoxRow, CounterLabel, type LabelVariant, ProgressBar } from '../../ui/index.ts';

const FILL: Record<LabelVariant, string> = {
  default: 'bg-(--bgColor-neutral-emphasis)',
  primary: 'bg-(--bgColor-neutral-emphasis)',
  secondary: 'bg-(--bgColor-neutral-emphasis)',
  accent: 'bg-(--bgColor-accent-emphasis)',
  success: 'bg-(--bgColor-success-emphasis)',
  attention: 'bg-(--bgColor-attention-emphasis)',
  severe: 'bg-(--bgColor-severe-emphasis)',
  danger: 'bg-(--bgColor-danger-emphasis)',
  done: 'bg-(--bgColor-done-emphasis)',
};

export const byCount = (rows: Summary['tasks_by_state']) =>
  [...rows].sort((a, b) => b.count - a.count || a.state.localeCompare(b.state));

export function TasksByStatus({ rows }: { rows: Summary['tasks_by_state'] }) {
  const total = rows.reduce((n, t) => n + t.count, 0);
  return (
    <Box className="min-w-0">
      <BoxHeader className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-fg">Tasks by State</h2>
        <a href="#/tasks" className="text-xs text-accent hover:underline">
          View All Tasks
        </a>
      </BoxHeader>
      {rows.length === 0 ? (
        <Blankslate icon={TasklistIcon} heading="No Tasks Yet" />
      ) : (
        byCount(rows).map((t) => (
          <BoxRow key={t.state} data-state={t.state} className="grid grid-cols-[minmax(0,9rem)_auto_minmax(0,1fr)] items-center gap-3">
            <span className="min-w-0 truncate">
              <Badge value={t.state} />
            </span>
            <CounterLabel>{t.count}</CounterLabel>
            <ProgressBar value={t.count} max={total} label={`${t.count} of ${total} tasks`} fill={FILL[statusVariant(t.state)]} />
          </BoxRow>
        ))
      )}
    </Box>
  );
}
