import { PlayIcon, PulseIcon } from '@primer/octicons-react';
import type { ActivityRun, LiveRun, WorkDelivery } from '../../api/index.ts';
import { AuthorChip, AuthorName, Badge, billedWords, effortWords, ENTITY_LINK, hrefFor, inRepo, joinedFacts, Loading, pageHref, ReviewedDelivery, runAuthor, RUN_STATUS, runModelText, useChosenRepo } from '../../shared/index.ts';
import { Blankslate, Box, BoxHeader, BoxRow, Elapsed, RelativeTime, useMinute } from '../../ui/index.ts';
import { runState } from '../live/index.ts';

const text = (value: unknown) => (value === null || value === undefined || value === '' ? null : String(value));

function WorkLink({ run }: { run: ActivityRun }) {
  if (text(run['task_id'])) {
    return (
      <a href={hrefFor('task', run['task_id'])} className={`${ENTITY_LINK} block truncate`}>
        {text(run['task_title']) ?? String(run['task_id'])}
      </a>
    );
  }
  if (text(run['issue_id'])) {
    return (
      <a href={hrefFor('issue', run['issue_id'])} className={`${ENTITY_LINK} block truncate`}>
        {text(run['issue_title']) ?? String(run['issue_id'])}
      </a>
    );
  }
  if (run['delivery']) {
    return (
      <span className="block truncate">
        <ReviewedDelivery delivery={run['delivery'] as WorkDelivery} />
      </span>
    );
  }
  return <span className="block truncate text-fg-muted">no task</span>;
}

function ActivityRow({ run, liveRun, now }: { run: ActivityRun; liveRun: LiveRun | undefined; now: number }) {
  const live = run.running && liveRun ? runState(liveRun, now) : null;
  const stalled = live?.status === 'no_event' ? live : null;
  const author = runAuthor(run);
  const ranOn = joinedFacts([runModelText(run), effortWords(run['effort']), billedWords(run)]);
  return (
    <BoxRow data-run={String(run['id'])} data-running={run.running && stalled === null} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
      <AuthorChip author={author} size="medium" />
      <span className="min-w-0 self-center">
        <span className="flex min-w-0 items-center gap-1.5 font-semibold text-fg">
          <span className="max-w-1/2 shrink-0 truncate">
            <AuthorName author={author} />
          </span>
          <span aria-hidden="true" className="font-normal text-fg-muted">·</span>
          <span className="min-w-0 font-normal">
            <WorkLink run={run} />
          </span>
        </span>
        {ranOn && <span className="block break-words text-xs text-fg-muted">{ranOn}</span>}
      </span>
      <span className={RUN_STATUS}>
        {stalled ? <Badge value={stalled.status}>{stalled.words}</Badge> : <Badge value={run.running ? 'running' : (run['outcome'] ?? 'ended')} />}
        {run.running ? (
          <span className="text-sm text-fg">
            <Elapsed since={run['started_at']} />
          </span>
        ) : (
          <span>
            ended <RelativeTime value={run['ended_at']} />
          </span>
        )}
      </span>
    </BoxRow>
  );
}

/** Agent runs still running, newest first, then the most recently ended, as the record's read limits them; `runs` are the Live page's open runs, which tell a stalled run by its rule. */
export function LiveActivity({ q, runs }: { q: { data?: ActivityRun[]; error: Error | null }; runs: readonly LiveRun[] }) {
  const repo = useChosenRepo();
  const now = useMinute();
  return (
    <Box className="min-w-0" data-tour="live-activity" role="region" aria-labelledby="live-activity-heading">
      <BoxHeader className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <PulseIcon size={16} className="text-fg-muted" aria-hidden="true" />
          <h2 id="live-activity-heading" className="text-sm font-semibold text-fg">
            Live Activity
          </h2>
        </span>
        <a href={pageHref('runs')} className="text-xs tmb-link">
          View All Runs
        </a>
      </BoxHeader>
      {q.error || q.data === undefined ? (
        <div className="p-4">
          <Loading q={q}>{() => null}</Loading>
        </div>
      ) : q.data.length === 0 ? (
        <Blankslate icon={PlayIcon} heading={inRepo('No Agent Runs Yet', repo)} description="A run shows here while it runs, and after it ends." />
      ) : (
        <div>
          {q.data.map((run) => (
            <ActivityRow key={String(run['id'])} run={run} liveRun={runs.find(({ id }) => id === run['id'])} now={now} />
          ))}
        </div>
      )}
    </Box>
  );
}
