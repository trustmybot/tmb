import { CommentDiscussionIcon, GitPullRequestIcon, PlayIcon, PulseIcon, TasklistIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import type { LiveConversation, LiveSession, LiveWork } from '../../api/index.ts';
import { Badge, inRepo, pageHref, type Stat, StatTiles, useChosenRepo } from '../../shared/index.ts';
import { Blankslate, Box, Disclosure, RelativeTime, useMinute } from '../../ui/index.ts';
import { LiveTasks } from './LiveTasks.tsx';
import { runningCount } from './runState.ts';
import { ConversationCard, NoSessionCard, SessionCard } from './SessionCard.tsx';

const OPEN_TASKS_LABEL = 'Open Tasks';
const NOT_LIVE_LABEL = 'Not live';

const liveStats = (work: LiveWork, now: number): Stat[] => [
  { label: 'Live Conversations', value: work.conversations.filter((conversation) => conversation.live).length, href: pageHref('runs'), icon: CommentDiscussionIcon, iconClass: 'text-fg-muted' },
  { label: 'Runs Running', value: runningCount(work.runs, now), href: pageHref('runs'), icon: PlayIcon, iconClass: 'text-(--fgColor-attention)' },
  { label: OPEN_TASKS_LABEL, value: work.tasks.length, href: pageHref('tasks'), icon: TasklistIcon, iconClass: 'text-fg-muted' },
  { label: 'Tasks Not in a Pull Request Yet', value: work.tasks_in_no_pull_request, href: pageHref('tasks', { delivery: 'none' }), icon: GitPullRequestIcon, iconClass: 'text-fg-muted' },
];

interface GroupProps {
  work: LiveWork;
  now: number;
  inWorkspace: boolean;
}

const CardGrid = ({ children }: { children: ReactNode }) => <div className="grid min-w-0 items-start gap-6 min-[861px]:grid-cols-2">{children}</div>;

const byLife = <T extends { live: boolean }>(cards: readonly T[]): { live: T[]; silent: T[] } => ({ live: cards.filter((card) => card.live), silent: cards.filter((card) => !card.live) });

function Conversations({ work, now, inWorkspace }: GroupProps) {
  const known = new Set([...work.conversations.flatMap((conversation) => conversation.session_ids), ...work.sessions.map((session) => session.id)]);
  const unnamed = work.runs.filter((run) => run.session_id === null || !known.has(run.session_id));
  const { live, silent } = byLife(work.conversations);
  const cardOf = (conversation: LiveConversation) => {
    const own = new Set(conversation.session_ids);
    return <ConversationCard key={conversation.id} conversation={conversation} runs={work.runs.filter((run) => run.session_id !== null && own.has(run.session_id))} now={now} inWorkspace={inWorkspace} />;
  };
  return (
    <section className="min-w-0 space-y-3" data-tour="live-conversations">
      <h2 className="text-xl font-normal text-fg">Conversations</h2>
      {live.length === 0 && unnamed.length === 0 && <p className="text-sm text-fg-muted">No conversation is live.</p>}
      <CardGrid>
        {live.map(cardOf)}
        {unnamed.length > 0 && <NoSessionCard runs={unnamed} now={now} />}
      </CardGrid>
      {silent.length > 0 && (
        <div data-live-silent="">
          <Disclosure summary={<h3 className="text-sm font-semibold text-fg">{`${NOT_LIVE_LABEL} (${silent.length})`}</h3>}>
            <CardGrid>{silent.map(cardOf)}</CardGrid>
          </Disclosure>
        </div>
      )}
    </section>
  );
}

/** The agents that work in a session of their own, which is no conversation; nothing without any. */
function OwnSessions({ work, now, inWorkspace }: GroupProps) {
  if (work.sessions.length === 0) return null;
  const { live, silent } = byLife(work.sessions);
  const cardOf = (session: LiveSession) => <SessionCard key={session.id} session={session} runs={work.runs.filter((run) => run.session_id === session.id)} now={now} inWorkspace={inWorkspace} />;
  return (
    <section className="min-w-0 space-y-3" data-live-own-sessions="">
      <h2 className="text-xl font-normal text-fg">Workers and Reviewers in Their Own Session</h2>
      <CardGrid>{[...live, ...silent].map(cardOf)}</CardGrid>
    </section>
  );
}

/** Says that the project is frozen, why and since when; nothing while it is not. */
export function FrozenNotice({ frozen }: Pick<LiveWork, 'frozen'>) {
  if (frozen === null) return null;
  return (
    <Box className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-fg" data-frozen="">
      <Badge value="frozen">Frozen</Badge>
      <span className="min-w-0 break-words">{frozen.reason}</span>
      <span className="text-xs text-fg-muted">
        since <RelativeTime value={frozen.at} />
      </span>
    </Box>
  );
}

/** The work in progress now, as the record holds it; it reads only, and changes nothing. `inWorkspace` is false in a project of one repo. */
export function Live({ work, inWorkspace }: { work: LiveWork; inWorkspace: boolean }) {
  const now = useMinute();
  const repo = useChosenRepo();
  const isIdle = work.conversations.length === 0 && work.sessions.length === 0 && work.runs.length === 0 && work.tasks.length === 0;
  return (
    <div className="min-w-0 space-y-6">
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
          <Conversations work={work} now={now} inWorkspace={inWorkspace} />
          <OwnSessions work={work} now={now} inWorkspace={inWorkspace} />
          <section className="min-w-0 space-y-3">
            <h2 className="text-xl font-normal text-fg">{OPEN_TASKS_LABEL}</h2>
            {work.tasks.length === 0 ? <p className="text-sm text-fg-muted">No task is in progress or in review.</p> : <LiveTasks tasks={work.tasks} runs={work.runs} now={now} />}
          </section>
        </>
      )}
    </div>
  );
}
