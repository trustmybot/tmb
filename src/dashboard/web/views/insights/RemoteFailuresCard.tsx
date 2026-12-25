import { useState } from 'react';
import type { InsightQuality } from '../../api/index.ts';
import { Badge, ENTITY_LINK, hrefFor } from '../../shared/index.ts';
import { RateTile, rateWords, StackedBar } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { InsightCard } from './InsightCard.tsx';
import { dayWords, localToday } from './period.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { checkCount, REMOTE_FAILURE_CHOICES, type RemoteFailureChoice, type RemoteFailuresModel, remoteFailures } from './remoteFailures.ts';
import { Remarks } from './Section.tsx';

/** How the failed checks ended: all of them, or only those our own review had passed first. */
export function RemoteFailureEndings({ model, choice }: { model: RemoteFailuresModel; choice: RemoteFailureChoice }) {
  const { title, segments, label } = model.endings[choice];
  return (
    <div className="space-y-2" data-remote-failures={choice}>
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
            <a href={hrefFor('pull_request', pull.id)} className={`${ENTITY_LINK} break-words`}>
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

/** The headline rate, of passed pull request reviews, and the task rate below it in small text. */
export function RemoteFailureRates({ model, choice }: { model: RemoteFailuresModel; choice: RemoteFailureChoice }) {
  const { rate, pullRequests } = model.pullRequestReviews[choice];
  return (
    <>
      <div className="space-y-1.5" data-pull-request-reviews-passed="">
        <RateTile {...rate} />
        {pullRequests && <p className="text-xs text-fg-muted">{pullRequests}.</p>}
      </div>
      <div role="group" aria-label={model.tasks.title} className="space-y-1.5 text-xs text-fg-muted" data-tasks-past-review="">
        <p>
          {model.tasks.title}
          {model.tasksShare && <>: <span className="font-semibold text-fg tabular-nums">{model.tasksShare}</span></>}
        </p>
        <p>{rateWords(model.tasks)}</p>
        {model.tasks.interval && <p data-interval="">{model.tasks.interval}</p>}
        {model.tasksReviewed && <p>{model.tasksReviewed}.</p>}
        {model.tasksLeftOut && <p>{model.tasksLeftOut}.</p>}
      </div>
    </>
  );
}

/** The card's figures, with the control that has its headline and its endings count every failure or only those our own review had passed. */
export function RemoteFailureFigures({ model, initial = 'all' }: { model: RemoteFailuresModel; initial?: RemoteFailureChoice }) {
  const [choice, setChoice] = useState(initial);
  return (
    <div className="space-y-3">
      <div className="max-w-full overflow-x-auto p-1">
        <SegmentedControl label="Failed remote checks to count" segments={REMOTE_FAILURE_CHOICES} value={choice} onChange={setChoice} />
      </div>
      <RemoteFailureRates model={model} choice={choice} />
      <RateTile {...model.passedReview} />
      <EscapesToCi escapes={model.escapes} />
      <RemoteFailureEndings model={model} choice={choice} />
    </div>
  );
}

export function RemoteFailuresCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  return (
    <InsightCard title="Failed remote checks" subtitle="Passed reviews, tasks and checks that failed on a pull request" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.remoteFailures} model={remoteFailures} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <RemoteFailureFigures model={m} />}
    </InsightCard>
  );
}
