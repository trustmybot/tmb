// Who wrote or did something, as every page says it: a planner by its app's logo and its session's name, and anyone else by a mark of their own and a name.
import type { Actor, NamedSession, Row } from '../api/index.ts';
import { AppLogo, hasAppLogo } from './AppLogo.tsx';
import { Avatar, type AvatarSize } from './Avatar.tsx';
import { hostWords } from './hosts.ts';
import { isAppInWords, sessionText, sessionWords } from './sessionNames.ts';

export const PLANNER = 'planner';
const PLANNER_WORDS = 'Planner';
const USER_NAME = 'User';

/** An author or a role in plain words: the user's stored `human` in words, any other name as it is. */
export const authorName = (author: string) => (author === 'human' ? USER_NAME : author);

/** `name` picks the mark and `words` are what is read; `agent` is null for the user, tmb and a person on the remote. */
export type Author = { name: string; words: string; agent: { host: string | null; session: NamedSession | null } | null };

export const namedAuthor = (name: string): Author => ({ name, words: authorName(name), agent: null });

/** An agent of `role`; `session` is a planner's own, null when the record names none. */
export function agentAuthor({ role, host, session, words = role }: { role: string; host: string | null; session: NamedSession | null; words?: string }): Author {
  return { name: role, words: role === PLANNER ? PLANNER_WORDS : words, agent: { host: session?.host ?? host, session: role === PLANNER ? session : null } };
}

/** Who made the row itself, whoever's decision it carries; null when it does not say. */
export function recorderOf(row: Row): Author | null {
  const actor = row['created_by'] as Actor | null | undefined;
  if (!actor) return null;
  if (actor.kind === 'agent') return agentAuthor({ role: actor.role, host: actor.host, session: (row['author_session'] ?? null) as NamedSession | null });
  return actor.kind === 'tmb' ? { name: 'tmb', words: `tmb's ${actor.source}`, agent: null } : namedAuthor(actor.kind);
}

/** Whose the row is: its `author`, else the agent that made it; null when it names neither. */
export function authorOf(row: Row): Author | null {
  const recorder = recorderOf(row);
  const name = row['author'];
  if (typeof name !== 'string' || name === '') return recorder?.agent ? recorder : null;
  return recorder?.agent && recorder.name === name ? recorder : namedAuthor(name);
}

/** Who ran an agent run. */
export function runAuthor(run: Row): Author {
  const actor = run['created_by'] as Actor | null | undefined;
  const host = run['host'] ?? (actor?.kind === 'agent' ? actor.host : null);
  return agentAuthor({ role: String(run['role'] ?? ''), host: host as string | null, session: (run['author_session'] ?? null) as NamedSession | null });
}

export const isPlanner = ({ name, agent }: Author) => agent !== null && name === PLANNER;

/** The author where only plain text fits, and what a column of authors sorts by. */
export const authorText = ({ words, agent }: Author): string => (agent?.session ? sessionText(agent.session) : words);

/** The author's mark on a chip: a planner's is its app's logo, or the planner's icon, named by the app, for an app with no logo. */
export function AuthorChip({ author, size = 'small' }: { author: Author; size?: AvatarSize }) {
  if (!isPlanner(author)) return <Avatar author={author.name} size={size} />;
  const { host, session } = author.agent!;
  if (hasAppLogo(host)) return <AppLogo host={host} size={size} isNamedBeside={session !== null && isAppInWords(session)} />;
  return (
    <span role="img" aria-label={hostWords(host)} title={hostWords(host)} className="inline-grid shrink-0">
      <Avatar author={author.name} size={size} />
    </span>
  );
}

/** The name beside an AuthorChip; `withApp` adds a subagent's app after its role, which a planner's chip already shows. */
export function AuthorName({ author, withApp = false }: { author: Author; withApp?: boolean }) {
  const { words, agent } = author;
  if (agent?.session) return sessionWords(agent.session);
  if (!withApp || agent === null || isPlanner(author)) return words;
  return (
    <>
      {words}
      {hasAppLogo(agent.host) ? ' ' : ' · '}
      <AppLogo host={agent.host} />
    </>
  );
}

type AuthorLineProps = {
  author: Author;
  withApp?: boolean;
  /** In running text, where only an agent has a chip. */
  inText?: boolean;
  /** Keeps a long name on one line, cut at its end. */
  oneLine?: boolean;
};

/** The author's chip and name on a line. */
export function AuthorLine({ author, withApp, inText = false, oneLine = false }: AuthorLineProps) {
  if (inText && author.agent === null) return <AuthorName author={author} />;
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 align-middle">
      <AuthorChip author={author} />
      <span className={`min-w-0 ${oneLine ? 'truncate' : 'break-words'}`}>
        <AuthorName author={author} withApp={withApp} />
      </span>
    </span>
  );
}

/** An author in a table's cell, a long name cut and whole on hover; a dash for none. */
export const AuthorCell = ({ author, withApp }: { author: Author | null; withApp?: boolean }) =>
  author === null ? (
    <span className="text-fg-muted">—</span>
  ) : (
    <span className="flex max-w-36" title={authorText(author)}>
      <AuthorLine author={author} withApp={withApp} oneLine />
    </span>
  );
