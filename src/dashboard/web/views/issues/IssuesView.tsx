import { PlusIcon } from '@primer/octicons-react';
import { useRef } from 'react';
import type { Row } from '../../api/index.ts';
import { goQuery, Loading, OnceReposRead, useHashParam, useListPins, useRepoRead, useSelectedAccount } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';
import { EditedTitles } from './EditedTitles.tsx';
import { ISSUE_PINS, IssueList } from './IssueList.tsx';
import { ManageButton } from './ManageMenu.tsx';
import { NewIssue } from './NewIssue.tsx';

/** Set in the address while the New issue form is open, so a link to the list leaves the form. */
const NEW_PARAM = 'new';

/** `managing` says the Manage drawer is open over the list. */
export function IssuesView({ managing = false }: { managing?: boolean }) {
  const creating = useHashParam(NEW_PARAM) !== null;
  const q = useRepoRead<Row[]>('issues');
  const identity = useSelectedAccount();
  const pins = useListPins('issues', ISSUE_PINS);
  const list = useRef<HTMLDivElement>(null);
  if (creating) {
    return (
      <OnceReposRead>
        <NewIssue onCancel={() => goQuery({ [NEW_PARAM]: null })} />
      </OnceReposRead>
    );
  }
  const actions = (
    <div className="flex items-center gap-2">
      <Button leadingVisual={PlusIcon} className="min-h-(--tmb-ctl-h)" onClick={() => goQuery({ [NEW_PARAM]: '1' })}>
        New issue
      </Button>
      <ManageButton open={managing} />
    </div>
  );
  return (
    <div className="space-y-4">
      <EditedTitles focusAfter={() => list.current} />
      <div ref={list} role="region" aria-label="Issues" tabIndex={-1} className="outline-none">
        <Loading q={identity.isPending ? { error: q.error } : q}>{(rows) => <IssueList rows={rows} pins={pins} action={actions} account={identity.data?.account} />}</Loading>
      </div>
    </div>
  );
}
