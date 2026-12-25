import { DeviceDesktopIcon, GitPullRequestIcon, PlayIcon, PulseIcon, TasklistIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import type { LiveSession, LiveWork } from '../../api/index.ts';
import { Badge, inRepo, pageHref, type Stat, StatTiles, useChosenRepo } from '../../shared/index.ts';
import { Blankslate, Box, Disclosure, RelativeTime, useMinute } from '../../ui/index.ts';
import { LiveTasks } from './LiveTasks.tsx';
import { runningCount } from './runState.ts';
import { NoSessionCard, SessionCard } from './SessionCard.tsx';

const OPEN_TASKS_LABEL = 'Open Tasks';
const NOT_LIVE_LABEL = 'Not live';

const liveStats = (work: LiveWork, now: number): Stat[] => [
  { label: 'Live Sessions', value: work.sessions.filter((session) => session.live).length, href: pageHref('runs'), icon: DeviceDesktopIcon, iconClass: 'text-fg-muted' },
  { label: 'Runs Running', value: runningCount(work.runs, now), href: pageHref('runs'), icon: PlayIcon, iconClass: 'text-(--fgColor-attention)' },
  { label: OPEN_TASKS_LABEL, value: work.tasks.length, href: pageHref('tasks'), icon: TasklistIcon, iconClass: 'text-fg-muted' },
  { label: 'Tasks not in a pull request yet', value: work.tasks_in_no_pull_request, href: pageHref('tasks', { delivery: 'none' }), icon: GitPullRequestIcon, iconClass: 'text-fg-muted' },
];

function SessionCards({ work, sessions, now, inWorkspace, children }: { work: LiveWork; sessions: readonly LiveSession[]; now: number; inWorkspace: boolean; children?: ReactNode }) {
  return (
    <div className="grid min-w-0 items-start gap-6 min-[861px]:grid-cols-2">
      {sessions.map((session) => (
        <SessionCard key={session.id} session={session} runs={work.runs.filter((run) => run.session_id === session.id)} now={now} inWorkspace={inWorkspace} />
      ))}
      {children}
    </div>
  );
}

function Sessions({ work, now, inWorkspace }: { work: LiveWork; now: number; inWorkspace: boolean }) {
  const known = new Set(work.sessions.map((session) => session.id));
  const unnamed = work.runs.filter((run) => run.session_id === null || !known.has(run.session_id));
  const live = work.sessions.filter((session) => session.live);
  const silent = work.sessions.filter((session) => !session.live);
  return (
    <section className="min-w-0 space-y-3" data-tour="live-sessions">
      <h2 className="text-xl font-normal text-fg">Sessions</h2>
      {live.length === 0 && unnamed.length === 0 && <p className="text-sm text-fg-muted">No session is live.</p>}
      <SessionCards work={work} sessions={live} now={now} inWorkspace={inWorkspace}>
        {unnamed.length > 0 && <NoSessionCard runs={unnamed} now={now} />}
      </SessionCards>
      {silent.length > 0 && (
        <div data-live-silent="">
          <Disclosure summary={<h3 className="text-sm font-semibold text-fg">{`${NOT_LIVE_LABEL} (${silent.length})`}</h3>}>
            <SessionCards work={work} sessions={silent} now={now} inWorkspace={inWorkspace} />
          </Disclosure>
        </div>
      )}
    </section>
  );
}

/** The work in progress now, as the record holds it; it reads only, and changes nothing. `inWorkspace` is false in a project of one repo. */
export function Live({ work, inWorkspace }: { work: LiveWork; inWorkspace: boolean }) {
  const now = useMinute();
  const repo = useChosenRepo();
  const isIdle = work.sessions.length === 0 && work.runs.length === 0 && work.tasks.length === 0;
  return (
    <div className="min-w-0 space-y-6">
      {work.frozen !== null && (
        <Box className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-fg" data-frozen="">
          <Badge value="frozen">Frozen</Badge>
          <span className="min-w-0 break-words">{work.frozen.reason}</span>
          <span className="text-xs text-fg-muted">
            since <RelativeTime value={work.frozen.at} now={new Date(now)} />
          </span>
        </Box>
      )}
      <StatTiles stats={liveStats(work, now)} />
      {isIdle ? (
        <Box>
          <Blankslate
            icon={PulseIcon}
            heading={`${inRepo('Nothing is running now', repo)}.`}
            description={
              work.last_run_at === null ? 'No run is recorded yet.' : (
                <>
                  Last recorded run: <RelativeTime value={work.last_run_at} now={new Date(now)} />
                </>
              )
            }
          />
        </Box>
      ) : (
        <>
          <Sessions work={work} now={now} inWorkspace={inWorkspace} />
          <section className="min-w-0 space-y-3">
            <h2 className="text-xl font-normal text-fg">{OPEN_TASKS_LABEL}</h2>
            {work.tasks.length === 0 ? <p className="text-sm text-fg-muted">No task is in progress or in review.</p> : <LiveTasks tasks={work.tasks} runs={work.runs} now={now} />}
          </section>
        </>
      )}
    </div>
  );
}
