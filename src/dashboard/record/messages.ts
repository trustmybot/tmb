// The reads behind the Messages page: the threads of the messages between planner sessions, the user's own to all of them, and one thread as a conversation. Who read a
// message, what was done to it and whether its holder is gone are the engine's own reads; a change is told as a sentence, never by its id.
import type { Database } from "bun:sqlite";
import { type ChangeFacts, changeFacts, type FailedCheck, type Hearing, hearsAtTurns, isHolderGone, loginsByRepo, type Message, type MessageState, type MessageStep, messageSteps, plannerSessionsNow, postRow, readersOf, type Session, type SessionSigns, type Store, wokenBy } from "../../engine/index.ts";
import type { NamedSession } from "../answers/index.ts";
import { branchCheckSentence, changeSentence, goneCheckSentence, inOneLine } from "./change-sentences.ts";
import { NamedSessions } from "./named-sessions.ts";

/** Who wrote a message or acted on it: a session, or the user, for whom all that names a session is null. */
export type MessageParty = (NamedSession & { is_user?: undefined }) | ({ is_user: true } & Record<keyof NamedSession, null>);
const THE_USER = { is_user: true, address: null, host: null, name: null, started_at: null, told_by: null, billed_as: null, api: null } as const satisfies MessageParty;
/** The issue or the pull request an outside change was made to. */
export type ChangedItem = { kind: "issue" | "pull_request"; id: string; title: string };
/**
 * What a claimed failed check that ran on no pull request of its own is about: the base branch, with the page of the check that failed there, null
 * for a pass or where the remote gives none; or the pull requests of the merge queue's commit, the first few, with how many `more` there are.
 */
export type CheckedBranch = { kind: "base_branch"; title: string; url: string | null } | { kind: "merge_queue"; pull_requests: ChangedItem[]; more: number };

export type MessageThread = {
  id: string;
  /** The first line of its first message, as Markdown, or the change it claims as a sentence. */
  title: string;
  kind: "notice" | "request";
  state: MessageState;
  holder: NamedSession | null;
  /** Whether it is claimed by a session that is no longer open. */
  holder_gone: boolean;
  sender: MessageParty;
  /** Null for every session. */
  to: NamedSession | null;
  /** Whether it is the claim of a change on the remote, which was sent to no session. */
  about_change: boolean;
  /** Every session that wrote in it or claimed it, the sender first; the user is none. */
  sessions: NamedSession[];
  issue: { id: string; title: string } | null;
  changed_at: string;
};

/** A message of the user's to every session: how many of the sessions it went to have read it. Once it has ended, it is held to have gone to its readers alone. */
export type UserThread = MessageThread & { readers: { read: number; of: number } };

/** What a session did to a message after it was sent; `taken_over` is a claim of what a session that is gone held. */
export type MessageEventKind = "claimed" | "taken_over" | "handed_over" | "withdrawn" | "declined" | "given_up" | "done" | "lifted";
/** `place` orders the thread's messages and events together, by when each was recorded. */
export type MessageEvent = { place: number; kind: MessageEventKind; at: string; by: MessageParty; to: NamedSession | null; why: string | null };

/** `hears_at` is how it will hear of the message: tmb wakes it, or its host tells it at its next turn, or only at its start or when it lists its messages. Null unless that is an active notice or a request nobody has claimed. */
export type UnreadSession = NamedSession & { hears_at: "woken" | "turn" | "start" | null };

/** How an open session hears of a message that wakes it. */
export type HearingReader = (session: Session) => Hearing;

export type ReadSession = NamedSession & { read_at: string };

export type ThreadMessage = {
  id: string;
  place: number;
  /** With the model it used by then, where the record tells. */
  sender: MessageParty;
  at: string;
  /** Its Markdown; for a claimed change, who did what as plain text, which the title of what it was done to ends. */
  text: string;
  /** What a request that claims an outside change is about; null for a message with a text of its own, and for a change the record lacks. */
  changed: ChangedItem | CheckedBranch | null;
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

/** How many threads the search leaves hold these values, for the menus to count; `sessions` has the value the session filter takes for each session in them. */
export type OfferedThreads = Pick<MessageThread, "kind" | "state"> & { sessions: string[]; count: number };

/**
 * GET /api/messages: `rows` and `matching` are the threads between sessions, a page at a time, and `total` counts these and the user's
 * messages before the search and the menus' filters. The first page alone has `from_user`, every message of the user's that the filters keep,
 * the active ones first, then the newest, and what the menus offer: `offered`, and in `sessions` each session it names. With an issue,
 * whose page has none of these, they are empty, and only the threads about it are read and counted.
 */
export type MessageThreads = { rows: MessageThread[]; from_user: UserThread[]; matching: number; total: number; offered: OfferedThreads[]; sessions: NamedSession[] };

export type MessageFilters = { session: string[]; kind: string[]; state: string[]; issue: string[]; search: string };

const PAGE_SIZE = 50;
const LOST_CHANGE = "A change the record no longer holds";
const HOST_PREFIX = "host:";
/** The most pull requests of a merge queue's commit that are named; the rest are counted. */
const PULL_REQUESTS_MAX = 3;

/** The words that end a claimed change's sentence. */
function changedWords(changed: ChangedItem | CheckedBranch): string {
  if (changed.kind !== "merge_queue") return changed.title;
  return inOneLine([...changed.pull_requests.map(({ title }) => title), ...(changed.more > 0 ? [`${changed.more} more`] : [])]);
}

/** The value the session filter holds for a session: an address has no colon, so none is read as a host. */
const filterValue = ({ address, host }: NamedSession): string => address ?? `${HOST_PREFIX}${host}`;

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
  private readonly sessions: NamedSessions;
  private readonly changes: ReadonlyMap<string, ChangeFacts>;
  private logins: ReturnType<typeof loginsByRepo> | null = null;
  private openNow: ReadonlyMap<string, Session> | null = null;

  constructor(
    private readonly db: Database,
    private readonly store: Store,
    private readonly signs: SessionSigns,
    threads: readonly (readonly Message[])[],
  ) {
    this.sessions = new NamedSessions(store);
    this.changes = changeFacts(store, threads.flat().flatMap(({ aboutEvent }) => aboutEvent ?? []));
  }

  /** The open sessions by id, looked up only once a message asks for them. */
  private open(): ReadonlyMap<string, Session> {
    this.openNow ??= new Map(plannerSessionsNow(this.store, null, this.signs).open.map((session) => [session.id, session]));
    return this.openNow;
  }

  private session(id: string): NamedSession {
    return this.sessions.now(id);
  }

  /** The user where the record names no session. */
  private party(id: string | null): MessageParty {
    return id === null ? THE_USER : this.session(id);
  }

  private isWoken(id: string, message: Message, hearing: HearingReader): boolean {
    const target = wokenBy(this.store, message);
    if (target !== "every" && target !== id) return false;
    const session = this.open().get(id);
    return session !== undefined && hearing(session) === "woken";
  }

  private unread(id: string, message: Message, hearing: HearingReader): UnreadSession {
    const session = this.session(id);
    const isWaiting = message.state === "active" || message.state === "submitted";
    if (!isWaiting) return { ...session, hears_at: null };
    return { ...session, hears_at: this.isWoken(id, message, hearing) ? "woken" : hearsAtTurns(session.host) ? "turn" : "start" };
  }

  private issue(id: string): { id: string; title: string } | null {
    return this.db.query("SELECT id, title FROM issues WHERE id = ?").get(id) as { id: string; title: string } | null;
  }

  private pullRequest(id: string): ChangedItem | null {
    const found = this.db.query("SELECT title, url FROM pull_requests WHERE id = ?").get(id) as { title: string | null; url: string } | null;
    return found && { kind: "pull_request", id, title: found.title || `Pull request #${found.url.split("/").at(-1)}` };
  }

  /** Whether a stranger's code may have chosen the names of the checks on this pull request. One tmb linked to its own work runs the project's. */
  private isStrangersCode(pullRequestId: string): boolean {
    const row = this.store.mirror.rowOf("pull_request", pullRequestId);
    if (row === null || row.link_source === "tmb") return false;
    const textOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
    const [login, role] = [textOf(row.author), textOf(row.author_association)];
    // With neither read, the row is older than the read of writers, and not a stranger's.
    if (login === null && role === null) return false;
    this.logins ??= loginsByRepo(this.store);
    return postRow(login, role, this.logins(row.repo_id), null) === 4;
  }

  /** A failed check on a base branch or in a merge queue, or what ended it. */
  private branchCheck({ event }: ChangeFacts, check: FailedCheck): { changed: CheckedBranch; text: string } {
    const isPass = "next_pass_commit" in event.data;
    const isGone = check.ranOn === "base_branch" && event.data.no_pass === 1;
    const repo = this.store.repoNameById(check.repoId);
    const branch = repo === null ? check.branch! : `${check.branch} of ${repo}`;
    if (check.ranOn === "base_branch") {
      const changed: CheckedBranch = { kind: "base_branch", title: branch, url: isPass || isGone ? null : check.url };
      if (isGone) return { changed, text: goneCheckSentence(check.name, this.store.failedChecks.onBranch.goneAfterCommits) };
      return { changed, text: branchCheckSentence(check.name, { ranOn: check.ranOn, branch, hasPullRequests: false }, isPass) };
    }
    const tied = this.store.failedChecks.pullRequestsTiedTo(check.id);
    const shown = tied.slice(0, PULL_REQUESTS_MAX).flatMap((id) => this.pullRequest(id) ?? []);
    const name = tied.some((id) => this.isStrangersCode(id)) ? null : check.name;
    return {
      changed: { kind: "merge_queue", pull_requests: shown, more: tied.length - shown.length },
      text: branchCheckSentence(name, { ranOn: check.ranOn, branch, hasPullRequests: tied.length > 0 }, isPass),
    };
  }

  /** The issue or the pull request the event changed, itself or through a comment, a check or a review on it. */
  private changedItem({ event }: ChangeFacts): ChangedItem | null {
    const row: Record<string, unknown> = Object.assign({}, ...this.store.history(event.recordId).map(({ data }) => data));
    const pullRequestId = event.recordKind === "pull_request" ? event.recordId : row.pull_request_id;
    if (typeof pullRequestId === "string") return this.pullRequest(pullRequestId);
    const issue = this.issue(event.recordKind === "issue" ? event.recordId : String(row.issue_id));
    return issue && { kind: "issue", ...issue };
  }

  private change(eventId: string): { changed: ChangedItem | CheckedBranch | null; text: string } {
    const facts = this.changes.get(eventId);
    const check = facts?.event.recordKind === "failed_check" ? this.store.getFailedCheck(facts.event.recordId) : null;
    if (facts !== undefined && check !== null && check.ranOn !== "pull_request") return this.branchCheck(facts, check);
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
    const title = change === null ? firstLineOf(first.body!) : change.changed === null ? change.text : `${change.text} ${changedWords(change.changed)}`.trimEnd();
    const holders = this.steps(first).flatMap(({ heldBy }) => (heldBy === undefined ? [] : [this.store.sessions.newestOf(heldBy)]));
    const members = new Set([...messages.flatMap(({ fromSession }) => fromSession ?? []), ...holders]);
    const issue = first.issueId === null ? (change?.changed?.kind === "issue" ? change.changed : null) : this.issue(first.issueId);
    const thread: MessageThread = {
      id: first.id,
      title,
      kind: first.kind as MessageThread["kind"],
      state: first.state!,
      holder: first.heldBy === null ? null : this.session(first.heldBy),
      holder_gone: isHolderGone(first, (id) => this.open().has(id)),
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

  detail(messages: readonly Message[], hearing: HearingReader): MessageThreadDetail {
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
          sender: this.party(message.fromSession),
          at: message.createdAt,
          ...(message.aboutEvent === null ? { text: message.body!, changed: null } : this.change(message.aboutEvent)),
          read_by: read!.map((id) => ({ ...this.session(id), read_at: readers.readAt.get(id)! })),
          unread_by: unread!.map((id) => this.unread(id, message, hearing)),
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

/** The value the claimed change's record holds in `column` once its events are folded, null when it holds none. */
const newestOfClaimed = (column: string): string =>
  `(SELECT json_extract(given.data, '$.${column}') FROM events given WHERE given.record_id = claimed.record_id AND json_type(given.data, '$.${column}') IS NOT NULL ORDER BY given.id DESC LIMIT 1)`;

/** The threads about one of the issues in the JSON list, by the rule of ThreadReader.thread: the issue the first message names, else the one the change it claims was made to. */
const ABOUT_ISSUES = `WHERE thread_id IN (
  SELECT first.id FROM messages first LEFT JOIN events claimed ON claimed.id = first.about_event
   WHERE first.id = first.thread_id AND coalesce(first.issue_id, CASE
     WHEN claimed.record_kind = 'pull_request' OR ${newestOfClaimed("pull_request_id")} IS NOT NULL THEN NULL
     WHEN claimed.record_kind = 'issue' THEN claimed.record_id
     ELSE ${newestOfClaimed("issue_id")} END) IN (SELECT value FROM json_each(?)))`;

/** Every thread's id, or those of the threads about `issues` when it names any, the one with the newest message or change first. */
function threadIds(db: Database, issues: readonly string[]): string[] {
  const [about, values] = issues.length === 0 ? ["", []] : [ABOUT_ISSUES, [JSON.stringify(issues)]];
  const rows = db.query(`SELECT thread_id AS id FROM messages ${about} GROUP BY thread_id ORDER BY max(updated_at) DESC, thread_id DESC`).all(...values) as { id: string }[];
  return rows.map(({ id }) => id);
}

const sessionsOf = ({ sessions, to }: MessageThread): NamedSession[] => [...sessions, ...(to === null ? [] : [to])];

/** What the menus offer of these threads, in the order the threads first hold it. */
function offeredOf(threads: readonly MessageThread[]): Pick<MessageThreads, "offered" | "sessions"> {
  const groups = new Map<string, OfferedThreads>();
  const named = new Map<string, NamedSession>();
  for (const thread of threads) {
    const { kind, state } = thread;
    const held = new Map(sessionsOf(thread).map((session) => [filterValue(session), session]));
    for (const [value, session] of held) named.set(value, session);
    const sessions = [...held.keys()];
    const key = JSON.stringify([kind, state, sessions.toSorted()]);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { kind, state, sessions, count: 1 });
    else group.count += 1;
  }
  return { offered: [...groups.values()], sessions: [...named.values()] };
}

/** The page of threads from row `offset` on, the one with the newest message or change first. A session finds the threads it wrote in, claimed or was sent. */
export function messageThreads(db: Database, store: Store, signs: SessionSigns, filters: MessageFilters, offset: number): MessageThreads {
  const threads = threadIds(db, filters.issue).map((id) => store.messages.thread(id));
  const reader = new ThreadReader(db, store, signs, threads);
  const found = threads
    .map((messages) => reader.thread(messages))
    .filter(({ searched }) => searched.includes(filters.search))
    .map(({ thread }) => thread);
  const kept = found.filter((thread) => isIn(filters.kind, [thread.kind]) && isIn(filters.state, [thread.state]) && isIn(filters.session, sessionsOf(thread).map(filterValue)));
  const { user = [], sessions: between = [] } = Object.groupBy(kept, ({ sender }) => (sender.is_user ? "user" : "sessions"));
  const page = { rows: between.slice(offset, offset + PAGE_SIZE), matching: between.length, total: threads.length };
  if (offset > 0 || filters.issue.length > 0) return { ...page, from_user: [], offered: [], sessions: [] };
  const isActive = ({ state }: MessageThread): number => (state === "active" ? 1 : 0);
  return {
    ...page,
    from_user: user.sort((a, b) => isActive(b) - isActive(a) || (a.id < b.id ? 1 : -1)).map((thread) => reader.userThread(thread)),
    ...offeredOf(found),
  };
}

/** The thread with its messages, oldest first; null when no thread has this id. */
export function messageThread(db: Database, store: Store, signs: SessionSigns, hearing: HearingReader, id: string): MessageThreadDetail | null {
  const messages = store.messages.thread(id);
  return messages.length === 0 ? null : new ThreadReader(db, store, signs, [messages]).detail(messages, hearing);
}
