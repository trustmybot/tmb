import type { Row } from '../../api/index.ts';
import { Loading, useHashParam, useRepoRead } from '../../shared/index.ts';
import { IssueList } from './IssueList.tsx';

export function IssuesView() {
  const q = useRepoRead<Row[]>('issues');
  const state = useHashParam('state') === 'closed' ? 'closed' : 'open';
  const milestone = useHashParam('milestone') || null;
  return <Loading q={q}>{(rows) => <IssueList rows={rows} state={state} milestone={milestone} />}</Loading>;
}
