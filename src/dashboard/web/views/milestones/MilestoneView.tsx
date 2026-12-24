import { IssueOpenedIcon } from '@primer/octicons-react';
import { type MilestoneDetail, useApi } from '../../api/index.ts';
import { BackButton, Badge, DataTable, hrefFor, Loading } from '../../shared/index.ts';
import { Blankslate } from '../../ui/index.ts';
import { ISSUE_COLUMNS, issueTone, MILESTONE_STATE_PARAM } from '../issues/index.ts';
import { MilestoneDue } from './MilestoneDue.tsx';
import { MilestoneProgress } from './MilestoneProgress.tsx';

const MILESTONE_ISSUE_COLUMNS = ISSUE_COLUMNS.filter((column) => column.key !== 'milestone');

export function MilestoneView({ id }: { id: string }) {
  const q = useApi<MilestoneDetail>(`milestones/${encodeURIComponent(id)}`);
  const closed = q.data?.milestone.state === 'closed';
  return (
    <div className="space-y-6">
      <BackButton page="milestones" params={closed ? { [MILESTONE_STATE_PARAM]: 'closed' } : undefined} />
      <Loading q={q}>{(detail) => <MilestonePage detail={detail} />}</Loading>
    </div>
  );
}

function MilestonePage({ detail: { milestone, issues } }: { detail: MilestoneDetail }) {
  return (
    <>
      <div className="space-y-3 border-b border-(--borderColor-default) pb-4">
        <h2 className="text-2xl leading-tight wrap-anywhere text-fg md:text-[32px]">{milestone.title}</h2>
        <Badge value={milestone.state} size="medium">{milestone.state === 'open' ? 'Open' : 'Closed'}</Badge>
        <MilestoneDue milestone={milestone} />
        {milestone.description && <p className="max-w-prose text-sm wrap-anywhere whitespace-pre-line text-fg">{milestone.description}</p>}
        <MilestoneProgress milestone={milestone} />
      </div>
      <DataTable
        rows={issues}
        columns={MILESTONE_ISSUE_COLUMNS}
        filter={false}
        compact
        rowTone={issueTone}
        onRowClick={(r) => (window.location.hash = hrefFor('issue', r['id']))}
        empty={<Blankslate icon={IssueOpenedIcon} heading="No Issues in This Milestone" />}
      />
    </>
  );
}
