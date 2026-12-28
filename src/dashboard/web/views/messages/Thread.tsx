import { ArrowRightIcon, CheckCircleIcon, CircleIcon, type Icon } from '@primer/octicons-react';
import { Fragment, type ReactNode } from 'react';
import type { ChangedItem, MessageEvent, MessageThreadDetail, NamedSession, ThreadMessage, UnreadSession } from '../../api/index.ts';
import { ENTITY_LINK, hrefFor, RemoteLink, SessionName } from '../../shared/index.ts';
import { Markdown } from '../../ui/index.ts';
import { hearsWords, MessageTime, PartyName, SessionList, stateLook, ThreadParties, ThreadState, threadTitle } from './looks.tsx';
import { MessageFrame } from './MessageFrame.tsx';

const LINK = `${ENTITY_LINK} underline`;

/** What happened to a message, in words after the name of who did it, with the icon of the state it left; a handover has its own. */
const EVENT: Record<MessageEvent['kind'], { icon: Icon; words: (event: MessageEvent) => ReactNode }> = {
  claimed: { icon: stateLook('working').icon, words: () => 'claimed this' },
  taken_over: { icon: stateLook('working').icon, words: () => 'took this over' },
  handed_over: { icon: ArrowRightIcon, words: ({ to }) => <>handed this to {to === null ? 'another bro' : <SessionName session={to} />}</> },
  withdrawn: { icon: stateLook('canceled').icon, words: () => 'withdrew this' },
  declined: { icon: stateLook('rejected').icon, words: () => 'declined this' },
  given_up: { icon: stateLook('failed').icon, words: () => 'gave this up' },
  done: { icon: stateLook('completed').icon, words: () => 'marked this done' },
  lifted: { icon: stateLook('lifted').icon, words: () => 'ended this notice' },
};

function EventLine({ event }: { event: MessageEvent }) {
  const { icon: EventIcon, words } = EVENT[event.kind];
  return (
    <li className="ml-[3.125rem] flex items-start gap-2 text-xs text-fg-muted" data-message-event={event.kind}>
      <EventIcon size={14} aria-hidden="true" className="mt-px shrink-0" />
      <span className="min-w-0 break-words">
        <PartyName party={event.by} /> {words(event)}{', '}
        <MessageTime at={event.at} />
        {event.why !== null && `: ${event.why}`}
      </span>
    </li>
  );
}

/** The sessions that have not read a message, by how each will hear of it. */
function NotRead({ sessions }: { sessions: readonly UnreadSession[] }) {
  return ([null, 'woken', 'turn', 'start'] as const).map((way) => {
    const hearing = sessions.filter(({ hears_at }) => hears_at === way);
    return <Readers key={way ?? 'none'} icon={CircleIcon} words="Not read by" sessions={hearing} then={hearsWords(way, hearing.length)} />;
  });
}

function Readers({ icon: ReadIcon, words, sessions, then = '' }: { icon: Icon; words: string; sessions: readonly NamedSession[]; then?: string }) {
  if (sessions.length === 0) return null;
  return (
    <span className="inline-flex items-start gap-1.5">
      <ReadIcon size={14} aria-hidden="true" className="mt-px shrink-0" />
      <span className="min-w-0 break-words">
        {words} <SessionList sessions={sessions} />
        {then}
      </span>
    </span>
  );
}

const ItemLink = ({ item }: { item: ChangedItem }) => (
  <a href={hrefFor(item.kind, item.id)} className={LINK}>
    {item.title}
  </a>
);

/** What a claimed change was made to, which ends its sentence. */
function Changed({ changed }: { changed: NonNullable<ThreadMessage['changed']> }) {
  if (changed.kind === 'base_branch') return <RemoteLink href={changed.url}>{changed.title}</RemoteLink>;
  if (changed.kind !== 'merge_queue') return <ItemLink item={changed} />;
  const { pull_requests: pulls, more } = changed;
  return (
    <>
      {pulls.map((pull, index) => (
        <Fragment key={pull.id}>
          {index > 0 && (index === pulls.length - 1 && more === 0 ? ' and ' : ', ')}
          <ItemLink item={pull} />
        </Fragment>
      ))}
      {more > 0 && ` and ${more} more`}
    </>
  );
}

function Message({ message }: { message: ThreadMessage }) {
  const { sender, changed } = message;
  return (
    <li data-message="">
      <MessageFrame sender={sender} at={message.at}>
        {changed === null ? (
          <Markdown>{message.text}</Markdown>
        ) : (
          <p className="text-sm break-words">
            {`${message.text} `}
            <Changed changed={changed} />
          </p>
        )}
        <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-muted empty:hidden">
          <Readers icon={CheckCircleIcon} words="Read by" sessions={message.read_by} />
          <NotRead sessions={message.unread_by} />
        </p>
      </MessageFrame>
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
            <ThreadParties thread={thread} />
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
