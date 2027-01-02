// Who wrote or did something, as every page says it: a planner by its app's logo and its conversation's name, a subagent by the logo of its model's maker and its role, and anyone else by a mark of their own and a name.
import type { Actor, NamedSession, RanOn, Row } from '../api/index.ts';
import { appAndConversation, AppLogo, hasAppLogo } from './AppLogo.tsx';
import { Avatar, AvatarTile, type AvatarSize, chipName, isMarked, RoleMark } from './Avatar.tsx';
import { hostWords } from './hosts.ts';
import { MakerLogo } from './MakerLogo.tsx';
import { isAppInWords, sessionText, sessionWords } from './sessionNames.ts';
import { USER, userName } from './userName.ts';

export const PLANNER = 'planner';
const PLANNER_WORDS = 'Planner';
/** What the user is called while git has no name for them. */
const UNNAMED_USER = 'User';

/** An author or a role in plain words: the user's stored `human` as git's `user.name`, any other name as it is. */
export const authorName = (author: string) => (author === USER ? (userName() ?? UNNAMED_USER) : author);

/** `name` picks the mark and `words` are what is read; `agent` is null for the user, tmb and a person on the remote. */
export type Author = { name: string; words: string; agent: { host: string | null; session: NamedSession | null; ranOn: RanOn | null } | null };

export const namedAuthor = (name: string): Author => ({ name, words: authorName(name), agent: null });

/** An agent of `role`; `session` is a planner's conversation and `ranOn` what its run ran on, each null when the record names none. */
export function agentAuthor({ role, host, session, ranOn, words = role }: { role: string; host: string | null; session: NamedSession | null; ranOn: RanOn | null; words?: string }): Author {
  return { name: role, words: role === PLANNER ? PLANNER_WORDS : words, agent: { host: session?.host ?? host, session: role === PLANNER ? session : null, ranOn } };
}

/** Who made the row itself, whoever's decision it carries; null when it does not say. */
export function recorderOf(row: Row): Author | null {
  const actor = row['created_by'] as Actor | null | undefined;
  if (!actor) return null;
  if (actor.kind === 'agent') return agentAuthor({ role: actor.role, host: actor.host, session: (row['author_session'] ?? null) as NamedSession | null, ranOn: (row['author_ran_on'] ?? null) as RanOn | null });
  return actor.kind === 'tmb' ? { name: 'tmb', words: `tmb's ${actor.source}`, agent: null } : namedAuthor(actor.kind);
}

/** Whose the row is: its `author`, else the agent that made it; null when it names neither. */
export function authorOf(row: Row): Author | null {
  const recorder = recorderOf(row);
  const name = row['author'];
  if (typeof name !== 'string' || name === '') return recorder?.agent ? recorder : null;
  return recorder?.agent && recorder.name === name ? recorder : namedAuthor(name);
}

/** What an agent run ran on. */
const ranOnOf = ({ maker = null, billed_as = 'not_recorded', api = null }: Row): RanOn => ({ maker, billed_as, api }) as RanOn;

/** Who ran an agent run. */
export function runAuthor(run: Row): Author {
  const actor = run['created_by'] as Actor | null | undefined;
  const host = run['host'] ?? (actor?.kind === 'agent' ? actor.host : null);
  return agentAuthor({ role: String(run['role'] ?? ''), host: host as string | null, session: (run['author_session'] ?? null) as NamedSession | null, ranOn: ranOnOf(run) });
}

export const isPlanner = ({ name, agent }: Author) => agent !== null && name === PLANNER;

/** The author where only plain text fits, and what a column of authors sorts by. */
export const authorText = ({ words, agent }: Author): string => (agent?.session ? sessionText(agent.session) : words);

/** The author's mark on a chip: a planner's is its app's logo, or the planner's icon, named by the app, for an app with no logo; a subagent's is its model's maker's. With `saysConversation`, for a planner whose conversation no words beside it name, the mark's name says that too. */
export function AuthorChip({ author, size = 'small', saysConversation = false }: { author: Author; size?: AvatarSize; saysConversation?: boolean }) {
  if (author.agent === null) return <Avatar author={author.name} size={size} />;
  const { host, session, ranOn } = author.agent;
  if (!isPlanner(author)) return <MakerLogo ranOn={ranOn} size={size} />;
  const billedAs = [session?.billed_as, ranOn?.billed_as].find(isMarked);
  const conversation = saysConversation && session !== null ? sessionWords(session) : undefined;
  if (hasAppLogo(host)) return <AppLogo host={host} size={size} isNamedBeside={conversation === undefined && session !== null && isAppInWords(session)} conversation={conversation} billedAs={billedAs} />;
  return (
    <AvatarTile {...chipName(appAndConversation(hostWords(host), conversation), billedAs)} size={size} billedAs={billedAs}>
      <RoleMark author={author.name} size={size} />
    </AvatarTile>
  );
}

/** The name beside an AuthorChip. */
export const AuthorName = ({ author: { words, agent } }: { author: Author }) => (agent?.session ? sessionWords(agent.session) : words);

type AuthorLineProps = {
  author: Author;
  /** In running text, where only an agent has a chip. */
  inText?: boolean;
  /** Keeps a long name on one line, cut at its end. */
  oneLine?: boolean;
};

/** The author's chip and name on a line. */
export function AuthorLine({ author, inText = false, oneLine = false }: AuthorLineProps) {
  if (inText && author.agent === null) return <AuthorName author={author} />;
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 align-middle">
      <AuthorChip author={author} />
      <span className={`min-w-0 ${oneLine ? 'truncate' : 'break-words'}`}>
        <AuthorName author={author} />
      </span>
    </span>
  );
}

/** An author in a table's cell, a long name cut and whole on hover; a dash for none. */
export const AuthorCell = ({ author }: { author: Author | null }) =>
  author === null ? (
    <span className="text-fg-muted">—</span>
  ) : (
    <span className="flex max-w-36" title={authorText(author)}>
      <AuthorLine author={author} oneLine />
    </span>
  );
