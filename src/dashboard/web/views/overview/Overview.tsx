import { PlayIcon } from '@primer/octicons-react';
import type { ActivityRun, AttentionEntry, LiveRun, Row, Summary } from '../../api/index.ts';
import { inRepo, ListRows, pageHref, useChosenRepo } from '../../shared/index.ts';
import { Blankslate, CardColumns, CardPlace } from '../../ui/index.ts';
import { ClosedTasks, SignalsLine } from '../insights/index.ts';
import { runRow, runsAndChecks } from '../runs/index.ts';
import { LiveActivity } from './LiveActivity.tsx';
import { NeedsAttention } from './NeedsAttention.tsx';
import { OpenIssues } from './OpenIssues.tsx';
import { StatRow } from './StatRow.tsx';
import { TasksByStatus } from './TasksByStatus.tsx';

const rowOf = (run: Row) => runRow(run, { isDetailed: true });

type Read<T> = { data?: T; error: Error | null };

export function Overview({ summary, runs, issues, attention, activity }: { summary: Summary; runs: readonly LiveRun[]; issues: Read<Row[]>; attention: Read<AttentionEntry[]>; activity: Read<ActivityRun[]> }) {
  const repo = useChosenRepo();
  return (
    <div className="min-w-0 space-y-6">
      <StatRow summary={summary} runs={runs} />
      <SignalsLine />
      <CardColumns>
        <CardPlace side="left" data-overview-live="" className="max-[861px]:*:col-span-full">
          <NeedsAttention q={attention} />
          <LiveActivity q={activity} runs={runs} />
        </CardPlace>
        <CardPlace side="left">
          <ClosedTasks />
          <OpenIssues q={issues} />
        </CardPlace>
        <CardPlace side="right">
          <TasksByStatus rows={summary.tasks_by_state} />
        </CardPlace>
      </CardColumns>
      <section className="min-w-0 space-y-3">
        <div className="flex items-center justify-between gap-2 border-b border-(--borderColor-muted) pb-2">
          <h2 className="text-xl font-normal text-fg">Recent Agent Runs</h2>
          <a href={pageHref('runs')} className="text-sm tmb-link">
            View All Runs
          </a>
        </div>
        <ListRows pinned={[]} listed={runsAndChecks(summary.recent_runs, [])} rowOf={rowOf} empty={<Blankslate icon={PlayIcon} heading={inRepo('No Runs Yet', repo)} />} />
      </section>
    </div>
  );
}
