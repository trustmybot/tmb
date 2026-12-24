import { PlusIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { goQuery, ISSUES_VIEW_PARAM, Loading, PINNED_VIEW, useHashParam, useListPins, useRepoFilter, useRepoRead, useSelectedAccount } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';
import { ISSUE_PINS, IssueList } from './IssueList.tsx';
import { NewIssue } from './NewIssue.tsx';
import { PinnedIssues } from './PinnedIssues.tsx';

/** Set in the address while the New issue form is open, so a link to the list leaves the form. */
const NEW_PARAM = 'new';

export function IssuesView() {
  const creating = useHashParam(NEW_PARAM) !== null;
  const pinnedOnly = useHashParam(ISSUES_VIEW_PARAM) === PINNED_VIEW;
  const filter = useRepoFilter();
  const q = useRepoRead<Row[]>('issues');
  const identity = useSelectedAccount();
  const pins = useListPins('issues', ISSUE_PINS);
  if (creating) return filter.ready ? <NewIssue onCancel={() => goQuery({ [NEW_PARAM]: null })} /> : null;
  const newIssue = (
    <Button leadingVisual={PlusIcon} className="min-h-(--tmb-ctl-h)" onClick={() => goQuery({ [NEW_PARAM]: '1' })}>
      New issue
    </Button>
  );
  if (pinnedOnly) return <PinnedIssues pins={pins} action={newIssue} />;
  return <Loading q={identity.isPending ? { error: q.error } : q}>{(rows) => <IssueList rows={rows} pins={pins} action={newIssue} account={identity.data?.account} />}</Loading>;
}
