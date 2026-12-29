// The planners' sessions behind a piece of work, latest first: a list's column and a fact on the work's own page.
import type { Row, WorkPlanner } from '../api/index.ts';
import { CopyButton } from '../ui/index.ts';
import { agentAuthor, AuthorCell, AuthorLine, PLANNER } from './Author.tsx';
import { MUTED_DASH } from './columns.tsx';
import type { Column } from './DataTable.tsx';
import { hostWords } from './hosts.ts';
import { sessionText } from './sessionNames.ts';

/** None on a row whose read says nothing of its planners. */
export const plannersOf = (row: Row) => (row['planners'] ?? []) as WorkPlanner[];

const authorOf = (planner: WorkPlanner) => agentAuthor({ role: PLANNER, host: planner.host, session: planner, ranOn: null });

/** Room for the logo and a name of 13 characters. */
const PLANNER_WIDTH = 'max-w-[calc(13ch+1.75rem)]';

/** The latest planner and how many more, all named on hover. */
function PlannerCell({ planners }: { planners: readonly WorkPlanner[] }) {
  const [latest, ...others] = planners;
  if (latest === undefined) return MUTED_DASH;
  if (others.length === 0) {
    return (
      <div className={PLANNER_WIDTH}>
        <AuthorCell author={authorOf(latest)} />
      </div>
    );
  }
  return (
    <span className="flex items-center gap-1" title={planners.map(sessionText).join(', ')}>
      <span className={PLANNER_WIDTH}>
        <AuthorLine author={authorOf(latest)} oneLine />
      </span>
      <span className="shrink-0 text-xs text-fg-muted">+{others.length}</span>
    </span>
  );
}

export const plannerColumn = (hideBelow: Column['hideBelow']): Column => ({
  key: 'planner',
  header: 'Planner',
  title: "The planner's session the work belongs to, by the name it has now",
  sortValue: (r) => plannersOf(r).slice(0, 1).map(sessionText)[0],
  cell: (r) => <PlannerCell planners={plannersOf(r)} />,
  hideBelow,
});

/** The logo's tile alone, for a list's row: the name after it is cut away for the eye, and stays on hover and for a screen reader. Nothing for a row with no planner. */
export const PlannerTile = ({ row }: { row: Row }) =>
  plannersOf(row).length === 0 ? null : (
    <div className="w-6.5 overflow-x-clip">
      <PlannerCell planners={plannersOf(row)} />
    </div>
  );

/** Every planner behind the work, each with its app and the app's own id of each session that did it, to find that session by. */
export function PlannerFact({ row }: { row: Row }) {
  const planners = plannersOf(row);
  if (planners.length === 0) return MUTED_DASH;
  return (
    <ul className="space-y-2">
      {planners.map((planner) => (
        <li key={planner.host_session_ids[0]}>
          <AuthorLine author={authorOf(planner)} />
          <span className="block text-fg-muted">{hostWords(planner.host)}</span>
          {planner.host_session_ids.map((id) => (
            <span key={id} className="flex items-center gap-1 text-fg-muted">
              <code className="min-w-0 font-mono break-all">{id}</code>
              <CopyButton value={id} label={`Copy session id ${id}`} />
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}
