import type { ActivityRun, AttentionEntry, LiveWork, Row, Summary } from '../../api/index.ts';
import { Loading, useAccountRepoRead, useRepoRead } from '../../shared/index.ts';
import { Overview } from './Overview.tsx';

export function OverviewView() {
  const summary = useRepoRead<Summary>('summary');
  const live = useRepoRead<LiveWork>('live');
  const issues = useRepoRead<Row[]>('issues');
  const attention = useAccountRepoRead<AttentionEntry[]>('needs-attention');
  const activity = useRepoRead<ActivityRun[]>('live-activity');
  return (
    <div className="min-w-0 space-y-6">
      <Loading q={summary}>
        {(s) => (
          <Loading q={{ data: live.data, error: live.error }}>
            {(work) => <Overview summary={s} runs={work.runs} issues={{ data: issues.data, error: issues.error }} attention={{ data: attention.data, error: attention.error }} activity={{ data: activity.data, error: activity.error }} />}
          </Loading>
        )}
      </Loading>
    </div>
  );
}
