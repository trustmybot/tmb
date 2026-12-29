// A task as a row of a list: its title first, its other facts quieter below, and what it used and its planner at the right.
import { ChecklistIcon, CodeIcon, FileIcon, GitBranchIcon, GitPullRequestIcon, type Icon, IssueOpenedIcon, PackageIcon, PlayIcon } from '@primer/octicons-react';
import { CircleDollarSign, Coins, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { BoundPullRequest, Row, TaskAmountTotal } from '../../api/index.ts';
import { Badge, capitalized, type Column, ENTITY_LINK, hasRuns, hrefFor, Named, plannersOf, PlannerTile, pullRequestStatus, type RowParts, StatusCircle, TaskAmountOrNone, TaskPullRequest, taskState, TaskTokens, TokenFigure } from '../../shared/index.ts';
import { RelativeTime } from '../../ui/index.ts';
import { AMOUNT_COLUMN, TOKENS_COLUMN } from './taskColumns.ts';

const present = (value: unknown) => value !== null && value !== undefined && value !== '';

export const taskName = (task: Row) => String(task['title'] || `Task ${String(task['id'])}`);

const KIND_ICONS: Readonly<Record<string, Icon>> = { code: CodeIcon, docs: FileIcon };

function KindShape({ kind }: { kind: string }) {
  const KindIcon = KIND_ICONS[kind] ?? PackageIcon;
  return <KindIcon size={14} aria-hidden="true" className="shrink-0" />;
}

function DeliveryShape({ status }: { status: string }) {
  const { icon: DeliveryIcon, className } = taskState(status);
  return <DeliveryIcon size={14} aria-hidden="true" className={className} />;
}

/** What the rows draw for a filter's value, for its menu to show beside the value's name. */
export const stateMark = (state: string) => <StatusCircle status={state} />;
export const kindMark = (kind: string) => <KindShape kind={kind} />;
export const issueMark = () => <IssueOpenedIcon size={14} aria-hidden="true" />;
export const deliveryMark = (delivery: string) => (delivery === 'none' ? <GitPullRequestIcon size={14} aria-hidden="true" /> : <DeliveryShape status={pullRequestStatus({ state: delivery })} />);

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

/** A figure behind its icon, which says on hover what the figure counts; what it leaves out stands under it at the right of a wide list, else after it. */
const Figure = ({ of: { header, title }, icon: FigureIcon, children, ...data }: { of: Column; icon: LucideIcon; children: ReactNode; 'data-tour'?: string }) => (
  <span {...data} data-task-figure={header} className="inline-flex items-start gap-1 @min-[48rem]:min-w-24 @min-[48rem]:justify-end">
    <span title={title} className="inline-flex h-4 shrink-0 items-center text-fg-muted">
      <FigureIcon size={14} aria-hidden="true" />
    </span>
    <span className="sr-only">{header}: </span>
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5 @min-[48rem]:flex @min-[48rem]:flex-col @min-[48rem]:flex-nowrap @min-[48rem]:items-end @min-[48rem]:gap-x-0">{children}</span>
  </span>
);

/** What a task used. A row whose read says nothing of a figure leaves it out. */
function Figures({ task }: { task: Row }) {
  const { tokens, amount } = task;
  return (
    <>
      {tokens !== undefined && (
        <Figure of={TOKENS_COLUMN} icon={Coins} data-tour="task-tokens">
          {hasRuns(tokens) ? <TaskTokens tokens={tokens} stacked /> : <TokenFigure total={null} />}
        </Figure>
      )}
      {(tokens !== undefined || amount !== undefined) && (
        <Figure of={AMOUNT_COLUMN} icon={CircleDollarSign}>
          <TaskAmountOrNone amount={amount as TaskAmountTotal | null | undefined} />
        </Figure>
      )}
    </>
  );
}

/** The list's row for a task. What it used stands before its planner at the right, or in a narrow list under its facts. `more` is what the page alone knows of the task, after its other facts. */
export function taskRow(task: Row, { more = null }: { more?: ReactNode } = {}): RowParts {
  const href = hrefFor('task', task['id']);
  const name = taskName(task);
  const hasFigures = task['tokens'] !== undefined || task['amount'] !== undefined;
  return {
    mark: (
      <Named name={capitalized(String(task['state'] ?? ''))} data-task-state={String(task['state'] ?? '')}>
        <StatusCircle status={task['state']} />
      </Named>
    ),
    title: (
      <a href={href} className={`${ENTITY_LINK} font-semibold text-fg`} onClick={(e) => e.stopPropagation()}>
        {name}
      </a>
    ),
    facts: <Facts task={task} more={more} />,
    side: hasFigures || plannersOf(task).length > 0 ? (
      <>
        {hasFigures && (
          <span data-task-figures="" className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-fg-muted @min-[48rem]:flex-nowrap @min-[48rem]:items-start @min-[48rem]:text-inherit">
            <Figures task={task} />
          </span>
        )}
        <span className="@min-[48rem]:min-w-6.5">
          <PlannerTile row={task} />
        </span>
      </>
    ) : null,
    isSideParted: hasFigures,
    tone: taskState(task['state']).tone,
    name,
    href,
  };
}
