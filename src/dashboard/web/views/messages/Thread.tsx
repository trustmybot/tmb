import { ArrowRightIcon, CheckCircleIcon, CircleIcon, type Icon } from '@primer/octicons-react';
import type { MessageEvent, MessageSession, MessageThreadDetail, ThreadMessage, UnreadSession } from '../../api/index.ts';
import { ENTITY_LINK, hrefFor } from '../../shared/index.ts';
import { Markdown } from '../../ui/index.ts';
import { lettersOf, MessageTime, sessionList, sessionName, stateLook, threadParties, ThreadState, threadTitle, writerName } from './looks.tsx';

const LINK = `${ENTITY_LINK} underline`;

/** What happened to a message, in words after the name of who did it, with the icon of the state it left; a handover has its own. */
const EVENT: Record<MessageEvent['kind'], { icon: Icon; words: (event: MessageEvent) => string }> = {
  claimed: { icon: stateLook('working').icon, words: () => 'claimed this' },
  taken_over: { icon: stateLook('working').icon, words: () => 'took this over' },
  handed_over: { icon: ArrowRightIcon, words: ({ to }) => `handed this to ${to === null ? 'another session' : sessionName(to)}` },
  withdrawn: { icon: stateLook('canceled').icon, words: () => 'withdrew this' },
  declined: { icon: stateLook('rejected').icon, words: () => 'declined this' },
  given_up: { icon: stateLook('failed').icon, words: () => 'gave this up' },
  done: { icon: stateLook('completed').icon, words: () => 'marked this done' },
  lifted: { icon: stateLook('lifted').icon, words: () => 'ended this notice' },
};

function EventLine({ event }: { event: MessageEvent }) {
  const { icon: EventIcon, words } = EVENT[event.kind];
  return (
    <li className="ml-10 flex items-start gap-2 text-xs text-fg-muted" data-message-event={event.kind}>
      <EventIcon size={14} aria-hidden="true" className="mt-px shrink-0" />
      <span className="min-w-0 break-words">
        {`${sessionName(event.by)} ${words(event)}, `}
        <MessageTime at={event.at} />
        {event.why !== null && `: ${event.why}`}
      </span>
    </li>
  );
}

const HEARS_WORDS: Record<NonNullable<UnreadSession['hears_at']>, string> = { turn: 'at its next turn', start: 'when it starts or lists its messages' };

/** The sessions that have not read a message, by when each will. */
function NotRead({ sessions }: { sessions: readonly UnreadSession[] }) {
  return ([null, 'turn', 'start'] as const).map((moment) => {
    const hearing = sessions.filter(({ hears_at }) => hears_at === moment);
    const promise = moment === null ? '' : `: ${hearing.length > 1 ? 'each ' : ''}reads it ${HEARS_WORDS[moment]}`;
    return <Readers key={moment ?? 'none'} icon={CircleIcon} words="Not read by" sessions={hearing} then={promise} />;
  });
}

function Readers({ icon: ReadIcon, words, sessions, then = '' }: { icon: Icon; words: string; sessions: readonly MessageSession[]; then?: string }) {
  if (sessions.length === 0) return null;
  return (
    <span className="inline-flex items-start gap-1.5">
      <ReadIcon size={14} aria-hidden="true" className="mt-px shrink-0" />
      <span className="min-w-0 break-words">{`${words} ${sessionList(sessions)}${then}`}</span>
    </span>
  );
}

function Message({ message }: { message: ThreadMessage }) {
  const { sender, changed } = message;
  return (
    <li className="flex gap-2.5" data-message="">
      <span aria-hidden="true" className="tmb-tinted tmb-tone-neutral grid size-[30px] shrink-0 place-items-center rounded-inner text-xs font-medium text-fg">
        {lettersOf(sender)}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="break-words">
          <strong className="font-semibold text-fg">{writerName(sender)}</strong>{' '}
          <span className="text-xs text-fg-muted">
            <MessageTime at={message.at} />
          </span>
        </p>
        {changed === null ? (
          <Markdown>{message.text}</Markdown>
        ) : (
          <p className="text-sm break-words">
            {`${message.text} `}
            <a href={hrefFor(changed.kind, changed.id)} className={LINK}>
              {changed.title}
            </a>
          </p>
        )}
        <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-muted empty:hidden">
          <Readers icon={CheckCircleIcon} words="Read by" sessions={message.read_by} />
          <NotRead sessions={message.unread_by} />
        </p>
      </div>
    </li>
  );
}

/** The thread as a conversation: its messages, and between them what happened to each, all in the order they were recorded. */
export function Thread({ detail: { thread, messages } }: { detail: MessageThreadDetail }) {
  const entries = messages
    .flatMap((message) => [
      { place: message.place, shown: <Message key={message.id} message={message} /> },
      ...message.events.map((event) => ({ place: event.place, shown: <EventLine key={`${message.id}:${event.place}`} event={event} /> })),
    ])
    .sort((a, b) => a.place - b.place);
  return (
    <article aria-label={threadTitle(thread)}>
      <header className="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-1 border-b border-(--tmb-line) pb-3">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="text-base font-semibold break-words text-fg">{threadTitle(thread)}</h2>
          <p className="text-xs break-words text-fg-muted">
            {threadParties(thread)}
            {thread.issue !== null && (
              <>
                {', about issue '}
                <a href={hrefFor('issue', thread.issue.id)} className={LINK}>
                  {thread.issue.title}
                </a>
              </>
            )}
          </p>
        </div>
        <p className="text-xs text-fg-muted">
          <ThreadState thread={thread} />
        </p>
      </header>
      <ol role="list" className="space-y-4">
        {entries.map(({ shown }) => shown)}
      </ol>
    </article>
  );
}
