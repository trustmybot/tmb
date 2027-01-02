import { GitPullRequestIcon, IssueOpenedIcon } from '@primer/octicons-react';
import { useEffectEvent, useId, useLayoutEffect, useRef } from 'react';
import { type IssueDetail, useApi } from '../../api/index.ts';
import { capitalized, ENTITY_LINK, hrefFor, Loading, StatusCircle, statusLook } from '../../shared/index.ts';
import { Button, Markdown, RelativeTime } from '../../ui/index.ts';
import { bringToTop } from './keptPlace.ts';
import { type Entry, goalOf } from './projectWords.ts';
import { keepingAnswer, RefreshFailed } from './RefreshFailed.tsx';

const PART_NAME = 'text-xs font-semibold text-fg-muted';
/** Keeps the headings of a goal or a decision no larger than the text they stand in. */
const TEXT = 'wrap-anywhere [&_:is(h1,h2,h3,h4)]:mt-3 [&_:is(h1,h2,h3,h4)]:mb-1 [&_:is(h1,h2,h3,h4)]:border-0 [&_:is(h1,h2,h3,h4)]:p-0 [&_:is(h1,h2,h3,h4)]:text-sm';

/** What an issue is for and what was decided on it, newest first. */
function IssueContext({ id, title, onShown }: { id: string; title: string | null; onShown: () => void }) {
  const q = useApi<IssueDetail>(`issues/${encodeURIComponent(id)}`);
  const shown = useEffectEvent(onShown);
  useLayoutEffect(() => shown(), [q.isPending]);
  return (
    <div className="min-w-0 space-y-3" data-live-context={id}>
      {title !== null && <p className="font-semibold wrap-anywhere">{title}</p>}
      <RefreshFailed reads={[q]} />
      <Loading q={keepingAnswer(q)}>
        {({ issue, comments }) => {
          const goal = goalOf(String(issue['body'] ?? ''));
          const at = (row: (typeof comments)[number]) => String(row['remote_created_at'] ?? row['created_at']);
          const decisions = comments.filter((row) => row['kind'] === 'decision').reverse().sort((a, b) => Date.parse(at(b)) - Date.parse(at(a)));
          return (
            <>
              <div className="space-y-1">
                <p className={PART_NAME}>Goal</p>
                {goal === '' ? <p className="text-fg-muted">No goal is written.</p> : <Markdown className={TEXT}>{goal}</Markdown>}
              </div>
              <div className="space-y-1">
                <p className={PART_NAME}>{decisions.length === 0 ? 'Decisions' : `Decisions (${decisions.length})`}</p>
                {decisions.length === 0 ? (
                  <p className="text-fg-muted">No decision is recorded.</p>
                ) : (
                  <ol className="space-y-3">
                    {decisions.map((row) => (
                      <li key={String(row['id'])}>
                        <span className="text-xs text-fg-muted"><RelativeTime value={at(row)} /></span>
                        <Markdown className={TEXT}>{String(row['body'] ?? '')}</Markdown>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </>
          );
        }}
      </Loading>
      <Button size="small" leadingVisual={IssueOpenedIcon} href={hrefFor('issue', id)}>
        Open the issue
      </Button>
    </div>
  );
}

function EntryContext({ entry: { issues, pullRequestId }, onShown }: { entry: Entry; onShown: () => void }) {
  return (
    <div className="divide-y divide-(--tmb-line) rounded-inner border border-(--tmb-line) bg-(--tmb-field) p-3 text-sm *:py-4 *:first:pt-0 *:last:pb-0" data-scrollspy-skip="">
      {pullRequestId !== null && (
        <div className="space-y-3">
          {issues.length === 0 && <p className="text-fg-muted">It serves no issue in the record.</p>}
          <Button size="small" leadingVisual={GitPullRequestIcon} href={hrefFor('pull_request', pullRequestId)}>
            Open the pull request
          </Button>
        </div>
      )}
      {issues.map(({ id, title }) => (
        <IssueContext key={id} id={id} title={pullRequestId === null ? null : title} onShown={onShown} />
      ))}
    </div>
  );
}

/** What stands at the line's right end: when it merged, or its priority and milestone. */
function Aside({ entry: { mergedAt, priority, milestone }, now }: { entry: Entry; now: number }) {
  if (mergedAt !== null) return <>Merged <RelativeTime value={mergedAt} now={new Date(now)} /></>;
  return [...(priority === null ? [] : [`${capitalized(priority)} priority`]), ...(milestone === null ? [] : [milestone])].join(' · ');
}

/** One line of a group, which opens in place to what it is for. The button lies under the whole line, and the record its reason names is a link over it. */
export function WorkItem({ entry, isOpen, onToggle, now }: { entry: Entry; isOpen: boolean; onToggle: () => void; now: number }) {
  const contextId = useId();
  const line = useRef<HTMLLIElement>(null);
  const isOpenedHere = useRef(false);
  /** Follows what the reader opened as its text comes in, never an item that a refresh put in another group. */
  const bringInView = () => {
    if (isOpenedHere.current) bringToTop(line.current!);
  };
  const opened = useEffectEvent(bringInView);
  useLayoutEffect(() => opened(), [isOpen]);
  return (
    <li ref={line} className="border-t border-(--tmb-line) first:border-t-0" data-live-item={entry.id}>
      <div data-hover-highlight-row="" data-hover-highlight-tone={statusLook(entry.status).tone} className="relative grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2.5 gap-y-0.5 px-4 py-2 text-sm @lg:grid-cols-[auto_minmax(0,1fr)_auto]">
        <span className="flex h-[1lh] items-center">
          <StatusCircle status={entry.status} />
        </span>
        <span className="min-w-0">
          <button
            type="button"
            aria-expanded={isOpen}
            aria-controls={isOpen ? contextId : undefined}
            onClick={(e) => {
              // Safari gives a pressed button no focus, and a refresh that removes the item hands its focus on.
              e.currentTarget.focus({ preventScroll: true });
              isOpenedHere.current = !isOpen;
              onToggle();
            }}
            className="tmb-live-row-button block w-full cursor-pointer text-left font-semibold wrap-anywhere text-fg outline-none after:absolute after:inset-0 after:rounded-inner focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-(--tmb-teal)"
          >
            {entry.title}
          </button>
          {entry.reason !== null && (
            <span className="block text-xs wrap-anywhere text-fg-muted">
              {entry.reason.words}
              {entry.reason.named !== null && (
                <>
                  {' '}
                  <a href={entry.reason.named.href} className={`${ENTITY_LINK} relative`}>
                    {entry.reason.named.text}
                  </a>
                </>
              )}
            </span>
          )}
        </span>
        <span className="col-start-2 text-xs text-fg-muted empty:hidden @lg:col-start-3 @lg:max-w-56 @lg:text-right @lg:leading-5">
          <Aside entry={entry} now={now} />
        </span>
      </div>
      {isOpen && (
        <div id={contextId} className="px-4 pt-1 pb-3 @lg:pl-10.5">
          <EntryContext entry={entry} onShown={bringInView} />
        </div>
      )}
    </li>
  );
}
