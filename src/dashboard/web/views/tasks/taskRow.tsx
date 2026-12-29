// A task as a row of a list: its title first, its other facts quieter below, and what it used and its planner at the right.
import { ChecklistIcon, CodeIcon, FileIcon, GitBranchIcon, GitPullRequestIcon, type Icon, IssueOpenedIcon, PackageIcon, PlayIcon } from '@primer/octicons-react';
import { CircleDollarSign, Coins } from 'lucide-react';
import type { ReactNode } from 'react';
import type { BoundPullRequest, Row, TaskAmountTotal } from '../../api/index.ts';
import { Badge, capitalized, ENTITY_LINK, hasRuns, hrefFor, Named, plannersOf, PlannerTile, pullRequestStatus, RowFigure, RowFigures, type RowParts, StatusCircle, TaskAmountOrNone, TaskPullRequest, taskState, TaskTokens, TokenFigure } from '../../shared/index.ts';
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

/** One part of the second line: its icon, which names it to a screen reader, and its words, one element or one text. */
export const TaskFact = ({ name, icon: FactIcon, children }: { name: string; icon: Icon; children: ReactNode }) => (
  <span title={name} className="inline-flex min-w-0 items-center gap-1 wrap-anywhere">
    <FactIcon size={14} aria-label={name} className="shrink-0" />
    {children}
  </span>
);

function Facts({ task, more }: { task: Row; more: ReactNode }) {
  const pullRequest = task['pull_request'] as BoundPullRequest | null | undefined;
  const agentRuns = Number(task['agent_runs'] ?? 0);
  return (
    <>
      {present(task['kind']) && (
        <TaskFact name="Kind" icon={KIND_ICONS[String(task['kind'])] ?? PackageIcon}>
          {capitalized(String(task['kind']))}
        </TaskFact>
      )}
      {present(task['issue_id']) && (
        <TaskFact name="Issue" icon={IssueOpenedIcon}>
          <a href={hrefFor('issue', task['issue_id'])} className={ENTITY_LINK} onClick={(e) => e.stopPropagation()}>
            {String(task['issue_title'] ?? task['issue_id'])}
          </a>
        </TaskFact>
      )}
      {pullRequest === null && <TaskPullRequest pullRequest={null} />}
      {pullRequest && (
        <TaskFact name="Pull request" icon={GitPullRequestIcon}>
          <TaskPullRequest pullRequest={pullRequest} />
        </TaskFact>
      )}
      {present(task['branch']) && (
        <TaskFact name="Branch" icon={GitBranchIcon}>
          <span className="font-mono">{String(task['branch'])}</span>
        </TaskFact>
      )}
      {present(task['last_check']) && (
        <TaskFact name="Last check" icon={ChecklistIcon}>
          <Badge value={task['last_check']} />
        </TaskFact>
      )}
      {agentRuns > 0 && (
        <TaskFact name="Agent runs of every role, check runs not counted" icon={PlayIcon}>
          <span className="tabular-nums">{agentRuns}</span>
        </TaskFact>
      )}
      {present(task['updated_at']) && <RelativeTime value={task['updated_at']} event="Updated" />}
      {more}
    </>
  );
}

/** What a task used. A row whose read says nothing of a figure leaves it out. */
function Figures({ task }: { task: Row }) {
  const { tokens, amount } = task;
  return (
    <>
      {tokens !== undefined && (
        <RowFigure of={TOKENS_COLUMN} icon={Coins} data-tour="task-tokens">
          {hasRuns(tokens) ? <TaskTokens tokens={tokens} stacked /> : <TokenFigure total={null} />}
        </RowFigure>
      )}
      {(tokens !== undefined || amount !== undefined) && (
        <RowFigure of={AMOUNT_COLUMN} icon={CircleDollarSign}>
          <TaskAmountOrNone amount={amount as TaskAmountTotal | null | undefined} />
        </RowFigure>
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
          <RowFigures>
            <Figures task={task} />
          </RowFigures>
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
