// The conversations the user has with a planner, above the sessions its host keeps of each: a clear, and whatever else makes a host start
// another transcript file, gives a conversation a new session. The conversation alone holds the address, the shown name and the labels, so
// they stay whichever of its sessions is in use. One with no session left is read nowhere.
import { type Actor, TMB } from "./actor.ts";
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

/** A conversation as its host names it: its permanent id, the host's own ids of all its sessions, and the one of them in use. */
export type HostConversation = { id: string; hostSessionIds: readonly string[]; currentHostSessionId: string };

/** The key under which the record keeps when the sessions recorded before tmb asked the hosts were grouped into their conversations. */
const GROUPED_KEY = "conversations_grouped";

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

type Member = { id: string; host_session_id: string; started_at: string; ended_at: string | null };
type Listed = { id: string; conversation_id: string; name: string | null; host_name: string | null; host_conversation_id: string | null };

/** The order in which the first of a conversation's sessions is its current one. */
export const CURRENT_FIRST = "ended_at IS NULL DESC, started_at DESC, id DESC";

/** The areas a `conversations` row holds. */
export const areasOf = (column: string | null): string[] => (column === null ? [] : (JSON.parse(column) as string[]));

const membersOf = (log: EventLog, conversationId: string): Member[] =>
  log.db.query("SELECT id, host_session_id, started_at, ended_at FROM sessions WHERE conversation_id = ? ORDER BY started_at, id").all(conversationId) as Member[];

/** The current session of the session's conversation; the session itself when it has none. */
export function newestInChain(log: EventLog, id: string): string {
  const current = log.db.query(`SELECT id FROM sessions WHERE conversation_id = (SELECT conversation_id FROM sessions WHERE id = ?) ORDER BY ${CURRENT_FIRST} LIMIT 1`).get(id) as { id: string } | null;
  return current?.id ?? id;
}

/** The id of the session's conversation; null for a session that is no planner's. */
export function conversationIdOf(log: EventLog, sessionId: string): string | null {
  return (log.db.query("SELECT conversation_id AS id FROM sessions WHERE id = ?").get(sessionId) as { id: string | null } | null)?.id ?? null;
}

/** The sessions that are the same planner's as this one: all of its conversation, or itself alone when it has none. */
export function sessionsOfPlanner(log: EventLog, sessionId: string): string[] {
  const conversationId = conversationIdOf(log, sessionId);
  return conversationId === null ? [sessionId] : membersOf(log, conversationId).map(({ id }) => id);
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

  /** Whether two sessions are the same planner's: the same session, or two of one conversation. */
  isSamePlanner(one: string | null, other: string | null): boolean {
    return one === other || (one !== null && other !== null && sessionsOfPlanner(this.log, one).includes(other));
  }

  /** Whether the session ended and no session of its conversation is open. */
  hasEnded(sessionId: string): boolean {
    const { held, ended } = this.log.db
      .query("SELECT count(*) AS held, count(ended_at) AS ended FROM sessions WHERE id IN (SELECT value FROM json_each(?))")
      .get(JSON.stringify(sessionsOfPlanner(this.log, sessionId))) as { held: number; ended: number };
    return held > 0 && held === ended;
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

      this.move(actor, [sessionId], conversationId);
      for (const { id, started_at, ended_at } of members) {
        if (ended_at === null && (started_at <= joiner.started_at || joiner.ended_at === null)) this.log.update(actor, "session", id, { ended_at: later(joiner.started_at, started_at) });
      }
      takeUntold(this.log, newestInChain(this.log, sessionId));
    });
  }

  /**
   * Brings every planner's session on record that its host lists in one conversation into one here, under the host's id for it, and returns
   * whether it changed anything. That is the conversation with the host's id; else that of the newest listed session with an address, else of
   * the newest one, but never one with another id of the host's, which leaves a new one. Only the session the host names as current stays
   * open, or, when the record has none of that name, the newest: each other ends when the one after it started, or now when none did.
   */
  joinListed(actor: Actor, host: string, { id: hostConversationId, hostSessionIds, currentHostSessionId }: HostConversation): boolean {
    if (hostConversationId.trim() === "") throw new Error(`${host} gave a conversation with no id`);
    return this.log.transaction(() => {
      const listed = this.log.db
        .query(
          `SELECT sessions.id, conversation_id, name, host_name, host_conversation_id FROM sessions JOIN conversations ON conversations.id = conversation_id
           WHERE sessions.host = ? AND host_session_id IN (SELECT value FROM json_each(?)) ORDER BY started_at DESC, sessions.id DESC`,
        )
        .all(host, JSON.stringify(hostSessionIds)) as Listed[];
      const [newest] = listed;
      if (newest === undefined) return false;
      const held = this.log.db.query("SELECT id FROM conversations WHERE host = ? AND host_conversation_id = ?").get(host, hostConversationId) as { id: string } | null;
      const free = listed.filter((session) => session.host_conversation_id === null);
      const target = held?.id ?? (free.find(({ name }) => name !== null) ?? free[0])?.conversation_id ?? createConversation(this.log, host, newest.host_name);
      if (held === null) this.log.update(actor, "conversation", target, { host_conversation_id: hostConversationId });

      const joining = listed.filter(({ conversation_id }) => conversation_id !== target).map(({ id }) => id);
      this.move(actor, joining, target);
      const members = membersOf(this.log, target);
      const inUse = members.find(({ host_session_id }) => host_session_id === currentHostSessionId) ?? members.at(-1)!;
      const ending = members.flatMap((member, at) => (member.ended_at === null && member.id !== inUse.id ? [{ id: member.id, ended_at: members[at + 1]?.started_at ?? this.log.now() }] : []));
      for (const { id, ended_at } of ending) this.log.update(actor, "session", id, { ended_at });
      if (joining.length > 0 || ending.length > 0) takeUntold(this.log, newestInChain(this.log, inUse.id));
      return held === null || joining.length > 0 || ending.length > 0;
    });
  }

  /** Whether the sessions recorded before tmb asked the hosts are grouped into their conversations. */
  arePastGrouped(): boolean {
    return this.log.db.query("SELECT 1 FROM meta WHERE key = ?").get(GROUPED_KEY) !== null;
  }

  /** Runs `group` over the past sessions and keeps that it is done, both or neither; nothing when it is done already. */
  groupPastOnce(group: () => void): void {
    this.log.transaction(() => {
      if (this.arePastGrouped()) return;
      group();
      this.log.write(() => this.log.db.query("INSERT INTO meta (key, value) VALUES (?, ?)").run(GROUPED_KEY, JSON.stringify({ at: this.log.now() })));
    });
  }

  /** Moves planner sessions, newest first, into the conversation, which takes what it lacks from those it leaves empty; one with sessions left keeps what it has. */
  private move(actor: Actor, sessionIds: readonly string[], conversationId: string): void {
    const left = new Set<string>();
    for (const id of sessionIds) {
      const from = conversationIdOf(this.log, id)!;
      left.add(from);
      this.log.update(actor, "session", id, { conversation_id: conversationId });
      leaveUntold(this.log, from, id);
    }
    for (const id of left) if (membersOf(this.log, id).length === 0) this.takeOver(actor, id, conversationId);
  }

  /** Gives a conversation the address, shown name and labels it lacks from one with no session left, whose address is free then. */
  private takeOver(actor: Actor, emptyId: string, conversationId: string): void {
    const [empty, target] = [emptyId, conversationId].map((id) => this.log.db.query("SELECT * FROM conversations WHERE id = ?").get(id) as ConversationRow) as [ConversationRow, ConversationRow];
    if (empty.name !== null) this.log.update(actor, "conversation", emptyId, { name: null, name_source: null });
    const taken = {
      ...(target.name === null && empty.name !== null ? { name: empty.name, name_source: empty.name_source } : {}),
      ...(target.host_name === null && empty.host_name !== null ? { host_name: empty.host_name } : {}),
      ...(areasOf(target.areas).length === 0 && areasOf(empty.areas).length > 0 ? { areas: areasOf(empty.areas) } : {}),
    };
    if (Object.keys(taken).length > 0) this.log.update(actor, "conversation", conversationId, taken);
  }
}
