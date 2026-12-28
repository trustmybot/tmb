import type { ReactNode } from 'react';
import type { LiveRun, LiveSession } from '../../api/index.ts';
import { agentAuthor, AuthorChip, AuthorName, Badge, billedWords, capitalized, effortWords, ENTITY_LINK, hrefFor, joinedFacts, PLANNER, ReviewedDelivery, RUN_STATUS, runModelText, SessionName, sessionWords } from '../../shared/index.ts';
import { Box, BoxHeader, BoxRow, Elapsed, RelativeTime } from '../../ui/index.ts';
import { runState } from './runState.ts';

const MODEL_NOT_RECORDED = 'model not recorded';
const NO_REPO_LABEL = 'No repo';
const PROJECT_ROOT = '.';
const ROOT_FOLDER_LABEL = 'Whole workspace';
const CONNECTED_LABEL = 'Connected';
const RECENT_EVENT_LABEL = 'Recent event';
const LIVE_SIGNALS = {
  connection: { label: CONNECTED_LABEL, title: 'Its connection to tmb is open on this machine' },
  recent_event: { label: RECENT_EVENT_LABEL, title: 'No connection can be told for it; the record has a recent event of it' },
} as const;

/** Where the session works: its launch folder, then its repos. A project of one repo is no workspace and its root is the usual place, so the root goes unsaid there. */
function placeWords({ launch_folder: folder, repos }: LiveSession, inWorkspace: boolean): string[] {
  const worked = repos.length > 0 ? [repos.join(', ')] : [];
  if (folder === null) return worked.length > 0 ? worked : [NO_REPO_LABEL];
  if (folder === PROJECT_ROOT) return inWorkspace ? [ROOT_FOLDER_LABEL, ...worked] : worked;
  return [`Folder ${folder}`, ...worked];
}

function RunRow({ run, now }: { run: LiveRun; now: number }) {
  const { status, words } = runState(run, now);
  const author = agentAuthor({ role: run.role, host: run.host, session: run.author_session, ranOn: run, words: capitalized(run.role) });
  const ranOn = joinedFacts([runModelText(run) ?? MODEL_NOT_RECORDED, effortWords(run.effort), billedWords(run)]);
  return (
    <BoxRow
      data-live-run={run.id}
      data-run-state={status}
      data-hover-highlight-tone={status === 'running' ? 'run' : undefined}
      className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2.5 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
    >
      <span className="flex w-10 justify-center">
        <AuthorChip author={author} />
      </span>
      <span className="min-w-0">
        <span className="flex min-w-0 items-center gap-1.5 font-semibold text-fg">
          <span className="max-w-1/2 shrink-0 truncate">
            <AuthorName author={author} />
          </span>
          <span aria-hidden="true" className="font-normal text-fg-muted">·</span>
          {run.delivery ? (
            <span className="min-w-0 truncate font-normal">
              <ReviewedDelivery delivery={run.delivery} />
            </span>
          ) : run.task_id === null ? (
            <span className="min-w-0 truncate font-normal text-fg-muted">no task</span>
          ) : (
            <a href={hrefFor('task', run.task_id)} className={`${ENTITY_LINK} min-w-0 truncate font-normal`}>
              {run.task_title || run.task_id}
            </a>
          )}
        </span>
        <span className="block break-words text-xs text-fg-muted">{ranOn}</span>
        {run.issue_id !== null && (
          <a href={hrefFor('issue', run.issue_id)} className={`${ENTITY_LINK} block truncate text-xs`} title="Issue">
            {run.issue_title || run.issue_id}
          </a>
        )}
      </span>
      <span className={RUN_STATUS}>
        <Badge value={status}>{words}</Badge>
        <span className="text-sm text-fg" title="Hours and minutes since it started">
          <Elapsed since={run.started_at} />
        </span>
      </span>
    </BoxRow>
  );
}

/** `logo` stands beside both rows of the card's heading, `heading`, then `note`; `status` at the heading's right end, or under it on a narrow page. */
function RunCard({ logo, heading, note, status, runs, now }: { logo?: ReactNode; heading: ReactNode; note: ReactNode; status?: ReactNode; runs: readonly LiveRun[]; now: number }) {
  return (
    <Box className="min-w-0" data-live-session="">
      <BoxHeader className="flex items-center gap-2.5">
        {logo}
        <div className="flex min-w-0 flex-1 flex-col gap-x-3 gap-y-1 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1 space-y-1">
            {heading}
            <p className="text-xs text-fg-muted">{note}</p>
          </div>
          {status}
        </div>
      </BoxHeader>
      {runs.length === 0 ? <BoxRow className="text-sm text-fg-muted">No agent is running under it.</BoxRow> : runs.map((run) => <RunRow key={run.id} run={run} now={now} />)}
    </Box>
  );
}

export function SessionCard({ session, runs, now, inWorkspace }: { session: LiveSession; runs: readonly LiveRun[]; now: number; inWorkspace: boolean }) {
  const at = new Date(now);
  const isPlanner = session.role === PLANNER;
  const place = [...(isPlanner ? [] : [capitalized(session.role)]), ...placeWords(session, inWorkspace)];
  const facts = joinedFacts([...place, billedWords(session.ran_on ?? session)]);
  const signal = session.live_by === null ? null : LIVE_SIGNALS[session.live_by];
  return (
    <RunCard
      logo={<AuthorChip author={agentAuthor({ role: session.role, host: session.host, session, ranOn: session.ran_on })} size="medium" />}
      heading={<h3 className="break-words text-sm font-semibold text-fg">{isPlanner ? sessionWords(session) : <SessionName session={session} />}</h3>}
      status={
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 empty:hidden">
          {signal !== null && (
            <span title={signal.title} data-live-by={session.live_by}>
              <Badge value={session.live_by}>{signal.label}</Badge>
            </span>
          )}
          {session.ended_at !== null && <Badge value="ended">Session ended</Badge>}
        </div>
      }
      note={
        <>
          {facts && `${facts} · `}started <RelativeTime value={session.started_at} now={at} /> · last event <RelativeTime value={session.last_event_at} now={at} />
        </>
      }
      runs={runs}
      now={now}
    />
  );
}

export function NoSessionCard({ runs, now }: { runs: readonly LiveRun[]; now: number }) {
  return <RunCard heading={<h3 className="text-sm font-semibold text-fg">No session recorded</h3>} note="The record names no session for these runs." runs={runs} now={now} />;
}
