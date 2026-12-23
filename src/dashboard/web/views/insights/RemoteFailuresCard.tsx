import { useState } from 'react';
import type { InsightQuality } from '../../api/index.ts';
import { Badge, ENTITY_LINK } from '../../shared/index.ts';
import { RateTile, StackedBar } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { InsightCard } from './InsightCard.tsx';
import { dayWords, localToday } from './period.ts';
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

const REMOTE_LINK = { target: '_blank', rel: 'noreferrer noopener', className: `${ENTITY_LINK} break-words` };

/** Every pull request our own review had passed before a remote check failed on it. */
export function EscapesToCi({ escapes }: Pick<RemoteFailuresModel, 'escapes'>) {
  return (
    <section className="space-y-2 text-xs" data-escapes={escapes.pullRequests.length}>
      <h4 className="font-semibold text-fg">{escapes.title}</h4>
      <ul className="space-y-2">
        {escapes.pullRequests.map((pull) => (
          <li key={pull.url} className="min-w-0 space-y-0.5" data-escape={pull.url}>
            <a href={pull.url} {...REMOTE_LINK}>
              {pull.title}
            </a>
            <p className="text-fg-muted">
              Local review: <Badge value={pull.verdict} /> {dayWords(localToday(new Date(pull.reviewedAt)))}
            </p>
            <p className="text-fg-muted">
              Failed remote {pull.checks.length === 1 ? 'check' : 'checks'}:{' '}
              {pull.checks.map((check, i) => (
                <span key={check.id}>
                  {i > 0 && ', '}
                  {check.url === null ? check.name : <a href={check.url} {...REMOTE_LINK}>{check.name}</a>}
                </span>
              ))}
            </p>
          </li>
        ))}
      </ul>
    </section>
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
          <EscapesToCi escapes={m.escapes} />
          <RemoteFailureEndings model={m} />
        </div>
      )}
    </InsightCard>
  );
}
