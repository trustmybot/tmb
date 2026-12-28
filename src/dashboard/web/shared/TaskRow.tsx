// A task wherever a page lists tasks: the word Task, its title, its state as icon and word, then on their own
// line below it the facts the record holds. Medium is an entry that opens; small is the title and state alone.
import { FileIcon, TasklistIcon } from '@primer/octicons-react';
import type { ComponentProps, ReactNode } from 'react';
import type { LinkedTask, PullRequestTask } from '../api/index.ts';
import { RelativeTime } from '../ui/index.ts';
import { TaskAmount } from './amounts.tsx';
import { agentAuthor, AuthorChip } from './Author.tsx';
import { Badge } from './Badge.tsx';
import { durationText, ENTITY_LINK, hrefFor, Sha } from './columns.tsx';
import { EntryRow, modelAndApi, MARKER, MarkerTile } from './EntryRow.tsx';
import { Facts } from './Facts.tsx';
import { TaskTokens } from './usage.tsx';

const DOCS_KIND = 'docs';

const taskName = (task: LinkedTask) => task.title || `Task ${task.id}`;

function TaskHead({ task, wraps = false }: { task: LinkedTask; wraps?: boolean }) {
  const name = taskName(task);
  const badge = task.state ? <Badge value={task.state} /> : null;
  return (
    <>
      <a href={hrefFor('task', task.id)} title={name} className={`${ENTITY_LINK} min-w-0 ${wraps ? 'line-clamp-2 break-words' : 'truncate'} font-semibold`} onClick={(e) => e.stopPropagation()}>
        {name}
      </a>
      {badge && wraps ? <span className="ml-auto inline-flex shrink-0">{badge}</span> : badge}
    </>
  );
}

/** What stands before a task: the logo of its worker's model's maker, or a neutral tile for a docs task and one no agent has run yet. */
function TaskMarker({ task: { kind, agent_runs, maker, billed_as, api } }: { task: PullRequestTask }) {
  if (kind === DOCS_KIND) return <MarkerTile icon={FileIcon} />;
  if (agent_runs === 0) return <MarkerTile icon={TasklistIcon} />;
  return <AuthorChip author={agentAuthor({ role: 'worker', host: null, session: null, ranOn: { maker, billed_as, api } })} size={MARKER.avatar} />;
}

/** The facts the record holds of a task, in the order the row shows them; one it lacks is null. */
const taskFacts = (task: PullRequestTask): ReactNode[] => [
  modelAndApi({ ...task }),
  task.closed_at ? <>closed <RelativeTime value={task.closed_at} /></> : null,
  task.work_ms === null ? null : `took ${durationText(task.work_ms)}`,
  task.agent_runs > 0 ? `${task.agent_runs} ${task.agent_runs === 1 ? 'run' : 'runs'}` : null,
  task.tokens.total === null ? null : <TaskTokens tokens={task.tokens} named />,
  task.amount.totals.length > 0 ? <TaskAmount amount={task.amount} inline /> : null,
  task.commit_sha ? <Sha sha={task.commit_sha} /> : null,
];

const FACTS = 'text-xs text-fg-muted';

type TaskRowProps = {
  task: PullRequestTask;
  /** The other work the page's reader looks for beside a task: its pull request or its issue. */
  work: ReactNode;
  /** Joins the row to the next one, as an entry of a timeline. */
  rail?: boolean;
} & Pick<ComponentProps<typeof EntryRow>, 'children'>;

export function TaskRow({ task, work, rail = false, children }: TaskRowProps) {
  return (
    <EntryRow
      data-task-row={task.state}
      entryId={task.id}
      oneLine
      rail={rail}
      marker={<TaskMarker task={task} />}
      summary={
        <span data-task-line className="flex min-w-0 flex-1 flex-col gap-y-0.5">
          <span data-title-line className="flex min-w-0 items-center gap-2">
            <span data-entry-kind className={`shrink-0 font-semibold ${FACTS}`}>Task</span>
            <TaskHead task={task} wraps />
          </span>
          <span data-task-facts className={`min-w-0 break-words ${FACTS}`}>
            <Facts facts={[...taskFacts(task), work]} />
          </span>
        </span>
      }
    >
      {children}
    </EntryRow>
  );
}

/** The same row at small size: the title on one line and the state, for a list inside another entry. */
export const SmallTaskRow = ({ task }: { task: LinkedTask }) => (
  <li data-task-row={task.state ?? ''} className="flex min-w-0 items-center gap-1.5">
    <TaskHead task={task} />
  </li>
);
