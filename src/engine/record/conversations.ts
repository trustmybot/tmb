// The conversations the user has with a planner, above the sessions its host keeps of each: a clear, and whatever else makes a host start
// another transcript file, gives a conversation a new session. The conversation alone holds the address, the shown name and the labels, so
// they stay whichever of its sessions is in use. One with no session left is read nowhere.
import type { Actor } from "./actor.ts";
import { moveUntold } from "./deliveries.ts";
import { type EventLog, actorOf } from "./event-log.ts";
import type { SessionNameSource } from "./values.ts";

export type Conversation = {
  id: string;
  host: string;
  /** The host's own permanent id for the conversation; null when it gives none. */
  hostConversationId: string | null;
  /** The address tmb shows and routes by; null until one is first needed. */
  name: string | null;
  nameSource: SessionNameSource | null;
  /** The name as the host last gave it, whatever `name` is. */
  hostName: string | null;
  /** The labels of the areas the Human gave the conversation; empty when it owns none. */
  areas: string[];
  /** Its current session: the open one, the newest started of several, or, with none open, the newest started. */
  sessionId: string;
  /** All its sessions, in the order they started. */
  sessionIds: string[];
  /** Whether the record holds no end for one of its sessions. Whether its host still runs one is `plannerSessionsNow`'s to judge. */
  isOpen: boolean;
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};

type ConversationRow = {
  id: string;
  host: string;
  host_conversation_id: string | null;
  name: string | null;
  name_source: SessionNameSource | null;
  host_name: string | null;
  areas: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

type Member = { id: string; started_at: string; ended_at: string | null };

/** Making, joining and leaving a conversation is no act of the session itself. */
const TMB: Actor = { kind: "tmb", source: "lifecycle" };

/** The order in which the first of a conversation's sessions is its current one. */
export const CURRENT_FIRST = "ended_at IS NULL DESC, started_at DESC, id DESC";

/** The areas a `conversations` row holds. */
export const areasOf = (column: string | null): string[] => (column === null ? [] : (JSON.parse(column) as string[]));

const membersOf = (log: EventLog, conversationId: string): Member[] =>
  log.db.query("SELECT id, started_at, ended_at FROM sessions WHERE conversation_id = ? ORDER BY started_at, id").all(conversationId) as Member[];

/** The current session of the session's conversation; the session itself when it has none. */
export function newestInChain(log: EventLog, id: string): string {
  const current = log.db.query(`SELECT id FROM sessions WHERE conversation_id = (SELECT conversation_id FROM sessions WHERE id = ?) ORDER BY ${CURRENT_FIRST} LIMIT 1`).get(id) as { id: string } | null;
  return current?.id ?? id;
}

/** The id of the session's conversation; null for a session that is no planner's. */
export function conversationIdOf(log: EventLog, sessionId: string): string | null {
  return (log.db.query("SELECT conversation_id AS id FROM sessions WHERE id = ?").get(sessionId) as { id: string | null } | null)?.id ?? null;
}

/** Makes a conversation, with the name its host shows when that is known, and returns its id. */
export function createConversation(log: EventLog, host: string, hostName: string | null = null): string {
  return log.create(TMB, "conversation", { host, ...(hostName === null ? {} : { host_name: hostName }) });
}

/** Gives the session what the other sessions of its conversation were not told of yet. */
export function takeUntold(log: EventLog, sessionId: string): void {
  const conversationId = conversationIdOf(log, sessionId);
  if (conversationId !== null) moveUntold(log, membersOf(log, conversationId).map(({ id }) => id).filter((id) => id !== sessionId), sessionId);
}

/** Leaves what a session that just left the conversation was not told of to the conversation's current session, when it has one. */
export function leaveUntold(log: EventLog, conversationId: string, leftBy: string): void {
  const [member] = membersOf(log, conversationId);
  if (member !== undefined) moveUntold(log, [leftBy], newestInChain(log, member.id));
}

const later = (one: string, other: string): string => (one > other ? one : other);

export class ConversationRepository {
  constructor(private readonly log: EventLog) {}

  /** The conversation with this id; null when the record has none, or none of its sessions is left. */
  get(id: string): Conversation | null {
    const row = this.log.db.query("SELECT * FROM conversations WHERE id = ?").get(id) as ConversationRow | null;
    const members = row === null ? [] : membersOf(this.log, id);
    if (row === null || members.length === 0) return null;
    return {
      id: row.id,
      host: row.host,
      hostConversationId: row.host_conversation_id,
      name: row.name,
      nameSource: row.name_source,
      hostName: row.host_name,
      areas: areasOf(row.areas),
      sessionId: newestInChain(this.log, members[0]!.id),
      sessionIds: members.map((member) => member.id),
      isOpen: members.some(({ ended_at }) => ended_at === null),
      createdBy: actorOf(row.created_by),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** Each address held, with its conversation and when that started: also one whose only session claimed a run, whose address stays taken. */
  addresses(): { conversationId: string; name: string; host: string; hostName: string | null; startedAt: string }[] {
    return this.log.db
      .query(
        `SELECT id AS conversationId, name, host, host_name AS hostName, coalesce((SELECT max(started_at) FROM sessions WHERE conversation_id = conversations.id), created_at) AS startedAt
         FROM conversations WHERE name IS NOT NULL ORDER BY id`,
      )
      .all() as { conversationId: string; name: string; host: string; hostName: string | null; startedAt: string }[];
  }

  /** The conversation of the session; null for a session that is no planner's. */
  ofSession(sessionId: string): Conversation | null {
    const id = conversationIdOf(this.log, sessionId);
    return id === null ? null : this.get(id);
  }

  /** The conversation a run was started in: that of its session, or, when that is no planner's, of the session that started it; null for neither. */
  ofRun(runId: string): Conversation | null {
    const row = this.log.db
      .query("SELECT coalesce(own.conversation_id, parent.conversation_id) AS id FROM runs JOIN sessions own ON own.id = runs.session_id LEFT JOIN sessions parent ON parent.id = own.parent_id WHERE runs.id = ?")
      .get(runId) as { id: string | null } | null;
    return row === null || row.id === null ? null : this.get(row.id);
  }

  /**
   * Joins a planner's session to a conversation of its host, for whatever reason the caller has. The conversation keeps its address, shown
   * name and labels, and takes those of the joiner's own where it has none; that one's address is free once no session is left in it. The
   * sessions of the conversation that are still open end when the joiner started, or at their own start when that is later. One that started
   * after a joiner that has ended itself is still in use, and stays open. What none of them was told of is its current session's to hear.
   * A session that is in the conversation already changes nothing.
   */
  join(actor: Actor, sessionId: string, conversationId: string): void {
    this.log.transaction(() => {
      const own = this.ofSession(sessionId);
      if (own === null) throw new Error(`session ${sessionId} is no planner's, so it joins no conversation`);
      if (own.id === conversationId) return;
      const target = this.get(conversationId);
      if (target === null) throw new Error(`no conversation ${conversationId}`);
      if (own.host !== target.host) throw new Error(`session ${sessionId} is on ${own.host}, so it cannot join conversation ${conversationId} of ${target.host}`);
      const members = membersOf(this.log, conversationId);
      const joiner = membersOf(this.log, own.id).find(({ id }) => id === sessionId)!;

      this.log.update(actor, "session", sessionId, { conversation_id: conversationId });
      leaveUntold(this.log, own.id, sessionId);
      // With other sessions left in it, the joiner's own conversation keeps what it has.
      const isLeftEmpty = own.sessionIds.length === 1;
      if (isLeftEmpty && own.name !== null) this.log.update(actor, "conversation", own.id, { name: null, name_source: null });
      const taken = !isLeftEmpty ? {} : {
        ...(target.name === null && own.name !== null ? { name: own.name, name_source: own.nameSource } : {}),
        ...(target.hostName === null && own.hostName !== null ? { host_name: own.hostName } : {}),
        ...(target.areas.length === 0 && own.areas.length > 0 ? { areas: own.areas } : {}),
      };
      if (Object.keys(taken).length > 0) this.log.update(actor, "conversation", conversationId, taken);
      for (const { id, started_at, ended_at } of members) {
        if (ended_at === null && (started_at <= joiner.started_at || joiner.ended_at === null)) this.log.update(actor, "session", id, { ended_at: later(joiner.started_at, started_at) });
      }
      takeUntold(this.log, newestInChain(this.log, sessionId));
    });
  }
}
