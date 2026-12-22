import type { Row } from '../../api/index.ts';
import { Loading, useListPins, useRepoRead } from '../../shared/index.ts';
import { ISSUE_PINS, IssueList } from './IssueList.tsx';

export function IssuesView() {
  const q = useRepoRead<Row[]>('issues');
  const pins = useListPins('issues', ISSUE_PINS);
  return <Loading q={q}>{(rows) => <IssueList rows={rows} pins={pins} />}</Loading>;
}
