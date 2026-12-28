import { PlusIcon } from '@primer/octicons-react';
import { useRef } from 'react';
import type { Row } from '../../api/index.ts';
import { goQuery, ICON_BUTTON, Loading, OnceReposRead, useHashParam, useListPins, useRepoRead, useSelectedAccount } from '../../shared/index.ts';
import { EditedTitles } from './EditedTitles.tsx';
import { ISSUE_PINS, IssueList } from './IssueList.tsx';
import { ManageButton } from './ManageMenu.tsx';
import { NewIssue } from './NewIssue.tsx';

/** Set in the address while the New issue form is open, so a link to the list leaves the form. */
const NEW_PARAM = 'new';

const NEW_ISSUE = 'New issue';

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
    <>
      <button type="button" className={ICON_BUTTON} aria-label={NEW_ISSUE} title={NEW_ISSUE} onClick={() => goQuery({ [NEW_PARAM]: '1' })}>
        <PlusIcon size={16} aria-hidden="true" />
      </button>
      <ManageButton open={managing} />
    </>
  );
  return (
    <div className="space-y-4">
      <EditedTitles focusAfter={() => list.current} />
      <div ref={list} role="region" aria-label="Issues" tabIndex={-1} className="outline-none">
        <Loading q={identity.isPending ? { error: q.error } : q}>{(rows) => <IssueList rows={rows} pins={pins} actions={actions} account={identity.data?.account} />}</Loading>
      </div>
    </div>
  );
}
