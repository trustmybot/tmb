// How the Broadcast page says things in words and icons: a session, a thread's state, who a thread is between, and a time.
import type { MessageSession, MessageThread } from '../../api/index.ts';
import { capitalized, hostWords, STATUS, toneClass } from '../../shared/index.ts';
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

export const KIND_NAME: Record<MessageThread['kind'], string> = { notice: 'Notice', request: 'Request' };

export const stateLook = (state: MessageThread['state']) => STATUS[STATE_STATUS[state]]!;
export const stateName = (state: MessageThread['state']): string => capitalized(stateLook(state).word);

/** An address in the form of a shown name: "Code Graph" for `code-graph`. */
export const addressWords = (address: string): string => address.split('-').map(capitalized).join(' ');

const shownName = ({ name, address, host }: MessageSession): string => name ?? (address === null ? hostWords(host) : addressWords(address));
const modelOrHost = ({ model, host }: MessageSession): string => model ?? hostWords(host);

const named = (name: string, beside: readonly string[]): string => {
  const told = beside.filter((word) => word !== name);
  return told.length === 0 ? name : `${name} (${told.join(', ')})`;
};

/** A session in a small line: its name, and in parentheses what tells it from another session of that name. */
export const sessionName = (session: MessageSession): string =>
  named(shownName(session), session.told_by === 'name' ? [] : [modelOrHost(session), ...(session.told_by === 'address' && session.address !== null ? [session.address] : [])]);

/** A session at the head of its message: "Opus 5.6 · Dashboard". */
export function writerName(session: MessageSession): string {
  const [name, model] = [shownName(session), modelOrHost(session)];
  const told = named(name, session.told_by === 'address' && session.address !== null ? [session.address] : []);
  return model === name ? told : `${model} · ${told}`;
}

/** The first letters of a name's first two words, else its first two letters. */
export function lettersOf(session: MessageSession): string {
  const [first = '', second] = shownName(session).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return (second === undefined ? first.slice(0, 2) : `${first[0]}${second[0]}`).toUpperCase();
}

/** The sessions by name in one line; those that nothing tells apart, as they have no address yet, are counted. */
export function sessionList(sessions: readonly MessageSession[]): string {
  const counts = new Map<string, number>();
  for (const name of sessions.map(sessionName)) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, count]) => (count === 1 ? name : `${name} (${count})`)).join(', ');
}

/** The thread's title without the marks of its Markdown; a claimed change's is plain text already. */
export const threadTitle = ({ title, about_change }: MessageThread): string => (about_change ? title : firstLine(title) || title);

const isSame = (a: MessageSession, b: MessageSession) => a.address === b.address && a.host === b.host;

/** "Request from Alpha to everyone": a claimed change was sent to no one, so its request says what it is about. */
export function threadParties({ kind, sender, to, about_change }: MessageThread): string {
  const receivers = to !== null ? ` to ${sessionName(to)}` : about_change ? ' about a change on GitHub' : ' to everyone';
  return `${KIND_NAME[kind]} from ${sessionName(sender)}${receivers}`;
}

/** The sessions that wrote in the thread or claimed it, but for those threadParties names. */
export const othersIn = ({ sessions, sender, to }: MessageThread): MessageSession[] => sessions.filter((session) => !isSame(session, sender) && (to === null || !isSame(session, to)));

/** The thread's state as its icon and its words. */
export function ThreadState({ thread: { state, holder, holder_gone } }: { thread: MessageThread }) {
  const { icon: StateIcon, tone } = stateLook(state);
  return (
    <span className="inline-flex items-start gap-1.5" data-thread-state={stateName(state)}>
      <StateIcon size={14} aria-hidden="true" className={`mt-px shrink-0 ${toneClass(tone)} text-(--tone-text)`} />
      <span className="min-w-0 break-words">
        {state === 'working' && holder !== null ? `Claimed by ${sessionName(holder)}${holder_gone ? ', which is no longer open' : ''}` : stateName(state)}
      </span>
    </span>
  );
}

const CLOCK = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const DAY_AND_YEAR = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const FULL = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long' });

/** A time in a conversation: the clock's, so that two a few minutes apart read apart, with the day before it unless it is today. */
export function clockWords(date: Date, now: Date): string {
  if (date.toDateString() === now.toDateString()) return CLOCK.format(date);
  return `${(date.getFullYear() === now.getFullYear() ? DAY : DAY_AND_YEAR).format(date)}, ${CLOCK.format(date)}`;
}

export function MessageTime({ at }: { at: string }) {
  const date = new Date(at);
  return (
    <time dateTime={at} title={FULL.format(date)} className="whitespace-nowrap">
      {clockWords(date, new Date())}
    </time>
  );
}
