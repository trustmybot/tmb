import { MilestoneIcon } from '@primer/octicons-react';
import type { Milestone } from '../../api/index.ts';
import { BackToIssues, ENTITY_LINK, goQuery, inRepo, Loading, pageHref, useChosenRepo, useHashParam, useRepoRead } from '../../shared/index.ts';
import { Blankslate, Box } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { MilestoneProgress } from './MilestoneProgress.tsx';

const STATE_PARAM = 'state';
const STATES = [
  { value: 'open', name: 'Open' },
  { value: 'closed', name: 'Closed' },
] as const;

export function MilestonesView() {
  const q = useRepoRead<Milestone[]>('milestones');
  return (
    <div className="space-y-4">
      <BackToIssues />
      <div data-tour="milestones" className="space-y-1">
        <h2 className="text-xl font-normal text-fg">Milestones</h2>
        <p className="text-sm text-fg-muted">Milestones are made when an issue names a new one.</p>
      </div>
      <Loading q={q}>{(milestones) => <MilestoneList milestones={milestones} />}</Loading>
    </div>
  );
}

function MilestoneList({ milestones }: { milestones: Milestone[] }) {
  const repo = useChosenRepo();
  const state = useHashParam(STATE_PARAM) === 'closed' ? 'closed' : 'open';
  const of = (wanted: string) => milestones.filter((m) => m.state === wanted);
  const shown = of(state);
  const segments = STATES.map(({ value, name }) => ({ value, label: `${name} ${of(value).length}` }));
  return (
    <>
      <SegmentedControl label="Milestones by state" segments={segments} value={state} onChange={(next) => goQuery({ [STATE_PARAM]: next === 'open' ? null : next })} />
      {shown.length === 0 ? (
        <Box>
          <Blankslate icon={MilestoneIcon} heading={inRepo(state === 'open' ? 'No Open Milestones' : 'No Closed Milestones', repo)} />
        </Box>
      ) : (
        <ul className="grid gap-4 lg:grid-cols-2">
          {shown.map((m) => (
            <li key={m.id} className="min-w-0">
              <MilestoneCard milestone={m} showRepo={repo === null} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function MilestoneCard({ milestone, showRepo }: { milestone: Milestone; showRepo: boolean }) {
  return (
    <Box data-milestone={milestone.id} className="flex h-full flex-col justify-between gap-3 p-4">
      <div className="space-y-1">
        <h3 className="text-base font-semibold wrap-anywhere text-fg">
          <a href={pageHref(`milestones/${encodeURIComponent(milestone.id)}`)} className={ENTITY_LINK}>
            {milestone.title}
          </a>
        </h3>
        {showRepo && milestone.repo !== null && <p className="text-xs text-fg-muted">{milestone.repo}</p>}
        {milestone.description && <p className="line-clamp-3 text-sm wrap-anywhere whitespace-pre-line text-fg-muted">{milestone.description}</p>}
      </div>
      <MilestoneProgress milestone={milestone} />
    </Box>
  );
}
