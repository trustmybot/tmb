// The conversations with a planner behind a piece of work, latest first: a list's column and a fact on the work's own page.
import type { Row, WorkPlanner } from '../api/index.ts';
import { agentAuthor, AuthorLine, PLANNER } from './Author.tsx';
import { withBilling } from './Avatar.tsx';
import type { Column } from './DataTable.tsx';
import { PLANNER_MEANING } from './help-copy.ts';
import { HelpToggletip } from './HelpToggletip.tsx';
import { hostWords } from './hosts.ts';
import { MUTED_DASH } from './mutedDash.tsx';
import { isAppInWords, sessionText, sessionWords } from './sessionNames.ts';

/** None on a row whose read says nothing of its planners. */
export const plannersOf = (row: Row) => (row['planners'] ?? []) as WorkPlanner[];

const authorOf = (planner: WorkPlanner) => agentAuthor({ role: PLANNER, host: planner.host, session: planner, ranOn: null });

/** Room for the logo and a name of 13 characters. */
const PLANNER_WIDTH = 'max-w-[calc(13ch+1.75rem)]';

/** A planner's name, its app unless the name says it, and its billing where the logo marks it. */
const plannerWords = (planner: WorkPlanner): string =>
  withBilling(isAppInWords(planner) ? sessionWords(planner) : `${sessionWords(planner)}, ${hostWords(planner.host)}`, planner.billed_as);

/** The latest planner and how many more, all named on hover and to a screen reader with what each one's logo says, in place of the logo's own words. */
function PlannerCell({ planners }: { planners: readonly WorkPlanner[] }) {
  const [latest, ...others] = planners;
  if (latest === undefined) return MUTED_DASH;
  const name = `Planner: ${planners.map(plannerWords).join('; ')}`;
  return (
    <span role="img" aria-label={name} title={name} className="flex items-center gap-1 *:pointer-events-none">
      <span className={`flex ${PLANNER_WIDTH}`}>
        <AuthorLine author={authorOf(latest)} oneLine />
      </span>
      {others.length > 0 && <span className="shrink-0 text-xs text-fg-muted">+{others.length}</span>}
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

/** `isAtRightEdge` is false for a field that is not in a sidebar at the page's right. */
type PlannerHelpProps = { isAtRightEdge?: boolean };

/** Explains the planner, right after the word; it takes no height of its own from the line. */
export const PlannerHelp = ({ isAtRightEdge = true }: PlannerHelpProps) => (
  <span className="-my-1 ml-1 inline-flex">
    <HelpToggletip term="Planner" text={PLANNER_MEANING} isAtRightEdge={isAtRightEdge} />
  </span>
);

/** The field's name in a list of facts, with its help. */
export const PlannerTerm = (props: PlannerHelpProps) => (
  <span className="flex items-center">
    Planner
    <PlannerHelp {...props} />
  </span>
);

/** Every planner behind the work, each conversation with its app. */
export function PlannerFact({ row }: { row: Row }) {
  const planners = plannersOf(row);
  if (planners.length === 0) return MUTED_DASH;
  return (
    <ul className="space-y-2">
      {planners.map((planner, i) => (
        <li key={i}>
          <AuthorLine author={authorOf(planner)} />
          <span className="block text-fg-muted">{hostWords(planner.host)}</span>
        </li>
      ))}
    </ul>
  );
}
