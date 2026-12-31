// The conversations with a planner behind a piece of work, latest first: a list's column and a fact on the work's own page.
import type { Row, WorkPlanner } from '../api/index.ts';
import { agentAuthor, AuthorCell, AuthorLine, PLANNER } from './Author.tsx';
import { MUTED_DASH, Sha } from './columns.tsx';
import { CopyLine } from './CopyLine.tsx';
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

export const PLANNER_COLUMN: Column = {
  key: 'planner',
  header: 'Planner',
  title: 'The conversation with the planner that the work belongs to, by the name it has now',
  sortValue: (r) => plannersOf(r).slice(0, 1).map(sessionText)[0],
  cell: (r) => <PlannerCell planners={plannersOf(r)} />,
};

/** The logo's tile alone, for a list's row: the name after it is cut away for the eye, and stays on hover and for a screen reader. Nothing for a row with no planner. */
export const PlannerTile = ({ row }: { row: Row }) =>
  plannersOf(row).length === 0 ? null : (
    <div className="w-6.5 overflow-x-clip">
      <PlannerCell planners={plannersOf(row)} />
    </div>
  );

const NAMED_FROM = { medium: '@min-[40rem]:w-auto @min-[40rem]:overflow-x-visible', wide: '@min-[48rem]:overflow-x-visible' } as const;

/**
 * The conversation with the planner at the right of a row with figures: in a wide list its logo and name in a column of one width, whose
 * place stays empty in a row with no planner; in a narrow one its logo alone, up to the list's width `namedFrom` says.
 */
export const RowPlanner = ({ row, namedFrom }: { row: Row; namedFrom: keyof typeof NAMED_FROM }) => {
  const isNamed = plannersOf(row).length > 0;
  return (
    <div data-row-planner="" className={`${isNamed ? `w-6.5 overflow-x-clip ${NAMED_FROM[namedFrom]}` : ''} @min-[48rem]:w-[calc(13ch+1.75rem)] @min-[48rem]:shrink-0`}>
      {isNamed && <PlannerCell planners={plannersOf(row)} />}
    </div>
  );
};

/** Every planner behind the work, each conversation with its app and the app's own id of each of its sessions that did it, to find that session by. */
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
            <span key={id} className="block text-fg-muted">
              <CopyLine value={id} label={`Copy session id ${id}`}>
                <Sha sha={id} />
              </CopyLine>
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}
