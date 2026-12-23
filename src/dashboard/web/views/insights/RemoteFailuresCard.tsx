import { useState } from 'react';
import type { InsightQuality } from '../../api/index.ts';
import { RateTile, StackedBar } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { InsightCard } from './InsightCard.tsx';
import { type InsightScope, useInsight } from './reads.ts';
import { checkCount, REMOTE_FAILURE_CHOICES, type RemoteFailureChoice, type RemoteFailuresModel, remoteFailures } from './remoteFailures.ts';
import { Remarks } from './Section.tsx';

/** How the failed checks ended: all of them, or only those our own review had passed first. */
export function RemoteFailureEndings({ model, initial = 'all' }: { model: RemoteFailuresModel; initial?: RemoteFailureChoice }) {
  const [choice, setChoice] = useState(initial);
  const { title, segments, label } = model.endings[choice];
  return (
    <div className="space-y-2" data-remote-failures={choice}>
      <div className="max-w-full overflow-x-auto p-1">
        <SegmentedControl label="Failed remote checks to show" segments={REMOTE_FAILURE_CHOICES} value={choice} onChange={setChoice} />
      </div>
      <h4 className="text-xs font-semibold text-fg">{title}</h4>
      {segments.length > 0 && <StackedBar label={label} segments={segments} format={checkCount} />}
    </div>
  );
}

export function RemoteFailuresCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  return (
    <InsightCard title="Failed remote checks" subtitle="Tasks and checks that failed on a pull request" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.remoteFailures} model={remoteFailures} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => (
        <div className="space-y-3">
          <div className="space-y-1.5" data-tasks-past-review="">
            <RateTile {...m.tasks} />
            {m.tasksReviewed && <p className="text-xs text-fg-muted">{m.tasksReviewed}.</p>}
            {m.tasksLeftOut && <p className="text-xs text-fg-muted">{m.tasksLeftOut}.</p>}
          </div>
          <RateTile {...m.passedReview} />
          <RemoteFailureEndings model={m} />
        </div>
      )}
    </InsightCard>
  );
}
