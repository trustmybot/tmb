import type { Row } from '../../api/index.ts';
import { Loading, useRepoRead } from '../../shared/index.ts';
import { IssueList } from './IssueList.tsx';

export function IssuesView() {
  const q = useRepoRead<Row[]>('issues');
  return <Loading q={q}>{(rows) => <IssueList rows={rows} />}</Loading>;
}
