import { Fragment, useId, useState } from 'react';
import type { InsightQuality } from '../../api/index.ts';
import { ENTITY_LINK, HelpToggletip, hrefFor, LoadMoreOnScroll } from '../../shared/index.ts';
import { RateTile, StackedBar } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { exactCount } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { type InsightScope, useInsight } from './reads.ts';
import { checkCount, type RateSentence, REMOTE_FAILURE_CHOICES, type RemoteFailureChoice, type RemoteFailuresModel, remoteFailures, type RepeatedCheck } from './remoteFailures.ts';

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

/** How many pull requests the list shows at first, and adds each time its end comes near: two boxes full. */
const PAGE = 16;

function FailedCheck({ check: { name, times, url } }: { check: RepeatedCheck }) {
  return (
    <>
      {url === null ? name : <a href={url} {...REMOTE_LINK}>{name}</a>}
      {times > 1 && `, ${exactCount(times)} times`}
    </>
  );
}

/** Every pull request our own review had passed before a remote check failed on it, in a box about eight of them high. */
export function EscapesToCi({ escapes }: Pick<RemoteFailuresModel, 'escapes'>) {
  const [shown, setShown] = useState(PAGE);
  const titleId = useId();
  return (
    <section className="space-y-2 text-xs" data-escapes={escapes.pullRequests.length}>
      <h4 id={titleId} className="font-semibold text-fg">{escapes.title}</h4>
      {escapes.pullRequests.length > 0 && (
        <div data-escapes-box="" className="max-h-96 overflow-y-auto rounded-control border border-(--tmb-line) px-3">
          <ul aria-labelledby={titleId} className="divide-y divide-(--tmb-line)">
            {escapes.pullRequests.slice(0, shown).map((pull) => (
              <li key={pull.id} className="min-w-0 py-1.5" data-escape={pull.url}>
                <a href={hrefFor('pull_request', pull.id)} className={`${ENTITY_LINK} break-words`}>
                  {pull.title}
                </a>
                <p className="text-fg-muted">
                  Reviewed {pull.reviewed}. Failed:{' '}
                  {pull.checks.map((check, i) => (
                    <Fragment key={check.name}>
                      {i > 0 && '; '}
                      <FailedCheck check={check} />
                    </Fragment>
                  ))}
                </p>
              </li>
            ))}
          </ul>
          {shown < escapes.pullRequests.length && <LoadMoreOnScroll key={shown} onMore={() => setShown(shown + PAGE)} />}
        </div>
      )}
    </section>
  );
}

function Sentence({ rate: { share, words } }: { rate: RateSentence }) {
  return (
    <p>
      {share && <span className="font-semibold text-fg tabular-nums">{share} </span>}
      {words}
    </p>
  );
}

/** The headline rate, of passed pull request reviews, and the other two as a sentence each. */
export function RemoteFailureRates({ model, choice }: { model: RemoteFailuresModel; choice: RemoteFailureChoice }) {
  return (
    <>
      <RateTile {...model.pullRequestReviews[choice]} />
      <div className="space-y-1.5 text-xs text-fg-muted" data-other-rates="">
        <Sentence rate={model.tasks} />
        <Sentence rate={model.passedReview} />
      </div>
    </>
  );
}

/** The card's figures, with the control that has its headline and its endings count every failure or only those our own review had passed. */
export function RemoteFailureFigures({ model, initial = 'all' }: { model: RemoteFailuresModel; initial?: RemoteFailureChoice }) {
  const [choice, setChoice] = useState(initial);
  return (
    <div className="space-y-3">
      <div className="flex">
        <SegmentedControl label="Failed remote checks to count" segments={REMOTE_FAILURE_CHOICES} value={choice} onChange={setChoice} />
      </div>
      <RemoteFailureRates model={model} choice={choice} />
      <RemoteFailureEndings model={model} choice={choice} />
      <EscapesToCi escapes={model.escapes} />
    </div>
  );
}

const COUNTING = 'How this is counted';

export const CountingHelp = ({ counting }: Pick<RemoteFailuresModel, 'counting'>) => (
  <div className="flex items-center gap-2 text-xs text-fg-muted">
    <HelpToggletip term={COUNTING} text={counting} />
    <span aria-hidden="true">{COUNTING}</span>
  </div>
);

export function RemoteFailuresCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightQuality>('quality', scope);
  const model = q.data && remoteFailures(q.data);
  return (
    <InsightCard title="Failed remote checks" subtitle="Passed reviews, tasks and checks that failed on a pull request" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.remoteFailures} model={remoteFailures} controls={model && !model.empty && <CountingHelp counting={model.counting} />}>
      {(m) => <RemoteFailureFigures model={m} />}
    </InsightCard>
  );
}
