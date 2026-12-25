import { PlayIcon, PulseIcon } from '@primer/octicons-react';
import type { ActivityRun, WorkDelivery } from '../../api/index.ts';
import { Avatar, Badge, ENTITY_LINK, hrefFor, inRepo, Loading, pageHref, ReviewedDelivery, runModelText, useChosenRepo } from '../../shared/index.ts';
import { Blankslate, Box, BoxHeader, BoxRow, Elapsed, RelativeTime } from '../../ui/index.ts';

const text = (value: unknown) => (value === null || value === undefined || value === '' ? null : String(value));

/** Where a run ran, as the record has it: its host and model, or the model asked for until the host reports one; nothing when it names none of them. */
export const whereRan = (run: ActivityRun) => [text(run['host']), runModelText(run['model'], run['requested_model'])].filter((part) => part !== null).join(' · ');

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

function ActivityRow({ run }: { run: ActivityRun }) {
  const role = String(run['role'] ?? '');
  const where = whereRan(run);
  return (
    <BoxRow data-run={String(run['id'])} data-running={run.running} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
      <span className="mt-0.5">
        <Badge value={run.running ? 'running' : (run['outcome'] ?? 'ended')} />
      </span>
      <span className="min-w-0">
        <span className="flex min-w-0 items-center gap-1.5 font-semibold text-fg">
          <Avatar author={role} size="small" />
          <span className="shrink-0">{role}</span>
          <span aria-hidden="true" className="font-normal text-fg-muted">·</span>
          <span className="min-w-0 font-normal">
            <WorkLink run={run} />
          </span>
        </span>
        {where && <span className="block truncate text-xs text-fg-muted">{where}</span>}
      </span>
      <span className="col-start-2 text-xs text-fg-muted sm:col-start-auto sm:mt-0.5 sm:text-right">
        {run.running ? (
          <span className="text-sm text-fg">
            <Elapsed since={run['started_at']} />
          </span>
        ) : (
          <>
            ended <RelativeTime value={run['ended_at']} />
          </>
        )}
      </span>
    </BoxRow>
  );
}

/** Agent runs still running, newest first, then the most recently ended, as the record's read limits them. */
export function LiveActivity({ q }: { q: { data?: ActivityRun[]; error: Error | null } }) {
  const repo = useChosenRepo();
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
            <ActivityRow key={String(run['id'])} run={run} />
          ))}
        </div>
      )}
    </Box>
  );
}
