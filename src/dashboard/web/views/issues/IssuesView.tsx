import { useState } from 'react';
import { PlusIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { Loading, useListPins, useRepoRead } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';
import { ISSUE_PINS, IssueList } from './IssueList.tsx';
import { NewIssue } from './NewIssue.tsx';

export function IssuesView() {
  const [creating, setCreating] = useState(false);
  const q = useRepoRead<Row[]>('issues');
  const pins = useListPins('issues', ISSUE_PINS);
  if (creating) return <NewIssue onCancel={() => setCreating(false)} />;
  const create = (
    <Button leadingVisual={PlusIcon} className="min-h-(--tmb-ctl-h)" onClick={() => setCreating(true)}>
      New issue
    </Button>
  );
  return <Loading q={q}>{(rows) => <IssueList rows={rows} pins={pins} action={create} />}</Loading>;
}
