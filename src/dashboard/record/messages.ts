// The reads behind the Messages page: the threads of the messages between planner sessions, and one thread as a conversation. Who read a
// message, what was done to it and whether its holder is gone are the engine's own reads; a change is told by its title, never by its id.
import type { Database } from "bun:sqlite";
import { changeLines, isHolderGone, type Message, type MessageState, type MessageStep, messageSteps, plannerSessionsNow, readersOf, type SessionSigns, type Store } from "../../engine/index.ts";

/** A session as the page names it: by its address, or by its host while it has none. */
export type MessageSession = { address: string | null; host: string };
/** The issue or the pull request an outside change was made to. */
export type ChangedItem = { kind: "issue" | "pull_request"; id: string; title: string };

export type MessageThread = {
  id: string;
  /** The first line of its first message, as Markdown, or the change it claims. */
  title: string;
  kind: "notice" | "request";
  state: MessageState;
  holder: MessageSession | null;
  /** Whether it is claimed by a session that is no longer open. */
  holder_gone: boolean;
  sender: MessageSession;
  /** Null for every session. */
  to: MessageSession | null;
  /** Whether it is the claim of a change on the remote, which was sent to no session. */
  about_change: boolean;
  /** Every session that wrote in it or claimed it, the sender first. */
  sessions: MessageSession[];
  issue: { id: string; title: string } | null;
  changed_at: string;
};

/** What a session did to a message after it was sent; `taken_over` is a claim of what a session that is gone held. */
export type MessageEventKind = "claimed" | "taken_over" | "handed_over" | "withdrawn" | "declined" | "given_up" | "done" | "lifted";
/** `place` orders the thread's messages and events together, by when each was recorded. */
export type MessageEvent = { place: number; kind: MessageEventKind; at: string; by: MessageSession; to: MessageSession | null; why: string | null };

export type ThreadMessage = {
  id: string;
  place: number;
  sender: MessageSession;
  at: string;
  /** Its Markdown; for a claimed change, what changed, as plain text. */
  text: string;
  /** What a request that claims an outside change is about; null for a message with a text of its own. */
  changed: ChangedItem | null;
  /** The sessions it went to, but for its sender, who is told only of what others do with it. */
  read_by: MessageSession[];
  unread_by: MessageSession[];
  events: MessageEvent[];
};

/** GET /api/messages/:id. */
export type MessageThreadDetail = { thread: MessageThread; messages: ThreadMessage[] };

/** GET /api/messages: `offered` has the values of each thread the search and the issue leave, for the menus to count. */
export type MessageThreads = { rows: MessageThread[]; matching: number; total: number; offered: Array<Pick<MessageThread, "kind" | "state" | "to" | "sessions">> };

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

const ID = "[0-7][0-9A-HJKMNP-TV-Z]{25}";
const ITEM_NAMED = [
  // The title is a JSON string, so one that holds a colon is read whole.
  new RegExp(String.raw`^${ID}(?: "(?:[^"\\]|\\.)*")?: `),
  /^pull request (?:#\d+ )?\S* \((?:no feature branch is open for it|feature branch [^:]*)\): /,
];
/** What a line adds for an agent alone: ids, links, the tool to call next, the syncer's part and the time, which the page shows itself. */
const FOR_AGENTS = [
  new RegExp(String.raw` \((?:comment|review) ${ID}; pull request ${ID}\)$`),
  /; failed_check_list with pull_request .*$/,
  / at \d{4}-\d\d-\d\dT[\d:.]+Z(?:, submitted at \S+)?$/,
  /, read by tmb's syncer$/,
  /, through tmb's syncer/g,
  /, (?:"https?:\/\/[^"]*"|no link)/g,
];

/** What changed, from the engine's line of a change: without the item it names first, which the page links by its title, and without any id. */
function whatChanged(line: string): string {
  const told = [...ITEM_NAMED, ...FOR_AGENTS].reduce((text, part) => text.replace(part, ""), line);
  return told.replace(new RegExp(String.raw`\bfailed check ${ID} `, "g"), "failed check ");
}

const firstLineOf = (text: string): string => text.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";

/** One read of the threads: each session and each change is looked up once. */
class ThreadReader {
  private readonly named = new Map<string, MessageSession>();
  private readonly lines: ReadonlyMap<string, string>;
  private readonly open: ReadonlySet<string>;

  constructor(
    private readonly db: Database,
    private readonly store: Store,
    signs: SessionSigns,
    threads: readonly (readonly Message[])[],
  ) {
    this.lines = changeLines(store, threads.flat().flatMap(({ aboutEvent }) => aboutEvent ?? []));
    this.open = new Set(threads.flat().some(({ state }) => state === "working") ? plannerSessionsNow(store, null, signs).open.map(({ id }) => id) : []);
  }

  private session(id: string): MessageSession {
    const now = this.store.sessions.newestOf(id);
    const known = this.named.get(now);
    if (known !== undefined) return known;
    const { name, host } = this.store.getSession(now)!;
    const session = { address: name, host };
    this.named.set(now, session);
    return session;
  }

  private issue(id: string): { id: string; title: string } | null {
    return this.db.query("SELECT id, title FROM issues WHERE id = ?").get(id) as { id: string; title: string } | null;
  }

  /** The issue or the pull request the event changed, itself or through a comment, a check or a review on it. */
  private changedItem(eventId: string): ChangedItem | null {
    const [event] = this.store.eventsById([eventId]);
    if (event === undefined) return null;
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
    const line = this.lines.get(eventId);
    return { changed: this.changedItem(eventId), text: line === undefined ? LOST_CHANGE : whatChanged(line) };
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
    const title = change === null ? firstLineOf(first.body!) : change.changed === null ? change.text : `${change.changed.title}: ${change.text}`;
    const holders = this.steps(first).flatMap(({ heldBy }) => (heldBy === undefined ? [] : [this.store.sessions.newestOf(heldBy)]));
    const members = new Set([...messages.map(({ fromSession }) => fromSession), ...holders]);
    const issue = first.issueId === null ? (change?.changed?.kind === "issue" ? change.changed : null) : this.issue(first.issueId);
    const thread: MessageThread = {
      id: first.id,
      title,
      kind: first.kind as MessageThread["kind"],
      state: first.state!,
      holder: first.heldBy === null ? null : this.session(first.heldBy),
      holder_gone: isHolderGone(first, (id) => this.open.has(id)),
      sender: this.session(first.fromSession),
      to: first.toSession === null ? null : this.session(first.toSession),
      about_change: change !== null,
      sessions: [...members].map((id) => this.session(id)),
      issue: issue && { id: issue.id, title: issue.title },
      changed_at: messages.map(({ updatedAt }) => updatedAt).reduce((a, b) => (a > b ? a : b)),
    };
    return { thread, searched: [title, ...messages.map(({ body }) => body ?? "")].join("\n").toLowerCase() };
  }

  detail(messages: readonly Message[]): MessageThreadDetail {
    const acts = messages.map((message) => ({ message, sent: this.store.history(message.id)[0]!.id, steps: this.steps(message) }));
    // A change's request is claimed by the event that sends it, so its message and that event share a place, the message first.
    const recorded = [...new Set(acts.flatMap(({ sent, steps }) => [sent, ...steps.map(({ event }) => event)]))].sort();
    return {
      thread: this.thread(messages).thread,
      messages: acts.map(({ message, sent, steps }) => {
        const readers = readersOf(this.store, message.id);
        const [read, unread] = [readers.read, readers.unread].map((ids) => ids.filter((id) => id !== message.fromSession).map((id) => this.session(id)));
        return {
          id: message.id,
          place: recorded.indexOf(sent),
          sender: this.session(message.fromSession),
          at: message.createdAt,
          ...(message.aboutEvent === null ? { text: message.body!, changed: null } : this.change(message.aboutEvent)),
          read_by: read!,
          unread_by: unread!,
          events: steps.map((step) => {
            const kind = eventKind(step);
            const to = kind === "handed_over" ? (step.heldBy ?? step.to) : undefined;
            return { place: recorded.indexOf(step.event), kind, at: step.at, by: this.session(step.by), to: to === undefined ? null : this.session(to), why: step.why ?? null };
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
  return {
    rows: kept.slice(offset, offset + PAGE_SIZE),
    matching: kept.length,
    total: threads.length,
    offered: found.map(({ kind, state, to, sessions }) => ({ kind, state, to, sessions })),
  };
}

/** The thread with its messages, oldest first; null when no thread has this id. */
export function messageThread(db: Database, store: Store, signs: SessionSigns, id: string): MessageThreadDetail | null {
  const messages = store.messages.thread(id);
  return messages.length === 0 ? null : new ThreadReader(db, store, signs, [messages]).detail(messages);
}
