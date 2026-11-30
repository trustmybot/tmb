import { useApi, type Row } from '../../api/index.ts';
import { Loading, useHashParam } from '../../shared/index.ts';
import { IssueList } from './IssueList.tsx';

export function IssuesView() {
  const q = useApi<Row[]>('issues');
  const state = useHashParam('state') === 'closed' ? 'closed' : 'open';
  const milestone = useHashParam('milestone') || null;
  return <Loading q={q}>{(rows) => <IssueList rows={rows} state={state} milestone={milestone} />}</Loading>;
}
