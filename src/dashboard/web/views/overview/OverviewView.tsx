import { type ActivityRun, type AttentionEntry, useApi, type Row, type Summary } from '../../api/index.ts';
import { Loading } from '../../shared/index.ts';
import { Overview } from './Overview.tsx';

export function OverviewView() {
  const summary = useApi<Summary>('summary');
  const issues = useApi<Row[]>('issues');
  const attention = useApi<AttentionEntry[]>('needs-attention');
  const activity = useApi<ActivityRun[]>('live-activity');
  return (
    <div className="min-w-0 space-y-6">
      <Loading q={summary}>{(s) => <Overview summary={s} issues={{ data: issues.data, error: issues.error }} attention={{ data: attention.data, error: attention.error }} activity={{ data: activity.data, error: activity.error }} />}</Loading>
    </div>
  );
}
