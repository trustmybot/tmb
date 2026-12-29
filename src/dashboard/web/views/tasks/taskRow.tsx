// A task as a row of a list: its title first, its other facts quieter below, and what it used and its planner at the right.
import { ChecklistIcon, CodeIcon, FileIcon, GitBranchIcon, GitPullRequestIcon, type Icon, IssueOpenedIcon, PackageIcon, PlayIcon } from '@primer/octicons-react';
import { Coins, Hash } from 'lucide-react';
import type { ReactNode } from 'react';
import type { BoundPullRequest, Row, TaskAmountTotal } from '../../api/index.ts';
import { Badge, capitalized, type Column, ENTITY_LINK, hasRuns, hrefFor, Named, plannersOf, PlannerTile, pullRequestStatus, type RowParts, TaskAmountOrNone, TaskPullRequest, taskState, TaskTokens, TokenFigure } from '../../shared/index.ts';
import { RelativeTime } from '../../ui/index.ts';
import { AMOUNT_COLUMN, TOKENS_COLUMN } from './taskColumns.ts';

const present = (value: unknown) => value !== null && value !== undefined && value !== '';

export const taskName = (task: Row) => String(task['title'] || `Task ${String(task['id'])}`);

/** A status's icon alone, in its colour. */
function StatusShape({ status, size }: { status: unknown; size: number }) {
  const { icon: StatusIcon, className } = taskState(status);
  return <StatusIcon size={size} aria-hidden="true" className={className} />;
}

const KIND_ICONS: Readonly<Record<string, Icon>> = { code: CodeIcon, docs: FileIcon };

function KindShape({ kind }: { kind: string }) {
  const KindIcon = KIND_ICONS[kind] ?? PackageIcon;
  return <KindIcon size={14} aria-hidden="true" className="shrink-0" />;
}

/** What the rows draw for a filter's value, for its menu to show beside the value's name. */
export const stateMark = (state: string) => <StatusShape status={state} size={14} />;
export const kindMark = (kind: string) => <KindShape kind={kind} />;
export const issueMark = () => <IssueOpenedIcon size={14} aria-hidden="true" />;
export const deliveryMark = (delivery: string) => (delivery === 'none' ? <GitPullRequestIcon size={14} aria-hidden="true" /> : <StatusShape status={pullRequestStatus({ state: delivery })} size={14} />);

/** One part of the second line: its icon, and what it is on hover and to a screen reader. */
export const TaskFact = ({ name, icon, children }: { name: string; icon: ReactNode; children: ReactNode }) => (
  <span title={name} className="inline-flex min-w-0 items-center gap-1">
    {icon}
    <span className="sr-only">{name}: </span>
    <span className="min-w-0 wrap-anywhere">{children}</span>
  </span>
);

function Facts({ task, more }: { task: Row; more: ReactNode }) {
  const pullRequest = task['pull_request'] as BoundPullRequest | null | undefined;
  const agentRuns = Number(task['agent_runs'] ?? 0);
  return (
    <>
      {present(task['kind']) && (
        <TaskFact name="Kind" icon={kindMark(String(task['kind']))}>
          {capitalized(String(task['kind']))}
        </TaskFact>
      )}
      {present(task['issue_id']) && (
        <TaskFact name="Issue" icon={<IssueOpenedIcon size={14} aria-hidden="true" className="shrink-0" />}>
          <a href={hrefFor('issue', task['issue_id'])} className={ENTITY_LINK} onClick={(e) => e.stopPropagation()}>
            {String(task['issue_title'] ?? task['issue_id'])}
          </a>
        </TaskFact>
      )}
      {pullRequest === null && <TaskPullRequest pullRequest={null} />}
      {pullRequest && (
        <TaskFact name="Pull request" icon={<GitPullRequestIcon size={14} aria-hidden="true" className="shrink-0" />}>
          <TaskPullRequest pullRequest={pullRequest} />
        </TaskFact>
      )}
      {present(task['branch']) && (
        <TaskFact name="Branch" icon={<GitBranchIcon size={14} aria-hidden="true" className="shrink-0" />}>
          <span className="font-mono">{String(task['branch'])}</span>
        </TaskFact>
      )}
      {present(task['last_check']) && (
        <TaskFact name="Last check" icon={<ChecklistIcon size={14} aria-hidden="true" className="shrink-0" />}>
          <Badge value={task['last_check']} />
        </TaskFact>
      )}
      {agentRuns > 0 && (
        <TaskFact name="Agent runs of every role, check runs not counted" icon={<PlayIcon size={14} aria-hidden="true" className="shrink-0" />}>
          <span className="tabular-nums">{agentRuns}</span>
        </TaskFact>
      )}
      {present(task['updated_at']) && <RelativeTime value={task['updated_at']} event="Updated" />}
      {more}
    </>
  );
}

/** A figure behind its icon, which says on hover what the figure counts. */
const Figure = ({ of: { header, title }, icon: FigureIcon, stacked, children, ...data }: { of: Column; icon: typeof Hash; stacked: boolean; children: ReactNode; 'data-tour'?: string }) => (
  <span {...data} data-task-figure={header} className={`inline-flex items-start gap-1 ${stacked ? 'min-w-24 justify-end' : ''}`}>
    <span title={title} className="inline-flex h-4 shrink-0 items-center text-fg-muted">
      <FigureIcon size={14} aria-hidden="true" />
    </span>
    <span className="sr-only">{header}: </span>
    <span className={stacked ? 'flex flex-col items-end' : 'inline-flex flex-wrap items-baseline gap-x-1.5'}>{children}</span>
  </span>
);

/** What a task used. A row whose read says nothing of a figure leaves it out. */
function Figures({ task, stacked }: { task: Row; stacked: boolean }) {
  const { tokens, amount } = task;
  return (
    <>
      {tokens !== undefined && (
        <Figure of={TOKENS_COLUMN} icon={Hash} stacked={stacked} data-tour="task-tokens">
          {hasRuns(tokens) ? <TaskTokens tokens={tokens} stacked /> : <TokenFigure total={null} />}
        </Figure>
      )}
      {(tokens !== undefined || amount !== undefined) && (
        <Figure of={AMOUNT_COLUMN} icon={Coins} stacked={stacked}>
          <TaskAmountOrNone amount={amount as TaskAmountTotal | null | undefined} />
        </Figure>
      )}
    </>
  );
}

/** The list's row for a task. In a narrow list what it used stands under its facts, where the right side has no room. `more` is what the page alone knows of the task, after its other facts. */
export function taskRow(task: Row, { more = null }: { more?: ReactNode } = {}): RowParts {
  const href = hrefFor('task', task['id']);
  const name = taskName(task);
  const hasFigures = task['tokens'] !== undefined || task['amount'] !== undefined;
  return {
    mark: (
      <Named name={capitalized(String(task['state'] ?? ''))} data-task-state={String(task['state'] ?? '')}>
        <StatusShape status={task['state']} size={16} />
      </Named>
    ),
    title: (
      <a href={href} className={`${ENTITY_LINK} font-semibold text-fg`} onClick={(e) => e.stopPropagation()}>
        {name}
      </a>
    ),
    facts: (
      <>
        <Facts task={task} more={more} />
        {hasFigures && (
          <span data-task-figures="below" className="flex basis-full flex-wrap gap-x-3 gap-y-1 @min-[48rem]:hidden">
            <Figures task={task} stacked={false} />
          </span>
        )}
      </>
    ),
    side: hasFigures || plannersOf(task).length > 0 ? (
      <>
        <span data-task-figures="beside" className="hidden items-start gap-3 @min-[48rem]:flex">
          <Figures task={task} stacked />
        </span>
        <span className="@min-[48rem]:min-w-6.5">
          <PlannerTile row={task} />
        </span>
      </>
    ) : null,
    tone: taskState(task['state']).tone,
    name,
    href,
  };
}
