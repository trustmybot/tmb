// The Messages page: the threads between conversations with a planner, the user's messages to all of them, and one thread in full. Each `NamedSession` is a conversation, named once however many sessions it had.
import type { NamedSession } from "./work.ts";

/** Who wrote a message or acted on it: a conversation, or the user, for whom all that names a conversation is null. */
export type MessageParty = (NamedSession & { is_user?: undefined }) | ({ is_user: true } & Record<keyof NamedSession, null>);

/** The issue or the pull request an outside change was made to. */
export type ChangedItem = { kind: "issue" | "pull_request"; id: string; title: string };

/**
 * What a claimed failed check that ran on no pull request of its own is about: the base branch, with the page of the check that failed there, null
 * for a pass or where the remote gives none; or the pull requests of the merge queue's commit, the first few, with how many `more` there are.
 */
export type CheckedBranch = { kind: "base_branch"; title: string; url: string | null } | { kind: "merge_queue"; pull_requests: ChangedItem[]; more: number };

export type MessageState = "active" | "lifted" | "submitted" | "working" | "completed" | "canceled" | "failed" | "rejected";

export type MessageThread = {
  id: string;
  /** The first line of its first message, as Markdown, or the change it claims as a sentence. */
  title: string;
  kind: "notice" | "request";
  state: MessageState;
  holder: NamedSession | null;
  /** Whether it is claimed by a conversation that is no longer open. */
  holder_gone: boolean;
  sender: MessageParty;
  /** Null for every conversation. */
  to: NamedSession | null;
  /** Whether it is the claim of a change on the remote, which was sent to no conversation. */
  about_change: boolean;
  /** Every conversation that wrote in it or claimed it, the sender first; the user is none. */
  sessions: NamedSession[];
  issue: { id: string; title: string } | null;
  changed_at: string;
};

/** A message of the user's to every conversation: how many of those it went to have read it. Once it has ended, it is held to have gone to its readers alone. */
export type UserThread = MessageThread & { readers: { read: number; of: number } };

/** What a conversation did to a message after it was sent; `taken_over` is a claim of what one that is gone held. */
export type MessageEventKind = "claimed" | "taken_over" | "handed_over" | "withdrawn" | "declined" | "given_up" | "done" | "lifted";
/** `place` orders the thread's messages and events together, by when each was recorded. */
export type MessageEvent = { place: number; kind: MessageEventKind; at: string; by: MessageParty; to: NamedSession | null; why: string | null };

/** `hears_at` is how it will hear of the message: tmb wakes it, or its host tells it at its next turn, or only at its start or when it lists its messages. Null unless that is an active notice or a request nobody has claimed. */
export type UnreadSession = NamedSession & { hears_at: "woken" | "turn" | "start" | null };

export type ReadSession = NamedSession & { read_at: string };

type BotobWakeEvidence = {
  sessionId: string;
  transport: "botob";
  dispatchClaimed: boolean;
  enqueue: string | null;
  delivery: string | null;
};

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
  /** The conversations it went to, but for its sender, who is told only of what others do with it. */
  read_by: ReadSession[];
  unread_by: UnreadSession[];
  events: MessageEvent[];
  botob_delivery?: BotobWakeEvidence[];
};

/** GET /api/messages/:id. */
export type MessageThreadDetail = {
  thread: MessageThread;
  messages: ThreadMessage[];
  /** Of a message of the user's, the newest active one the user sent after it. */
  newer_active: { id: string; text: string } | null;
};

/** How many threads the search leaves hold these values, for the menus to count; `sessions` has the value the session filter takes for each conversation in them. */
export type OfferedThreads = Pick<MessageThread, "kind" | "state"> & { sessions: string[]; count: number };

/**
 * GET /api/messages: `rows` and `matching` are the threads between conversations, a page at a time, and `total` counts these and the user's
 * messages before the search and the menus' filters. The first page alone has `from_user`, every message of the user's that the filters keep,
 * the active ones first, then the newest, and what the menus offer: `offered`, and in `sessions` each conversation it names. With an issue,
 * whose page has none of these, they are empty, and only the threads about it are read and counted.
 */
export type MessageThreads = { rows: MessageThread[]; from_user: UserThread[]; matching: number; total: number; offered: OfferedThreads[]; sessions: NamedSession[] };

/** GET /api/broadcasts: the most characters a message of the user's may have. */
export type NoticeLimits = { text_max: number };
