import { TasklistIcon } from '@primer/octicons-react';
import type { Summary } from '../../api/index.ts';
import { Badge, inRepo, pageHref, statusLook, toneClass, useChosenRepo } from '../../shared/index.ts';
import { Blankslate, Box, BoxHeader, BoxRow, CounterLabel, ProgressBar } from '../../ui/index.ts';

export const byCount = (rows: Summary['tasks_by_state']) =>
  [...rows].sort((a, b) => b.count - a.count || a.state.localeCompare(b.state));

export function TasksByStatus({ rows }: { rows: Summary['tasks_by_state'] }) {
  const total = rows.reduce((n, t) => n + t.count, 0);
  const repo = useChosenRepo();
  return (
    <Box className="min-w-0">
      <BoxHeader className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-fg">Tasks by State</h2>
        <a href={pageHref('tasks')} className="text-xs tmb-link">
          View All Tasks
        </a>
      </BoxHeader>
      {rows.length === 0 ? (
        <Blankslate icon={TasklistIcon} heading={inRepo('No Tasks Yet', repo)} />
      ) : (
        <div className="grid grid-cols-[minmax(0,9rem)_auto_minmax(0,1fr)] gap-x-3">
          {byCount(rows).map((t) => (
            <BoxRow key={t.state} data-state={t.state} className="col-span-full grid grid-cols-subgrid items-center">
              <span className="flex min-w-0 overflow-hidden">
                <Badge value={t.state} />
              </span>
              <span className="flex justify-self-end">
                <CounterLabel>{t.count}</CounterLabel>
              </span>
              <ProgressBar value={t.count} max={total} label={`${t.count} of ${total} tasks`} fill={`${toneClass(statusLook(t.state).tone)} bg-(--tone)`} />
            </BoxRow>
          ))}
        </div>
      )}
    </Box>
  );
}
