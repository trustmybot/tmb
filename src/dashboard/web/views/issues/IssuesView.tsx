import { useState } from 'react';
import { ListUnorderedIcon, MilestoneIcon, PlusIcon, TagIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { Loading, pageHref, useListPins, useRepoRead } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';
import { ISSUE_PINS, IssueList } from './IssueList.tsx';
import { NewIssue } from './NewIssue.tsx';

export function IssuesView() {
  const [creating, setCreating] = useState(false);
  const q = useRepoRead<Row[]>('issues');
  const pins = useListPins('issues', ISSUE_PINS);
  if (creating) return <NewIssue onCancel={() => setCreating(false)} />;
  const actions = (
    <div data-tour="issue-pages" className="flex flex-wrap gap-2">
      <Button href={pageHref('labels')} leadingVisual={TagIcon} className="min-h-(--tmb-ctl-h)">
        Labels
      </Button>
      <Button href={pageHref('types')} leadingVisual={ListUnorderedIcon} className="min-h-(--tmb-ctl-h)">
        Types
      </Button>
      <Button href={pageHref('milestones')} leadingVisual={MilestoneIcon} className="min-h-(--tmb-ctl-h)">
        Milestones
      </Button>
      <Button leadingVisual={PlusIcon} className="min-h-(--tmb-ctl-h)" onClick={() => setCreating(true)}>
        New issue
      </Button>
    </div>
  );
  return <Loading q={q}>{(rows) => <IssueList rows={rows} pins={pins} action={actions} />}</Loading>;
}
