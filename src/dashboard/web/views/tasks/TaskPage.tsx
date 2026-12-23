import { GitBranchIcon, IssueOpenedIcon } from '@primer/octicons-react';
import type { TaskAmountTotal, TaskDetail } from '../../api/index.ts';
import { Badge, BranchReviewTotals, hasRuns, hrefFor, TaskAmount, TaskTokens } from '../../shared/index.ts';
import { TaskSidebar } from './TaskSidebar.tsx';
import { FixesRemoteChecks } from './RemoteChecks.tsx';
import { SpecSection } from './sections.tsx';
import { TimelineSection } from './TimelineSection.tsx';

export function TaskPage({ detail }: { detail: TaskDetail }) {
  const { task } = detail;
  const issueId = String(task['issue_id']);
  return (
    <div className="space-y-6">
      <div className="space-y-2 border-b border-(--borderColor-default) pb-4">
        <h2 className="text-2xl leading-tight break-words text-fg md:text-[32px]">{String(task['title'] ?? '')}</h2>
        <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          <Badge value={task['state']} />
          {task['branch'] ? (
            <span className="inline-flex items-center gap-1 font-mono text-xs">
              <GitBranchIcon size={16} aria-hidden="true" />
              {String(task['branch'])}
            </span>
          ) : null}
          <a href={hrefFor('issue', issueId)} className="inline-flex min-w-0 items-center gap-1 tmb-link">
            <IssueOpenedIcon size={16} aria-hidden="true" />
            <span className="break-words">{String(task['issue_title'] ?? issueId)}</span>
          </a>
          {hasRuns(task['tokens']) ? (
            <span className="inline-flex items-baseline gap-1.5" data-task-tokens>
              <TaskTokens tokens={task['tokens']} named />
            </span>
          ) : null}
          {task['amount'] ? <TaskAmount amount={task['amount'] as TaskAmountTotal} /> : null}
        </div>
        <BranchReviewTotals task={task} />
        <FixesRemoteChecks checks={detail.fixes} />
        <p className="text-sm text-fg-muted">Tasks are written by the planner. To change this one, ask the planner.</p>
      </div>
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_256px]">
        <TaskSidebar task={task} />
        <div className="min-w-0 space-y-8">
          <SpecSection body={task['spec']} />
          <TimelineSection detail={detail} />
        </div>
      </div>
    </div>
  );
}
