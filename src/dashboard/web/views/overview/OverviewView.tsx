import type { ActivityRun, AttentionEntry, Row, Summary } from '../../api/index.ts';
import { Loading, useRepoRead } from '../../shared/index.ts';
import { Overview } from './Overview.tsx';

export function OverviewView() {
  const summary = useRepoRead<Summary>('summary');
  const issues = useRepoRead<Row[]>('issues');
  const attention = useRepoRead<AttentionEntry[]>('needs-attention');
  const activity = useRepoRead<ActivityRun[]>('live-activity');
  return (
    <div className="min-w-0 space-y-6">
      <Loading q={summary}>{(s) => <Overview summary={s} issues={{ data: issues.data, error: issues.error }} attention={{ data: attention.data, error: attention.error }} activity={{ data: activity.data, error: activity.error }} />}</Loading>
    </div>
  );
}
