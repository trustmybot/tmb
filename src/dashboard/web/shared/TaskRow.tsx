// A task on one line, wherever a page lists tasks: the word Task, its title, its state as icon and word, then the
// agent facts the record holds; the title is cut before the worker's host and model are. Medium is an entry that opens to the full intent; small is the title and state alone.
import { FileIcon } from '@primer/octicons-react';
import { Fragment, type ReactNode } from 'react';
import type { LinkedTask, PullRequestTask } from '../api/index.ts';
import { RelativeTime } from '../ui/index.ts';
import { TaskAmount } from './amounts.tsx';
import { Avatar } from './Avatar.tsx';
import { Badge } from './Badge.tsx';
import { durationText, ENTITY_LINK, hrefFor, Sha } from './columns.tsx';
import { EntryRow, hostAndModel, MARKER, MarkerTile } from './EntryRow.tsx';
import { hostWords } from './hosts.ts';
import { TaskTokens } from './usage.tsx';

const DOCS_KIND = 'docs';

const taskName = (task: LinkedTask) => task.title || `Task ${task.id}`;

function TaskHead({ task }: { task: LinkedTask }) {
  const name = taskName(task);
  return (
    <>
      <a href={hrefFor('task', task.id)} title={name} className={`${ENTITY_LINK} min-w-0 truncate font-semibold`} onClick={(e) => e.stopPropagation()}>
        {name}
      </a>
      {task.state ? <Badge value={task.state} /> : null}
    </>
  );
}

const present = (facts: ReactNode[]) => facts.filter((fact) => fact !== null);

/** The facts the record holds of a task after its worker, in the order the row shows them; one it lacks is left out. */
function laterFacts(task: PullRequestTask): ReactNode[] {
  return present([
    task.closed_at ? <>closed <RelativeTime value={task.closed_at} /></> : null,
    task.work_ms === null ? null : `took ${durationText(task.work_ms)}`,
    task.agent_runs > 0 ? `${task.agent_runs} ${task.agent_runs === 1 ? 'run' : 'runs'}` : null,
    task.tokens.total === null ? null : <TaskTokens tokens={task.tokens} named />,
    task.amount.totals.length > 0 ? <TaskAmount amount={task.amount} /> : null,
    task.commit_sha ? <Sha sha={task.commit_sha} /> : null,
  ]);
}

const FACTS = 'text-xs text-fg-muted';

/** `rail` joins the row to the next one, as an entry of a timeline. */
export function TaskRow({ task, rail = false }: { task: PullRequestTask; rail?: boolean }) {
  const worker = present(hostAndModel(task, hostWords));
  const later = laterFacts(task);
  return (
    <EntryRow
      data-task-row={task.state}
      oneLine
      rail={rail}
      marker={task.kind === DOCS_KIND ? <MarkerTile icon={FileIcon} /> : <Avatar author="worker" size={MARKER.avatar} />}
      summary={
        <>
          <span data-entry-kind className={`shrink-0 font-semibold ${FACTS}`}>Task</span>
          <TaskHead task={task} />
          {worker.length > 0 ? (
            <span data-task-worker className={`min-w-0 truncate sm:shrink-0 ${FACTS}`}>{worker.join(' · ')}</span>
          ) : null}
          <span data-task-facts className={`min-w-0 flex-1 truncate sm:min-w-[20%] ${FACTS}`}>
            {later.map((fact, i) => (
              <Fragment key={i}>
                {i > 0 || worker.length > 0 ? ' · ' : null}
                {fact}
              </Fragment>
            ))}
          </span>
        </>
      }
    >
      <p className="text-sm break-words whitespace-pre-wrap">{task.intent ?? taskName(task)}</p>
    </EntryRow>
  );
}

/** The same row at small size: the title on one line and the state, for a list inside another entry. */
export const SmallTaskRow = ({ task }: { task: LinkedTask }) => (
  <li data-task-row={task.state ?? ''} className="flex min-w-0 items-center gap-1.5">
    <TaskHead task={task} />
  </li>
);
