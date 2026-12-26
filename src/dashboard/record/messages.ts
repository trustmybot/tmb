// The reads behind the Messages page: the threads of the messages between planner sessions, the user's own to all of them, and one thread as a conversation. Who read a
// message, what was done to it and whether its holder is gone are the engine's own reads; a change is told as a sentence, never by its id.
import type { Database } from "bun:sqlite";
import { type ChangeFacts, changeFacts, hearsAtTurns, isHolderGone, type Message, type MessageState, type MessageStep, messageSteps, plannerSessionsNow, readersOf, type SessionSigns, type Store } from "../../engine/index.ts";
import { changeSentence } from "./change-sentences.ts";
import { type MessageSession, MessageSessions } from "./message-sessions.ts";

/** Who wrote a message or acted on it: a session, or the user, for whom all that names a session is null. */
export type MessageParty = (MessageSession & { is_user?: undefined }) | ({ is_user: true } & Record<keyof MessageSession, null>);
const THE_USER = { is_user: true, address: null, host: null, name: null, model: null, told_by: null } as const satisfies MessageParty;
/** The issue or the pull request an outside change was made to. */
export type ChangedItem = { kind: "issue" | "pull_request"; id: string; title: string };

export type MessageThread = {
  id: string;
  /** The first line of its first message, as Markdown, or the change it claims as a sentence. */
  title: string;
  kind: "notice" | "request";
  state: MessageState;
  holder: MessageSession | null;
  /** Whether it is claimed by a session that is no longer open. */
  holder_gone: boolean;
  sender: MessageParty;
  /** Null for every session. */
  to: MessageSession | null;
  /** Whether it is the claim of a change on the remote, which was sent to no session. */
  about_change: boolean;
  /** Every session that wrote in it or claimed it, the sender first; the user is none. */
  sessions: MessageSession[];
  issue: { id: string; title: string } | null;
  changed_at: string;
};

/** A message of the user's to every session: how many of the sessions it went to have read it. Once it has ended, it is held to have gone to its readers alone. */
export type UserThread = MessageThread & { readers: { read: number; of: number } };

/** What a session did to a message after it was sent; `taken_over` is a claim of what a session that is gone held. */
export type MessageEventKind = "claimed" | "taken_over" | "handed_over" | "withdrawn" | "declined" | "given_up" | "done" | "lifted";
/** `place` orders the thread's messages and events together, by when each was recorded. */
export type MessageEvent = { place: number; kind: MessageEventKind; at: string; by: MessageParty; to: MessageSession | null; why: string | null };

/** `hears_at` is when its host next tells it of the message: null unless that is an active notice or a request nobody has claimed. */
export type UnreadSession = MessageSession & { hears_at: "turn" | "start" | null };

export type ReadSession = MessageSession & { read_at: string };

export type ThreadMessage = {
  id: string;
  place: number;
  /** With the model it used by then, where the record tells. */
  sender: MessageParty;
  at: string;
  /** Its Markdown; for a claimed change, who did what as plain text, which the title of what it was done to ends. */
  text: string;
  /** What a request that claims an outside change is about; null for a message with a text of its own. */
  changed: ChangedItem | null;
  /** The sessions it went to, but for its sender, who is told only of what others do with it. */
  read_by: ReadSession[];
  unread_by: UnreadSession[];
  events: MessageEvent[];
};

/** GET /api/messages/:id. */
export type MessageThreadDetail = {
  thread: MessageThread;
  messages: ThreadMessage[];
  /** Of a message of the user's, the newest active one the user sent after it. */
  newer_active: { id: string; text: string } | null;
};

/**
 * GET /api/messages: `rows` and `matching` are the threads between sessions, a page at a time, and `from_user` every message of the user's
 * that the filters keep, the active ones first, then the newest. `total` counts both, and `offered` has the values of each that the search
 * and the issue leave, for the menus to count.
 */
export type MessageThreads = { rows: MessageThread[]; from_user: UserThread[]; matching: number; total: number; offered: Array<Pick<MessageThread, "kind" | "state" | "to" | "sessions">> };

export type MessageFilters = { session: string[]; kind: string[]; state: string[]; issue: string[]; search: string };

const PAGE_SIZE = 50;
const LOST_CHANGE = "A change the record no longer holds";
const HOST_PREFIX = "host:";

/** The value the session filter holds for a session: an address has no colon, so none is read as a host. */
const filterValue = ({ address, host }: MessageSession): string => address ?? `${HOST_PREFIX}${host}`;

export function parseMessageFilters(params: URLSearchParams): MessageFilters {
  const chosen = (name: string) => params.getAll(name).filter((value) => value !== "");
  return { session: chosen("session"), kind: chosen("kind"), state: chosen("state"), issue: chosen("issue"), search: (params.get("q") ?? "").trim().toLowerCase() };
}

const ENDINGS: Partial<Record<MessageState, MessageEventKind>> = { working: "claimed", completed: "done", canceled: "withdrawn", rejected: "declined", failed: "given_up", lifted: "lifted" };

function eventKind({ state, heldBy, by }: MessageStep): MessageEventKind {
  if (state !== undefined && ENDINGS[state] !== undefined) return ENDINGS[state];
  return heldBy === by ? "taken_over" : "handed_over";
}

const firstLineOf = (text: string): string => text.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";

/** One read of the threads: each session and each change is looked up once. */
class ThreadReader {
  private readonly sessions: MessageSessions;
  private readonly changes: ReadonlyMap<string, ChangeFacts>;
  private readonly open: ReadonlySet<string>;

  constructor(
    private readonly db: Database,
    private readonly store: Store,
    signs: SessionSigns,
    threads: readonly (readonly Message[])[],
  ) {
    this.sessions = new MessageSessions(store);
    this.changes = changeFacts(store, threads.flat().flatMap(({ aboutEvent }) => aboutEvent ?? []));
    this.open = new Set(threads.flat().some(({ state }) => state === "working") ? plannerSessionsNow(store, null, signs).open.map(({ id }) => id) : []);
  }

  private session(id: string): MessageSession {
    return this.sessions.now(id);
  }

  /** The user where the record names no session. */
  private party(id: string | null): MessageParty {
    return id === null ? THE_USER : this.session(id);
  }

  private unread(id: string, { state }: Message): UnreadSession {
    const session = this.session(id);
    const isWaiting = state === "active" || state === "submitted";
    return { ...session, hears_at: !isWaiting ? null : hearsAtTurns(session.host) ? "turn" : "start" };
  }

  private issue(id: string): { id: string; title: string } | null {
    return this.db.query("SELECT id, title FROM issues WHERE id = ?").get(id) as { id: string; title: string } | null;
  }

  /** The issue or the pull request the event changed, itself or through a comment, a check or a review on it. */
  private changedItem({ event }: ChangeFacts): ChangedItem | null {
    const row: Record<string, unknown> = Object.assign({}, ...this.store.history(event.recordId).map(({ data }) => data));
    const pullRequestId = event.recordKind === "pull_request" ? event.recordId : row.pull_request_id;
    if (typeof pullRequestId === "string") {
      const found = this.db.query("SELECT title, url FROM pull_requests WHERE id = ?").get(pullRequestId) as { title: string | null; url: string } | null;
      return found && { kind: "pull_request", id: pullRequestId, title: found.title || `Pull request #${found.url.split("/").at(-1)}` };
    }
    const issue = this.issue(event.recordKind === "issue" ? event.recordId : String(row.issue_id));
    return issue && { kind: "issue", ...issue };
  }

  private change(eventId: string): { changed: ChangedItem | null; text: string } {
    const facts = this.changes.get(eventId);
    const changed = facts === undefined ? null : this.changedItem(facts);
    return { changed, text: facts === undefined || changed === null ? LOST_CHANGE : changeSentence(facts) };
  }

  /** What was done to the message after it was sent. A change is claimed or handed over by the very act that makes its request. */
  private steps(message: Message): MessageStep[] {
    const steps = messageSteps(this.store, message.id);
    const [sending] = steps;
    return sending !== undefined && message.aboutEvent !== null && (sending.heldBy ?? sending.to) !== undefined ? steps : steps.slice(1);
  }

  /** The thread with the text it is searched by. */
  thread(messages: readonly Message[]): { thread: MessageThread; searched: string } {
    const first = messages[0]!;
    const change = first.aboutEvent === null ? null : this.change(first.aboutEvent);
    const title = change === null ? firstLineOf(first.body!) : change.changed === null ? change.text : `${change.text} ${change.changed.title}`;
    const holders = this.steps(first).flatMap(({ heldBy }) => (heldBy === undefined ? [] : [this.store.sessions.newestOf(heldBy)]));
    const members = new Set([...messages.flatMap(({ fromSession }) => fromSession ?? []), ...holders]);
    const issue = first.issueId === null ? (change?.changed?.kind === "issue" ? change.changed : null) : this.issue(first.issueId);
    const thread: MessageThread = {
      id: first.id,
      title,
      kind: first.kind as MessageThread["kind"],
      state: first.state!,
      holder: first.heldBy === null ? null : this.session(first.heldBy),
      holder_gone: isHolderGone(first, (id) => this.open.has(id)),
      sender: this.party(first.fromSession),
      to: first.toSession === null ? null : this.session(first.toSession),
      about_change: change !== null,
      sessions: [...members].map((id) => this.session(id)),
      issue: issue && { id: issue.id, title: issue.title },
      changed_at: messages.map(({ updatedAt }) => updatedAt).reduce((a, b) => (a > b ? a : b)),
    };
    return { thread, searched: [title, ...messages.map(({ body }) => body ?? "")].join("\n").toLowerCase() };
  }

  userThread(thread: MessageThread): UserThread {
    const { read, unread } = readersOf(this.store, thread.id);
    return { ...thread, readers: { read: read.length, of: read.length + unread.length } };
  }

  private newerActive(message: Message): MessageThreadDetail["newer_active"] {
    if (message.fromSession !== null) return null;
    const newer = this.store.messages.activeNotices().findLast(({ id, fromSession }) => fromSession === null && id > message.id);
    return newer === undefined ? null : { id: newer.id, text: newer.body! };
  }

  detail(messages: readonly Message[]): MessageThreadDetail {
    const acts = messages.map((message) => ({ message, sent: this.store.history(message.id)[0]!.id, steps: this.steps(message) }));
    // A change's request is claimed by the event that sends it, so its message and that event share a place, the message first.
    const recorded = [...new Set(acts.flatMap(({ sent, steps }) => [sent, ...steps.map(({ event }) => event)]))].sort();
    return {
      thread: this.thread(messages).thread,
      newer_active: this.newerActive(messages[0]!),
      messages: acts.map(({ message, sent, steps }) => {
        const readers = readersOf(this.store, message.id);
        const [read, unread] = [readers.read, readers.unread].map((ids) => ids.filter((id) => id !== message.fromSession));
        return {
          id: message.id,
          place: recorded.indexOf(sent),
          sender: message.fromSession === null ? THE_USER : this.sessions.writerAt(message.fromSession, message.createdAt),
          at: message.createdAt,
          ...(message.aboutEvent === null ? { text: message.body!, changed: null } : this.change(message.aboutEvent)),
          read_by: read!.map((id) => ({ ...this.session(id), read_at: readers.readAt.get(id)! })),
          unread_by: unread!.map((id) => this.unread(id, message)),
          events: steps.map((step) => {
            const kind = eventKind(step);
            const to = kind === "handed_over" ? (step.heldBy ?? step.to) : undefined;
            return { place: recorded.indexOf(step.event), kind, at: step.at, by: this.party(step.by), to: to === undefined ? null : this.session(to), why: step.why ?? null };
          }),
        };
      }),
    };
  }
}

const isIn = (chosen: readonly string[], values: readonly string[]): boolean => chosen.length === 0 || values.some((value) => chosen.includes(value));

/** The page of threads from row `offset` on, the one with the newest message or change first. A session finds the threads it wrote in, claimed or was sent. */
export function messageThreads(db: Database, store: Store, signs: SessionSigns, filters: MessageFilters, offset: number): MessageThreads {
  const ids = db.query("SELECT thread_id AS id FROM messages GROUP BY thread_id ORDER BY max(updated_at) DESC, thread_id DESC").all() as { id: string }[];
  const threads = ids.map(({ id }) => store.messages.thread(id));
  const reader = new ThreadReader(db, store, signs, threads);
  const found = threads
    .map((messages) => reader.thread(messages))
    .filter(({ thread, searched }) => searched.includes(filters.search) && isIn(filters.issue, thread.issue === null ? [] : [thread.issue.id]))
    .map(({ thread }) => thread);
  const kept = found.filter(({ kind, state, sessions, to }) => isIn(filters.kind, [kind]) && isIn(filters.state, [state]) && isIn(filters.session, [...sessions, ...(to === null ? [] : [to])].map(filterValue)));
  const { user = [], sessions: between = [] } = Object.groupBy(kept, ({ sender }) => (sender.is_user ? "user" : "sessions"));
  const isActive = ({ state }: MessageThread): number => (state === "active" ? 1 : 0);
  return {
    rows: between.slice(offset, offset + PAGE_SIZE),
    from_user: user.sort((a, b) => isActive(b) - isActive(a) || (a.id < b.id ? 1 : -1)).map((thread) => reader.userThread(thread)),
    matching: between.length,
    total: threads.length,
    offered: found.map(({ kind, state, to, sessions }) => ({ kind, state, to, sessions })),
  };
}

/** The thread with its messages, oldest first; null when no thread has this id. */
export function messageThread(db: Database, store: Store, signs: SessionSigns, id: string): MessageThreadDetail | null {
  const messages = store.messages.thread(id);
  return messages.length === 0 ? null : new ThreadReader(db, store, signs, [messages]).detail(messages);
}
