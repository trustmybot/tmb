import { useApi, type IssueDetail } from '../../api/index.ts';
import { Loading } from '../../shared/index.ts';
import { IssuePage } from './IssuePage.tsx';

export function IssueView({ id }: { id: string }) {
  const q = useApi<IssueDetail>(`issues/${id}`);
  return <Loading q={q}>{(d) => <IssuePage key={id} id={id} detail={d} />}</Loading>;
}
