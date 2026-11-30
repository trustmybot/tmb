import { useApi, type Row, type Summary } from '../../api/index.ts';
import { Loading } from '../../shared/index.ts';
import { Overview } from './Overview.tsx';

export function OverviewView() {
  const summary = useApi<Summary>('summary');
  const issues = useApi<Row[]>('issues');
  return (
    <div className="min-w-0 space-y-6">
      <Loading q={summary}>{(s) => <Overview summary={s} issues={{ data: issues.data, error: issues.error }} />}</Loading>
    </div>
  );
}
