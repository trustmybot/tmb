// The messages to planner sessions, from each other or from the user (trustmybot/tmb#1146): a notice to every session, a request that one session claims, and an
// answer to one session. A request may be about an outside change in place of a text of its own: that is how a session claims the change.
// Which sessions may claim, hand over or lift is the caller's to decide; this file keeps that of two claims one is refused.
import { newId } from "../platform/index.ts";
import type { Actor } from "./actor.ts";
import { conversationIdOf, newestInChain } from "./conversations.ts";
import { type EventLog, actorOf } from "./event-log.ts";
import type { MessageKind, MessageState } from "./values.ts";

/** A message as it stands now: each session it names is the current one of that session's conversation, whose id comes with it. */
export type Message = {
  id: string;
  /** The first message of its thread, itself for that one. */
  threadId: string;
  kind: MessageKind;
  /** Null on a notice the user sent. */
  fromSession: string | null;
  fromConversationId: string | null;
  /** The session it is for; null for every planner session. */
  toSession: string | null;
  toConversationId: string | null;
  /** Its text; null on a request about an outside change. */
  body: string | null;
  /** The event of the outside change a request is about. */
  aboutEvent: string | null;
  issueId: string | null;
  /** Null on an answer, which has none. */
  state: MessageState | null;
  /** The session that claimed a request. */
  heldBy: string | null;
  heldByConversationId: string | null;
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};

/** A message to add; with no `threadId` it starts a thread. A notice starts active and a request submitted. */
export type NewMessage = { threadId?: string; issueId?: string } & (
  | { kind: "notice"; fromSession: string | null; body: string; toSession?: string }
  | { kind: "request"; fromSession: string; body: string; aboutEvent?: undefined; toSession?: string }
  | { kind: "request"; fromSession: string; aboutEvent: string; body?: undefined; toSession?: string }
  | { kind: "answer"; fromSession: string; body: string; toSession: string }
);

/** What changes on a message; a field left out stays as it is. */
export type MessageChanges = Partial<Pick<Message, "state" | "heldBy" | "toSession">>;

/** Whether the user sent it. The record's columns alone say so, never the text or a session's address: the schema refuses one from no session that the user did not make. */
export const isFromUser = ({ fromSession }: Pick<Message, "fromSession">): boolean => fromSession === null;

/** What a claim came to: the request as it is now, whose `heldBy` names the holder, also when the claim is refused. */
export type RequestClaim = { claimed: boolean; request: Message };

type MessageRow = {
  id: string;
  thread_id: string;
  kind: MessageKind;
  from_session: string | null;
  to_session: string | null;
  body: string | null;
  about_event: string | null;
  issue_id: string | null;
  state: MessageState | null;
  held_by: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** The key of a message's updated event that says why its sender, holder or addressee ended it. */
const WHY = "why";

const FIRST_STATE = { notice: "active", request: "submitted", answer: null } as const;

export class MessageRepository {
  constructor(private readonly log: EventLog) {}

  create(actor: Actor, message: NewMessage): Message {
    return this.add(actor, message, FIRST_STATE[message.kind], null);
  }

  private add(actor: Actor, message: NewMessage, state: MessageState | null, heldBy: string | null): Message {
    return this.log.transaction(() => {
      // Its id is after every other one, also after one another process made while its clock was ahead, as a thread is read in the order of the ids.
      const { newest } = this.log.db.query("SELECT max(id) AS newest FROM messages").get() as { newest: string | null };
      const id = newId(newest ?? undefined);
      this.log.create(
        actor,
        "message",
        {
          thread_id: message.threadId ?? id,
          kind: message.kind,
          from_session: message.fromSession ?? undefined,
          to_session: message.toSession,
          body: message.body,
          about_event: message.kind === "request" ? message.aboutEvent : undefined,
          issue_id: message.issueId,
          state: state ?? undefined,
          held_by: heldBy ?? undefined,
        },
        id,
      );
      return this.get(id)!;
    });
  }

  private toMessage(row: MessageRow): Message {
    const now = (session: string | null): string | null => (session === null ? null : newestInChain(this.log, session));
    const conversationOf = (session: string | null): string | null => (session === null ? null : conversationIdOf(this.log, session));
    return {
      id: row.id,
      threadId: row.thread_id,
      kind: row.kind,
      fromSession: now(row.from_session),
      fromConversationId: conversationOf(row.from_session),
      toSession: now(row.to_session),
      toConversationId: conversationOf(row.to_session),
      body: row.body,
      aboutEvent: row.about_event,
      issueId: row.issue_id,
      state: row.state,
      heldBy: now(row.held_by),
      heldByConversationId: conversationOf(row.held_by),
      createdBy: actorOf(row.created_by),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  get(id: string): Message | null {
    const row = this.log.db.query("SELECT * FROM messages WHERE id = ?").get(id) as MessageRow | null;
    return row === null ? null : this.toMessage(row);
  }

  /** The thread's messages, oldest first. */
  thread(threadId: string): Message[] {
    return this.list("thread_id = ?", threadId);
  }

  /** The notices not lifted yet, oldest first. */
  activeNotices(): Message[] {
    return this.list("kind = 'notice' AND state = 'active'");
  }

  /** The requests to every session that none has claimed, oldest first. */
  unclaimedToAll(): Message[] {
    return this.list("kind = 'request' AND state = 'submitted' AND to_session IS NULL");
  }

  /** The requests that did not end, claimed or not, oldest first. */
  openRequests(): Message[] {
    return this.list("kind = 'request' AND state IN ('submitted', 'working')");
  }

  /** The request that stands for an outside change: one still open, or whose work was done; null when the change can be claimed. */
  ofChange(aboutEvent: string): Message | null {
    return this.list("about_event = ? AND state NOT IN ('canceled', 'rejected', 'failed')", aboutEvent)[0] ?? null;
  }

  /** The requests a session claimed and did not end yet, oldest first. */
  held(): Message[] {
    return this.list("kind = 'request' AND state = 'working'");
  }

  private list(where: string, ...values: string[]): Message[] {
    return (this.log.db.query(`SELECT * FROM messages WHERE ${where} ORDER BY id`).all(...values) as MessageRow[]).map((row) => this.toMessage(row));
  }

  /** Changes a message, with `why` in the event alone; writes nothing when nothing differs. */
  update(actor: Actor, id: string, changes: MessageChanges, why?: string): void {
    this.log.transaction(() => {
      const held = this.get(id);
      if (held === null) throw new Error(`no message ${id}`);
      const columns = { state: "state", heldBy: "held_by", toSession: "to_session" } as const;
      const fields = Object.keys(columns) as (keyof typeof columns)[];
      const data = Object.fromEntries(fields.filter((field) => changes[field] !== undefined && changes[field] !== held[field]).map((field) => [columns[field], changes[field]]));
      if (Object.keys(data).length > 0) this.log.update(actor, "message", id, why === undefined ? data : { ...data, [WHY]: why });
    });
  }

  /**
   * Gives the request to `session` if none has claimed it. It is read and written under one write lock, so of two claims the second is
   * refused. A session that claims what it holds is not refused; a request that ended is.
   */
  claim(actor: Actor, id: string, session: string): RequestClaim {
    return this.log.transaction(() => {
      const request = this.get(id);
      if (request?.kind !== "request") throw new Error(`no request ${id}`);
      if (request.state !== "submitted") return { claimed: request.state === "working" && request.heldBy === session, request };
      this.update(actor, id, { state: "working", heldBy: session });
      return { claimed: true, request: this.get(id)! };
    });
  }

  /** Claims the outside change of the event for `session`: a request about it that did not end without the work, or else a new one. */
  claimChange(actor: Actor, change: { aboutEvent: string; issueId?: string }, session: string): RequestClaim {
    return this.log.transaction(() => {
      const held = this.ofChange(change.aboutEvent);
      if (held !== null) return this.claim(actor, held.id, session);
      return { claimed: true, request: this.add(actor, { kind: "request", fromSession: session, ...change }, "working", session) };
    });
  }
}
