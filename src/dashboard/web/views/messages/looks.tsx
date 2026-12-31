// How the Messages page says things in words and icons: who wrote, a thread's state, who a thread is between, and a time.
import { Fragment } from 'react';
import type { MessageParty, MessageThread, NamedSession, UnreadSession, UserThread } from '../../api/index.ts';
import { capitalized, clockTime, dayAndClock, SessionName, sessionWords, STATUS, toneClass, YOU } from '../../shared/index.ts';
import { firstLine } from '../../ui/index.ts';

/** The look of each state in the dashboard's one map of statuses. */
const STATE_STATUS = {
  active: 'message_active',
  lifted: 'ended',
  submitted: 'message_not_claimed',
  working: 'message_claimed',
  completed: 'done',
  canceled: 'message_withdrawn',
  failed: 'message_given_up',
  rejected: 'message_declined',
} as const satisfies Record<MessageThread['state'], string>;

/** A thread's place in the page's address and in the API alike. */
export const threadPath = (id: string): string => `messages/${encodeURIComponent(id)}`;

export const KIND_NAME: Record<MessageThread['kind'], string> = { notice: 'Notice', request: 'Request' };

export const stateLook = (state: MessageThread['state']) => STATUS[STATE_STATUS[state]]!;
export const stateName = (state: MessageThread['state']): string => capitalized(stateLook(state).word);

/** Who acted, in a small line. */
export const PartyName = ({ party }: { party: MessageParty }) => (party.is_user ? YOU : <SessionName session={party} />);

/** The conversations in one line; those on one app that read alike, as they started in the same second and have no address yet, are counted. */
export function SessionList({ sessions }: { sessions: readonly NamedSession[] }) {
  const alike = new Map<string, { session: NamedSession; count: number }>();
  for (const session of sessions) {
    const key = `${session.host} ${sessionWords(session)}`;
    alike.set(key, { session, count: (alike.get(key)?.count ?? 0) + 1 });
  }
  return [...alike].map(([key, { session, count }], index) => (
    <Fragment key={key}>
      {index > 0 && ', '}
      <SessionName session={session} />
      {count > 1 && ` (${count})`}
    </Fragment>
  ));
}

/** The thread's title without the marks of its Markdown; a claimed change's is plain text already. */
export const threadTitle = ({ title, about_change }: MessageThread): string => (about_change ? title : firstLine(title) || title);

const isSame = (a: MessageParty, b: MessageParty) => a.address === b.address && a.host === b.host;

/** "Request from Alpha to everyone": a claimed change was sent to no one, so its request says what it is about. */
export function ThreadParties({ thread: { kind, sender, to, about_change } }: { thread: MessageThread }) {
  return (
    <>
      {KIND_NAME[kind]} from <PartyName party={sender} />
      {to !== null ? (
        <>
          {' to '}
          <SessionName session={to} />
        </>
      ) : about_change ? (
        ' about a change on GitHub'
      ) : (
        ' to everyone'
      )}
    </>
  );
}

/** The conversations that wrote in the thread or claimed it, but for those ThreadParties names. */
export const othersIn = ({ sessions, sender, to }: MessageThread): NamedSession[] => sessions.filter((session) => !isSame(session, sender) && (to === null || !isSame(session, to)));

/** How one conversation that has not read a message will hear of it, and how each of several will. */
const HEARS_WORDS: Record<NonNullable<UnreadSession['hears_at']>, { one: string; each: string }> = {
  woken: { one: 'tmb wakes it if it is idle', each: 'tmb wakes each if it is idle' },
  turn: { one: 'reads it at its next turn', each: 'each reads it at its next turn' },
  start: { one: 'reads it when it starts or lists its messages', each: 'each reads it when it starts or lists its messages' },
};
/** What follows the words that `count` conversations have not read a message; nothing for one that no longer waits. */
export const hearsWords = (way: UnreadSession['hears_at'], count = 1): string => (way === null ? '' : `: ${HEARS_WORDS[way][count === 1 ? 'one' : 'each']}`);

/** How many have read a message of the user's: "Read by 3 of 5" while it is active, and its readers alone once it has ended. */
export function readersWords({ state, readers: { read, of } }: UserThread): string {
  if (state !== 'active') return read === 0 ? 'Read by no bro' : `Read by ${read}`;
  return of === 0 ? 'No bro has it yet' : `Read by ${read} of ${of}`;
}

/** The thread's state as its icon and its words. */
export function ThreadState({ thread: { state, holder, holder_gone } }: { thread: MessageThread }) {
  const { icon: StateIcon, tone } = stateLook(state);
  return (
    <span className="inline-flex items-start gap-1.5" data-thread-state={stateName(state)}>
      <StateIcon size={14} aria-hidden="true" className={`mt-px shrink-0 ${toneClass(tone)} text-(--tone-text)`} />
      <span className="min-w-0 break-words">
        {state === 'working' && holder !== null ? (
          <>
            Claimed by <SessionName session={holder} />
            {holder_gone && ', which is no longer open'}
          </>
        ) : (
          stateName(state)
        )}
      </span>
    </span>
  );
}

const FULL = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long' });

/** A time in a conversation: the clock's, so that two a few minutes apart read apart, with the day before it unless it is today. */
export function clockWords(date: Date, now: Date): string {
  return date.toDateString() === now.toDateString() ? clockTime(date) : dayAndClock(date, now);
}

export function MessageTime({ at }: { at: string }) {
  const date = new Date(at);
  return (
    <time dateTime={at} title={FULL.format(date)} className="whitespace-nowrap">
      {clockWords(date, new Date())}
    </time>
  );
}
