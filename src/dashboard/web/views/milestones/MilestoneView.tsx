import { ArrowLeftIcon, IssueOpenedIcon } from '@primer/octicons-react';
import { type MilestoneDetail, useApi } from '../../api/index.ts';
import { Badge, DataTable, hrefFor, Loading, pageHref } from '../../shared/index.ts';
import { Blankslate } from '../../ui/index.ts';
import { ISSUE_COLUMNS, issueTone } from '../issues/index.ts';
import { MilestoneDue } from './MilestoneDue.tsx';
import { MilestoneProgress } from './MilestoneProgress.tsx';

const MILESTONE_ISSUE_COLUMNS = ISSUE_COLUMNS.filter((column) => column.key !== 'milestone');

export function MilestoneView({ id }: { id: string }) {
  const q = useApi<MilestoneDetail>(`milestones/${encodeURIComponent(id)}`);
  const closed = q.data?.milestone.state === 'closed';
  return (
    <div className="space-y-6">
      <a href={pageHref('milestones', closed ? { state: 'closed' } : {})} className="tmb-link inline-flex items-center gap-1 text-sm">
        <ArrowLeftIcon size={16} aria-hidden="true" />
        All milestones
      </a>
      <Loading q={q}>{(detail) => <MilestonePage detail={detail} />}</Loading>
    </div>
  );
}

function MilestonePage({ detail: { milestone, issues } }: { detail: MilestoneDetail }) {
  return (
    <>
      <div data-tour="milestones" className="space-y-3 border-b border-(--borderColor-default) pb-4">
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
