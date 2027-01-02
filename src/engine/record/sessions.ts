// Host sessions (trustmybot/tmb#63): one row per session a host reports, by the host's own id for
// it. The host's session hooks open and end it; a tool call opens it when no hook has yet. A resume
// of an ended session clears its end, so the row stays one across a compaction and a resume.
import { newId, version } from "../platform/index.ts";
import { type Actor, PLANNER_ROLE, sessionActor } from "./actor.ts";
import { type Amount, amountSourceOf, type ListPriceSource } from "./amounts.ts";
import { areasOf, CURRENT_FIRST, createConversation, newestInChain, leaveUntold, notNamedSince, splitOff, takeUntold } from "./conversations.ts";
import { CLAIMED_RUN_IDS } from "./runs.ts";
import type { Measure, ModelRequestRepository, UsageOwner } from "./model-requests.ts";
import type { ModelUsage } from "./usage.ts";
import type { RequestReading, UsageRecorder } from "./usage-recorder.ts";
import { type EventLog, actorOf, nowIso } from "./event-log.ts";
import type { Billing, SessionNameSource } from "./values.ts";

/**
 * A session to open: the host, the host's own id for it, the role its main agent takes, the session that
 * started it, the task or the feature branch in whose task or review worktree it started, if any, the
 * folder it was launched in, relative to the project root, and how its host is billed, each when that is known.
 * `starting` is true only when the session starts or is resumed now, as the host says or a prompt of one recorded as ended shows, and its
 * host does not name it as its conversation's current one; not for another event or a tool call of it.
 */
export type NewSession = { host: string; hostSessionId: string; role: string; parentId?: string | null; startedInTask?: string; startedInReview?: string; launchFolder?: string | null; billing?: Billing | null; starting?: boolean };

/** The key of a session's created event that names the task in whose worktree it started (trustmybot/tmb#802). */
const STARTED_IN_TASK = "started_in_task";
/** The key of a session's created event that names the feature branch in whose review worktree it started. */
const STARTED_IN_REVIEW = "started_in_review";
/** The sessions that started in a task's or a review's worktree: no planner's, whatever role their row holds. */
const STARTED_IN_A_WORKTREE = `EXISTS (SELECT 1 FROM events WHERE events.record_id = sessions.id AND events.type = 'created' AND coalesce(json_extract(events.data, '$.${STARTED_IN_TASK}'), json_extract(events.data, '$.${STARTED_IN_REVIEW}')) IS NOT NULL)`;
/** The key of a session's updated event that says why it ended, given only for a clear, which carries the session on under a new id, and for a move, after which the chat is open in another project. */
const END_REASON = "end_reason";
/** Why the session ended, as the event of its last end says; NULL for an end of any other kind. */
const LAST_END_REASON = `(SELECT json_extract(data, '$.${END_REASON}') FROM events WHERE record_id = sessions.id AND json_extract(data, '$.ended_at') IS NOT NULL ORDER BY id DESC LIMIT 1)`;
/** The sessions that are a planner's own. */
const IS_PLANNERS = `role = '${PLANNER_ROLE}' AND NOT ${STARTED_IN_A_WORKTREE}`;
/** Every session with what its conversation holds, under the table's own name, so a condition reads as on the table. */
const SESSIONS = `SELECT * FROM (
  SELECT sessions.*, conversations.name, conversations.name_source, conversations.host_name, conversations.areas
  FROM sessions LEFT JOIN conversations ON conversations.id = sessions.conversation_id
) AS sessions`;

/** What a session's own row and its conversation hold, without what it used, which is the sum of all its requests. */
export type SessionFacts = {
  id: string;
  host: string;
  hostSessionId: string;
  role: string;
  parentId: string | null;
  startedAt: string;
  endedAt: string | null;
  tmbVersion: string;
  /** The folder it was launched in, relative to the project root with forward slashes, `.` for the root; null when not known or outside the project. */
  launchFolder: string | null;
  /** How it is billed: as its host's own session file says, else as `startBilling` in src/engine/team/start-billing.ts gave it when its row was made; null for unknown (trustmybot/tmb#838). */
  billing: Billing | null;
  /** The provider that serves its main agent's model, in its host's own word; null when the host names none (trustmybot/tmb#838). */
  provider: string | null;
  /** The conversation it is a session of; null for a session that is no planner's. */
  conversationId: string | null;
  /** Its conversation's address, which tmb shows and routes by; null with no conversation, or until one is first needed. */
  name: string | null;
  nameSource: SessionNameSource | null;
  /** The name its host last gave its conversation, whatever `name` is. */
  hostName: string | null;
  /** The labels of the areas the Human gave its conversation; empty when it owns none. */
  areas: string[];
  createdAt: string;
};

export type Session = SessionFacts & {
  /** The tokens per model of the main agent's requests up to now, or null until usage is read. */
  cost: ModelUsage[] | null;
  /** What `cost` comes to at the vendors' list prices, held now, without the session's runs; null until usage is read. */
  amount: Amount | null;
  /** `computed` when the session was billed by the token, else `estimate`; null when `amount` holds no figure (trustmybot/tmb#949). */
  amountSource: ListPriceSource | null;
};

type SessionRow = {
  id: string;
  host: string;
  host_session_id: string;
  role: string;
  parent_id: string | null;
  started_at: string;
  ended_at: string | null;
  areas: string | null;
  tmb_version: string;
  launch_folder: string | null;
  billing: Billing | null;
  provider: string | null;
  name: string | null;
  name_source: SessionNameSource | null;
  host_name: string | null;
  conversation_id: string | null;
  created_at: string;
};

function toSession(facts: SessionFacts, measure: Measure | undefined): Session {
  const amount = measure?.amount ?? null;
  return { ...facts, cost: measure?.cost ?? null, amount, amountSource: amountSourceOf(amount, facts.billing) };
}

function toFacts(row: SessionRow): SessionFacts {
  return {
    id: row.id,
    host: row.host,
    hostSessionId: row.host_session_id,
    role: row.role,
    parentId: row.parent_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    tmbVersion: row.tmb_version,
    launchFolder: row.launch_folder,
    billing: row.billing,
    provider: row.provider,
    conversationId: row.conversation_id,
    name: row.name,
    nameSource: row.name_source,
    hostName: row.host_name,
    areas: areasOf(row.areas),
    createdAt: row.created_at,
  };
}

function nonBlank(what: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`a session's ${what} must be a non-blank text, got ${JSON.stringify(value)}`);
  return value;
}

const TOKEN_COUNTS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;

/**
 * What a session used up to now, for a reading that gives no requests: per model the reading, unless one of its counts is lower than
 * what is held, as a session's count never falls and such a reading is an older one, or counts other requests. The same counts with no
 * parts say less than what is held.
 */
function latestUsage(held: readonly ModelUsage[], reading: readonly ModelUsage[]): ModelUsage[] {
  const models = new Map(held.map((usage) => [usage.model, usage]));
  for (const usage of reading) {
    const known = models.get(usage.model);
    const isCovering = known === undefined || TOKEN_COUNTS.every((key) => usage[key] >= known[key]);
    const isMore = known === undefined || usage.parts !== undefined || TOKEN_COUNTS.some((key) => usage[key] > known[key]);
    if (isCovering && isMore) models.set(usage.model, usage);
  }
  return [...models.values()];
}

type GuidanceSource = "session-start" | "split-start-scheduled" | "user-prompt-submit";
type GuidanceRevision = { digest: string; at: string; source: GuidanceSource };

export class SessionRepository {
  constructor(
    private readonly log: EventLog,
    private readonly requests: ModelRequestRepository,
    private readonly usage: UsageRecorder,
  ) {}

  /**
   * The session's id: its row is made on first sight, started now by this tmb, and an ended one is
   * made active again by clearing its end, its launch folder kept. Opening an active session writes nothing.
   * A planner's session starts in a conversation of its own. One resumed while another session of its conversation
   * is open goes on in a conversation of its own, and only by its own start or prompt, as its host may still send events
   * and tool calls under its id for the other; with none open it goes on in the conversation, until its host's list splits it off.
   */
  openSession(session: NewSession): string {
    const host = nonBlank("host", session.host);
    const hostSessionId = nonBlank("host session id", session.hostSessionId);
    return this.log.transaction(() => {
      const held = this.factsOf(host, hostSessionId);
      if (held !== null) {
        const isOutOfUse = this.newestOf(held.id) !== held.id && this.getFacts(this.newestOf(held.id))!.endedAt === null;
        if (isOutOfUse && session.starting !== true) return held.id;
        const reopened = held.endedAt === null ? {} : { ended_at: null };
        if (isOutOfUse) {
          splitOff(this.log, sessionActor(held), held.id, reopened);
          return held.id;
        }
        if (held.endedAt === null) return held.id;
        this.log.update(sessionActor(held), "session", held.id, { ...reopened, ...(session.starting === true ? notNamedSince(this.log, held.id) : {}) });
        takeUntold(this.log, held.id);
        return held.id;
      }
      const id = newId();
      const role = nonBlank("role", session.role);
      const isPlanners = role === PLANNER_ROLE && session.startedInTask === undefined && session.startedInReview === undefined;
      this.log.create(
        sessionActor({ id, host, role }),
        "session",
        { host, host_session_id: hostSessionId, role, parent_id: session.parentId ?? null, started_at: nowIso(), ended_at: null, tmb_version: version, ...(isPlanners ? { conversation_id: createConversation(this.log, host) } : {}), ...(session.launchFolder == null ? {} : { launch_folder: session.launchFolder }), ...(session.billing == null ? {} : { billing: session.billing }), ...(session.startedInTask === undefined ? {} : { [STARTED_IN_TASK]: session.startedInTask }), ...(session.startedInReview === undefined ? {} : { [STARTED_IN_REVIEW]: session.startedInReview }) },
        id,
      );
      return id;
    });
  }

  /**
   * Records what a session's reading says it used up to now, which is no event, and optionally ends the session under the same write
   * lock; with "again", an ended session's end moves to now, and with "clear" its event says that a clear ended it. With "moved" its
   * event says that the chat is open in another project, also for a session that had ended, whose end stays at its time.
   * With "after", the reading of a session whose end was recorded first is added, and its end stays as it is. `reading` holds the
   * requests of the cost; a cost with none is held as totals. The caller asks first whether the session's usage is kept (hasTmbWork).
   */
  recordUsage(host: string, hostSessionId: string, cost: ModelUsage[] | null | undefined, end: boolean | "again" | "clear" | "moved" | "after" = false, reading: RequestReading = {}): void {
    this.log.transaction(() => {
      const held = this.factsOf(host, hostSessionId);
      if (held === null || (!end && held.endedAt !== null)) return;
      const owner: UsageOwner = { of: "session", id: held.id };
      if (cost != null) this.usage.record(owner, () => latestUsage(this.requests.usageOf(owner) ?? [], cost), reading);
      const isEnding = end === "again" || ((end === true || end === "clear") && held.endedAt === null);
      if (end === "moved" && !this.isOver(held.id)) this.log.update(sessionActor(held), "session", held.id, { ended_at: held.endedAt ?? nowIso(), [END_REASON]: end });
      if (isEnding) this.log.update(sessionActor(held), "session", held.id, { ended_at: nowIso(), ...(end === "clear" ? { [END_REASON]: end } : {}) });
    });
  }

  /** End a known session, by a clear when `why` is true, or by the chat's move to another project, its usage so far kept if no reading is available. */
  endSession(host: string, hostSessionId: string, cost?: ModelUsage[] | null, why: boolean | "moved" = false, reading?: RequestReading): void {
    this.recordUsage(host, hostSessionId, cost, why === "moved" ? why : why ? "clear" : true, reading);
  }

  /**
   * Ends a known session at the end of a turn, for a host that has no session end event: one a turn's end
   * had ended ends again now, so its end is its last turn's.
   */
  endTurn(host: string, hostSessionId: string, cost?: ModelUsage[] | null, reading?: RequestReading): void {
    this.recordUsage(host, hostSessionId, cost, "again", reading);
  }

  /** Stores the provider a known session's host names for its model, in the host's own word (trustmybot/tmb#838), which also decides whose prices its tokens take; writes nothing when it names none, or the one the session has. */
  setProvider(host: string, hostSessionId: string, provider: string | null | undefined): void {
    if (provider == null) return;
    this.log.transaction(() => {
      const held = this.factsOf(host, hostSessionId);
      if (held === null || held.provider === provider) return;
      this.log.update(sessionActor(held), "session", held.id, { provider });
      this.usage.setConditions({ of: "session", id: held.id }, { provider });
    });
  }

  /** Stores how a known session's host says it is billed, in place of the billing it started with; writes nothing when it does not say, or says the one the session has. */
  setBilling(host: string, hostSessionId: string, billing: Billing | null | undefined): void {
    if (billing == null) return;
    this.log.transaction(() => {
      const held = this.factsOf(host, hostSessionId);
      if (held === null || held.billing === billing) return;
      this.log.update(sessionActor(held), "session", held.id, { billing });
      this.usage.setConditions({ of: "session", id: held.id }, { billing });
    });
  }

  /** Gives the session the role of the run its main agent claimed, with which it leaves its conversation; writes nothing when it has it. */
  setRole(actor: Actor, id: string, role: string): void {
    this.log.transaction(() => {
      const held = this.getFacts(id);
      if (held?.role === role) return;
      const left = role === PLANNER_ROLE ? null : (held?.conversationId ?? null);
      this.log.update(actor, "session", id, { role: nonBlank("role", role), ...(left === null ? {} : { conversation_id: null }) });
      if (left !== null) leaveUntold(this.log, left, id);
    });
  }

  /** The task in whose worktree the session started, as its start recorded; null for any other session. */
  startedInTask(id: string): string | null {
    const task = this.log.history(id)[0]?.data[STARTED_IN_TASK];
    return typeof task === "string" ? task : null;
  }

  /** The feature branch in whose review worktree the session started, as its start recorded; null for any other session. */
  startedInReview(id: string): string | null {
    const feature = this.log.history(id)[0]?.data[STARTED_IN_REVIEW];
    return typeof feature === "string" ? feature : null;
  }

  /** The planner's session `id`, whose conversation is to change; refused for any other session. */
  private inConversation(id: string): SessionFacts & { conversationId: string } {
    const held = this.getFacts(id);
    if (held === null) throw new Error(`no session ${id}`);
    const { conversationId } = held;
    if (conversationId === null) throw new Error(`session ${id} is no planner's, so it has no conversation`);
    return { ...held, conversationId };
  }

  /** Replaces the areas the session's conversation owns, written by `actor`; false when it owns those already. */
  setAreas(actor: Actor, id: string, areas: readonly string[]): boolean {
    return this.log.transaction(() => {
      const held = this.inConversation(id);
      if (JSON.stringify(held.areas) === JSON.stringify(areas)) return false;
      this.log.update(actor, "conversation", held.conversationId, { areas });
      return true;
    });
  }

  /** Names the session's conversation, `source` saying where the name came from; refused when another one, open or closed, has the name in any case. Writes nothing when nothing differs. */
  setName(actor: Actor, id: string, name: string, source: SessionNameSource): void {
    this.log.transaction(() => {
      const held = this.inConversation(id);
      if (held.name === name && held.nameSource === source) return;
      const other = this.log.db.query("SELECT id, name FROM conversations WHERE name = ? COLLATE NOCASE AND id != ?").get(nonBlank("name", name), held.conversationId) as { id: string; name: string } | null;
      if (other !== null) throw new Error(`conversation ${other.id} has the name ${JSON.stringify(other.name)} already, so session ${id} cannot take ${JSON.stringify(name)}`);
      this.log.update(actor, "conversation", held.conversationId, { name, name_source: source });
    });
  }

  /** Every name a conversation has or had, or a session before conversations were kept, in lower case: one that was used stays that one's in what people wrote. */
  namesEverUsed(): Set<string> {
    const rows = this.log.db.query("SELECT DISTINCT json_extract(data, '$.name') AS name FROM events WHERE record_kind IN ('session', 'conversation') AND json_extract(data, '$.name') IS NOT NULL").all() as { name: string }[];
    return new Set(rows.map(({ name }) => name.normalize("NFC").toLowerCase()));
  }

  /** Keeps the name the host gives the session's conversation now, which others may have too; its `name` stays. Writes nothing when it has it. */
  setHostName(actor: Actor, id: string, hostName: string): void {
    this.log.transaction(() => {
      const held = this.inConversation(id);
      if (held.hostName !== hostName) this.log.update(actor, "conversation", held.conversationId, { host_name: nonBlank("host name", hostName) });
    });
  }

  /** The current session of the session's conversation: the open one, the newest started of several, or, with none open, the newest started; itself for a session with no conversation. */
  newestOf(id: string): string {
    return newestInChain(this.log, id);
  }

  /** The sessions whose last end was a clear and that nobody resumed, continued or not. */
  endedByClear(): SessionFacts[] {
    return this.listFacts(`WHERE ended_at IS NOT NULL AND ${LAST_END_REASON} = 'clear' ORDER BY id`);
  }

  /** The sessions whose end is final whatever their host's connection says, until a start or a prompt opens them again: a clear ended them, or their chat is open in another project. */
  endedForGood(): SessionFacts[] {
    return this.listFacts(`WHERE ended_at IS NOT NULL AND ${LAST_END_REASON} IN ('clear', 'moved') ORDER BY id`);
  }

  /** Whether the session is one of `endedForGood`. */
  isOver(id: string): boolean {
    return this.listFacts(`WHERE id = ? AND ended_at IS NOT NULL AND ${LAST_END_REASON} IN ('clear', 'moved')`, id).length > 0;
  }

  /** Of the sessions a clear ended, those that were the last in use of their conversation, so that nobody carries it on yet. */
  clearedLast(): SessionFacts[] {
    return this.endedByClear().filter(({ id, conversationId, endedAt }) => {
      const used = this.log.db.query("SELECT 1 FROM sessions WHERE conversation_id = ?1 AND id <> ?2 AND (ended_at IS NULL OR ended_at > ?3 OR (ended_at = ?3 AND id > ?2))").get(conversationId, id, endedAt);
      return used === null;
    });
  }

  private listFacts(where: string, ...values: string[]): SessionFacts[] {
    return (this.log.db.query(`${SESSIONS} ${where}`).all(...values) as SessionRow[]).map(toFacts);
  }

  private list(where: string, ...values: string[]): Session[] {
    const held = this.listFacts(where, ...values);
    const measures = this.requests.measuresOf(held.map(({ id }) => ({ of: "session", id })));
    return held.map((facts) => toSession(facts, measures.get(facts.id)));
  }

  /** getSession without what the session used, which takes time that grows with its requests: for a caller that does not read it. */
  getFacts(id: string): SessionFacts | null {
    return this.listFacts("WHERE id = ?", id)[0] ?? null;
  }

  /** sessionOf without what the session used, as getFacts. */
  factsOf(host: string, hostSessionId: string): SessionFacts | null {
    return this.listFacts("WHERE host = ? AND host_session_id = ?", host, hostSessionId)[0] ?? null;
  }

  /** The last guidance revision the hook emitted, or scheduled across the two split startup hooks. */
  plannerGuidance(id: string): GuidanceRevision | null {
    const row = this.log.db.query("SELECT value FROM meta WHERE key = ?").get(`planner_guidance:${id}`) as { value: string } | null;
    return row === null ? null : JSON.parse(row.value) as GuidanceRevision;
  }

  /** Claims a changed revision under the write lock. Hook output does not imply the model used it. */
  markPlannerGuidance(id: string, digest: string, source: GuidanceSource): boolean {
    return this.log.write(() => {
      if (!this.isPlannerSession(id)) return false;
      const held = this.plannerGuidance(id);
      if (held?.digest === digest && !(held.source === "split-start-scheduled" && source === "session-start")) return false;
      const revision: GuidanceRevision = { digest, at: nowIso(), source };
      const value = JSON.stringify(revision);
      this.log.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(`planner_guidance:${id}`, value);
      this.log.db.query("INSERT INTO meta (key, value) VALUES (?, ?)").run(`planner_guidance_history:${id}:${newId()}`, value);
      return true;
    });
  }

  /** The session with this record id; null when the record has none. */
  getSession(id: string): Session | null {
    return this.list("WHERE id = ?", id)[0] ?? null;
  }

  /**
   * The newest session in `role` that started before the session `current`, or, with no current
   * session, the newest in `role`; null when the record has none. One that started in a task's or a review's worktree is never it.
   */
  previousSession(role: string, current: string | null): SessionFacts | null {
    const held = current === null ? null : this.getFacts(current);
    const [previous] =
      held === null
        ? this.listFacts(`WHERE role = ? AND NOT ${STARTED_IN_A_WORKTREE} ORDER BY started_at DESC, id DESC LIMIT 1`, role)
        : this.listFacts(`WHERE role = ? AND id != ? AND started_at <= ? AND NOT ${STARTED_IN_A_WORKTREE} ORDER BY started_at DESC, id DESC LIMIT 1`, role, held.id, held.startedAt);
    return previous ?? null;
  }

  /** Every planner's session, open or closed, oldest first: none that started in a task's or a review's worktree. */
  plannerSessions(): SessionFacts[] {
    return this.listFacts(`WHERE ${IS_PLANNERS} ORDER BY id`);
  }

  /** The current session of each conversation, open or closed, oldest first. */
  currentPlannerSessions(): SessionFacts[] {
    return this.listFacts(`WHERE id = (SELECT other.id FROM sessions other WHERE other.conversation_id = sessions.conversation_id ORDER BY ${CURRENT_FIRST} LIMIT 1) ORDER BY id`);
  }

  /** Whether the session is a planner's, as `plannerSessions` counts them. */
  isPlannerSession(id: string): boolean {
    return this.log.db.query(`SELECT 1 FROM sessions WHERE id = ? AND ${IS_PLANNERS}`).get(id) !== null;
  }

  /** When each of these sessions last wrote to the record, had a call of the gate or made a request the record holds; one that did none is left out. */
  lastEventsAt(ids: readonly string[]): Map<string, string> {
    const wrote = this.log.db
      .query(
        `SELECT id, max(at) AS at FROM (
           SELECT actor_session AS id, max(at) AS at FROM events WHERE actor_session IN (SELECT value FROM json_each(?1)) GROUP BY actor_session
           UNION ALL SELECT session_id, max(last_at) FROM allowed_gate_calls WHERE session_id IN (SELECT value FROM json_each(?1)) GROUP BY session_id
           UNION ALL SELECT session_id, created_at FROM pending_gate_calls WHERE session_id IN (SELECT value FROM json_each(?1))
         ) GROUP BY id`,
      )
      .all(JSON.stringify(ids)) as { id: string; at: string }[];
    const last = new Map(wrote.map(({ id, at }) => [id, at]));
    for (const [id, at] of this.requests.lastUsedAt(ids)) if (at > (last.get(id) ?? "")) last.set(id, at);
    return last;
  }

  /** The session the host names by its own id; null when the record has none. */
  sessionOf(host: string, hostSessionId: string): Session | null {
    return this.list("WHERE host = ? AND host_session_id = ?", host, hostSessionId)[0] ?? null;
  }

  /** Sessions with a start and no end, oldest first: still running, or a host that never sent the end. */
  unendedSessions(): SessionFacts[] {
    return this.listFacts("WHERE ended_at IS NULL ORDER BY id");
  }

  /** How many sessions ended with no usage, from `since` on and before it; one whose tokens are on the run it claimed is not counted. */
  endedWithoutCost(since: string): { recent: number; older: number } {
    return this.log.db
      .query(
        `SELECT coalesce(sum(ended_at >= ?1), 0) AS recent, coalesce(sum(ended_at < ?1), 0) AS older FROM sessions
         WHERE ended_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM usage_groups WHERE session_id = sessions.id) AND NOT EXISTS (${CLAIMED_RUN_IDS})`,
      )
      .get(since) as { recent: number; older: number };
  }

  /** The session the task was made in (its session_id); null when it names none or the task is unknown. */
  sessionOfTask(taskId: string): SessionFacts | null {
    return this.listFacts("WHERE id = (SELECT session_id FROM tasks WHERE id = ?)", taskId)[0] ?? null;
  }
}
