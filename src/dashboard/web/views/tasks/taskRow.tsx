// A task as a row of a list: its title first, its other facts quieter below, and what it used and its planner at the right.
import { ChecklistIcon, CodeIcon, FileIcon, GitBranchIcon, GitPullRequestIcon, type Icon, IssueOpenedIcon, PackageIcon, PlayIcon } from '@primer/octicons-react';
import { CircleDollarSign, Coins } from 'lucide-react';
import type { ReactNode } from 'react';
import type { BoundPullRequest, Row, TaskAmountTotal } from '../../api/index.ts';
import { Badge, capitalized, ENTITY_LINK, hasRuns, hrefFor, Named, NamedLink, plannersOf, pullRequestStatus, RowFigure, RowFigures, type RowParts, RowPlanner, StatusCircle, TaskAmountOrNone, TaskPullRequest, taskState, TaskTokens, TokenFigure } from '../../shared/index.ts';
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

/** What makes a fact of a wide list take only the room its line has left, up to its whole width, so the facts after it stay on that line. */
const GIVES_WAY = '@min-[68rem]:max-w-max @min-[68rem]:min-w-16 @min-[68rem]:flex-1';

/** Facts that keep together in a list whose figures stand at the right but whose line is too short for every fact: they go to the next line as one. */
const TOGETHER = 'contents empty:hidden @min-[48rem]:@max-[68rem]:flex @min-[48rem]:@max-[68rem]:min-w-0 @min-[48rem]:@max-[68rem]:items-center @min-[48rem]:@max-[68rem]:gap-x-3';

/** One part of the second line: its icon, which names it to a screen reader, and its words, one element or one text. */
export const TaskFact = ({ name, icon: FactIcon, givesWay = false, children }: { name: string; icon: Icon; givesWay?: boolean; children: ReactNode }) => (
  <span title={name} className={`inline-flex min-w-0 items-center gap-1 wrap-anywhere ${givesWay ? GIVES_WAY : ''}`}>
    <FactIcon size={14} aria-label={name} className="shrink-0" />
    {children}
  </span>
);

function Facts({ task, more }: { task: Row; more: ReactNode }) {
  const pullRequest = task['pull_request'] as BoundPullRequest | null | undefined;
  const agentRuns = Number(task['agent_runs'] ?? 0);
  return (
    <>
      <span className={`${TOGETHER} max-w-full *:not-last:shrink-0`}>
        {present(task['kind']) && (
          <TaskFact name="Kind" icon={KIND_ICONS[String(task['kind'])] ?? PackageIcon}>
            {capitalized(String(task['kind']))}
          </TaskFact>
        )}
        {present(task['issue_id']) && (
          <TaskFact name="Issue" icon={IssueOpenedIcon} givesWay>
            <NamedLink href={hrefFor('issue', task['issue_id'])} name={String(task['issue_title'] ?? task['issue_id'])} className={`${ENTITY_LINK} min-w-0 @min-[48rem]:truncate`} />
          </TaskFact>
        )}
      </span>
      <span className={`${TOGETHER} flex-wrap gap-y-1`}>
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
      </span>
    </>
  );
}

/** What a task used. A row whose read says nothing of its tokens leaves them out. */
function Figures({ task }: { task: Row }) {
  const { tokens, amount } = task;
  return (
    <RowFigures
      tokens={
        tokens === undefined ? null : (
          <RowFigure of={TOKENS_COLUMN} icon={Coins} data-tour="task-tokens">
            {hasRuns(tokens) ? <TaskTokens tokens={tokens} stacked /> : <TokenFigure total={null} />}
          </RowFigure>
        )
      }
      amount={
        <RowFigure of={AMOUNT_COLUMN} icon={CircleDollarSign}>
          <TaskAmountOrNone amount={amount as TaskAmountTotal | null | undefined} />
        </RowFigure>
      }
    />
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
        {hasFigures && <Figures task={task} />}
        <RowPlanner row={task} namedFrom="wide" />
      </>
    ) : null,
    isSideParted: hasFigures,
    tone: taskState(task['state']).tone,
    name,
    href,
  };
}
