// Host sessions (trustmybot/tmb#63): one row per session a host reports, by the host's own id for
// it. The host's session hooks open and end it; a tool call opens it when no hook has yet. A resume
// of an ended session clears its end, so the row stays one across a compaction and a resume.
import { newId, version } from "../platform/index.ts";
import { type Actor, PLANNER_ROLE, sessionActor } from "./actor.ts";
import { type Amount, amountSourceOf, type ListPriceSource, storedAmountOf } from "./amounts.ts";
import type { PriceRepository } from "./prices.ts";
import { areasOf, CURRENT_FIRST, createConversation, newestInChain, leaveUntold, notNamedSince, splitOff, takeUntold } from "./conversations.ts";
import { CLAIMED_RUN_IDS } from "./runs.ts";
import { type ModelUsage, runCostOf } from "./usage.ts";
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
/** The key of a session's updated event that says why its host ended it, given only for a clear, which carries the session on under a new id. */
const END_REASON = "end_reason";
/** The sessions that are a planner's own. */
const IS_PLANNERS = `role = '${PLANNER_ROLE}' AND NOT ${STARTED_IN_A_WORKTREE}`;
/** Every session with what its conversation holds, under the table's own name, so a condition reads as on the table. */
const SESSIONS = `SELECT * FROM (
  SELECT sessions.*, conversations.name, conversations.name_source, conversations.host_name, conversations.areas
  FROM sessions LEFT JOIN conversations ON conversations.id = sessions.conversation_id
) AS sessions`;

export type Session = {
  id: string;
  host: string;
  hostSessionId: string;
  role: string;
  parentId: string | null;
  startedAt: string;
  endedAt: string | null;
  /** The main agent's cumulative tokens per model, or null until usage is read. */
  cost: ModelUsage[] | null;
  /** What `cost` comes to at the vendors' list prices, without the session's runs; null until usage is read, or when not priced yet. */
  amount: Amount | null;
  /** `computed` when the session was billed by the token, else `estimate`; null when `amount` holds no figure (trustmybot/tmb#949). */
  amountSource: ListPriceSource | null;
  tmbVersion: string;
  /** The folder it was launched in, relative to the project root with forward slashes, `.` for the root; null when not known or outside the project. */
  launchFolder: string | null;
  /** How it is billed: as its host's own session file says, else as tmb's own start or the Human's answer said when its row was made; null for unknown (trustmybot/tmb#838). */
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
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};

type SessionRow = {
  id: string;
  host: string;
  host_session_id: string;
  role: string;
  parent_id: string | null;
  started_at: string;
  ended_at: string | null;
  cost: string | null;
  areas: string | null;
  amount: string | null;
  tmb_version: string;
  launch_folder: string | null;
  billing: Billing | null;
  provider: string | null;
  name: string | null;
  name_source: SessionNameSource | null;
  host_name: string | null;
  conversation_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

function toSession(row: SessionRow): Session {
  const amount = storedAmountOf(row.amount);
  return {
    id: row.id,
    host: row.host,
    hostSessionId: row.host_session_id,
    role: row.role,
    parentId: row.parent_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    cost: runCostOf(row.cost),
    amount,
    amountSource: amountSourceOf(amount, row.billing),
    tmbVersion: row.tmb_version,
    launchFolder: row.launch_folder,
    billing: row.billing,
    provider: row.provider,
    conversationId: row.conversation_id,
    name: row.name,
    nameSource: row.name_source,
    hostName: row.host_name,
    areas: areasOf(row.areas),
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function nonBlank(what: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`a session's ${what} must be a non-blank text, got ${JSON.stringify(value)}`);
  return value;
}

const TOKEN_COUNTS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;

const sameTotals = (a: ModelUsage, b: ModelUsage): boolean => TOKEN_COUNTS.every((key) => a[key] === b[key]);

/** Whether a reading counts other requests than the recorded one: a count of the same ones never rises in one counter and falls in another. */
const isAnotherCount = (recorded: ModelUsage, reading: ModelUsage): boolean =>
  TOKEN_COUNTS.some((key) => reading[key] > recorded[key]) && TOKEN_COUNTS.some((key) => reading[key] < recorded[key]);

/**
 * Merge measured cumulative totals without letting stale readings reduce any counter. A merged model
 * keeps the parts of a reading with its very totals, the new one's first: parts of any other reading
 * would not add up to them. Recorded usage with parts stays whole until a reading of another count covers it.
 */
function reconcileUsage(previous: ModelUsage[] | null, measured: ModelUsage[] | null | undefined): { cost: ModelUsage[]; delta: ModelUsage[] } {
  const models = new Map((previous ?? []).map((usage) => [usage.model, { ...usage }]));
  const increments = new Map<string, ModelUsage>();
  for (const usage of measured ?? []) {
    const held = models.get(usage.model);
    if (held?.parts !== undefined && isAnotherCount(held, usage)) continue;
    const { parts: heldParts, ...heldTotals } = held ?? { model: usage.model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const total: ModelUsage = heldTotals;
    const hadUsage = TOKEN_COUNTS.some((key) => total[key] > 0);
    const delta = increments.get(usage.model) ?? { model: usage.model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    for (const key of TOKEN_COUNTS) {
      const advance = Number.isFinite(usage[key]) ? Math.max(0, usage[key] - total[key]) : 0;
      total[key] += advance;
      delta[key] += advance;
    }
    if (TOKEN_COUNTS.some((key) => delta[key] > 0)) {
      if (usage.firstUsedAt !== undefined && (total.firstUsedAt === undefined || usage.firstUsedAt < total.firstUsedAt)) total.firstUsedAt = usage.firstUsedAt;
      if (usage.lastUsedAt !== undefined && (total.lastUsedAt === undefined || usage.lastUsedAt > total.lastUsedAt)) total.lastUsedAt = usage.lastUsedAt;
      const first = hadUsage ? (usage.lastUsedAt ?? usage.firstUsedAt) : usage.firstUsedAt;
      if (first !== undefined) delta.firstUsedAt = first;
      if (usage.lastUsedAt !== undefined) delta.lastUsedAt = usage.lastUsedAt;
      increments.set(usage.model, delta);
    }
    const parts = (sameTotals(usage, total) ? usage.parts : undefined) ?? (held !== undefined && sameTotals(held, total) ? heldParts : undefined);
    if (parts !== undefined) total.parts = parts;
    if (TOKEN_COUNTS.some((key) => total[key] > 0)) models.set(usage.model, total);
  }
  return { cost: [...models.values()].sort((a, b) => a.model.localeCompare(b.model)), delta: [...increments.values()] };
}

/** Redistribute an untimed Codex balance across models only when the full reading covers it. */
function legacyCodexBaseline(previous: ModelUsage[] | null, measured: ModelUsage[] | null | undefined): ModelUsage[] | null {
  if (previous?.length !== 1 || !measured || measured.length < 2) return null;
  const legacy = previous[0]!;
  if (legacy.firstUsedAt !== undefined || legacy.lastUsedAt !== undefined || !measured.some((usage) => usage.model === legacy.model)) return null;
  if (new Set(measured.map((usage) => usage.model)).size !== measured.length) return null;
  if (TOKEN_COUNTS.some((key) => measured.some((usage) => !Number.isFinite(usage[key]) || usage[key] < 0) || measured.reduce((sum, usage) => sum + usage[key], 0) < legacy[key])) return null;
  const ordered = [...measured].sort((a, b) => Number(b.model === legacy.model) - Number(a.model === legacy.model));
  const remaining = { ...legacy };
  return ordered.map((usage) => {
    const baseline: ModelUsage = { model: usage.model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    for (const key of TOKEN_COUNTS) {
      baseline[key] = Math.min(remaining[key], usage[key]);
      remaining[key] -= baseline[key];
    }
    return baseline;
  }).filter((usage) => TOKEN_COUNTS.some((key) => usage[key] > 0));
}

type GuidanceSource = "session-start" | "split-start-scheduled" | "user-prompt-submit";
type GuidanceRevision = { digest: string; at: string; source: GuidanceSource };

export class SessionRepository {
  constructor(private readonly log: EventLog, private readonly prices: PriceRepository) {}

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
      const held = this.sessionOf(host, hostSessionId);
      if (held !== null) {
        const isOutOfUse = this.newestOf(held.id) !== held.id && this.getSession(this.newestOf(held.id))!.endedAt === null;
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
        { host, host_session_id: hostSessionId, role, parent_id: session.parentId ?? null, started_at: nowIso(), ended_at: null, cost: null, tmb_version: version, ...(isPlanners ? { conversation_id: createConversation(this.log, host) } : {}), ...(session.launchFolder == null ? {} : { launch_folder: session.launchFolder }), ...(session.billing == null ? {} : { billing: session.billing }), ...(session.startedInTask === undefined ? {} : { [STARTED_IN_TASK]: session.startedInTask }), ...(session.startedInReview === undefined ? {} : { [STARTED_IN_REVIEW]: session.startedInReview }) },
        id,
      );
      return id;
    });
  }

  /**
   * Record a cumulative reading with its amount, and optionally end the session under the same write lock;
   * with "again", an ended session's end moves to now, and with "clear" its event says that a clear ended it.
   * With "after", the reading of a session whose end was recorded first is added, and its end stays as it is.
   */
  recordUsage(host: string, hostSessionId: string, cost: ModelUsage[] | null | undefined, end: boolean | "again" | "clear" | "after" = false): boolean {
    return this.log.transaction(() => {
      const held = this.sessionOf(host, hostSessionId);
      if (held === null || (!end && held.endedAt !== null)) return false;
      const legacyCandidate = host === "codex" && held.cost?.length === 1 && held.cost[0]?.firstUsedAt === undefined && held.cost[0]?.lastUsedAt === undefined
        && (cost?.length ?? 0) > 1 && !this.log.history(held.id).some((event) => Array.isArray(event.data.usage_delta));
      const baseline = legacyCandidate ? legacyCodexBaseline(held.cost, cost) : null;
      const merged = legacyCandidate && baseline === null
        ? { cost: held.cost!, delta: [] }
        : reconcileUsage(baseline ?? held.cost, cost);
      const ending = end === "again" || ((end === true || end === "clear") && held.endedAt === null);
      if (!ending && merged.delta.length === 0 && baseline === null) return false;
      this.log.update(sessionActor(held), "session", held.id, {
        ...(ending ? { ended_at: nowIso(), ...(end === "clear" ? { [END_REASON]: end } : {}) } : {}),
        ...(baseline !== null || merged.delta.length > 0 ? { cost: merged.cost, amount: this.prices.amountFor(merged.cost, held.provider) } : {}),
        ...(merged.delta.length > 0 ? { usage_delta: merged.delta } : {}),
      });
      return true;
    });
  }

  /** End a known session, by a clear when `cleared` says so, preserving the last measured cost if no reading is available. */
  endSession(host: string, hostSessionId: string, cost?: ModelUsage[] | null, cleared = false): boolean {
    return this.recordUsage(host, hostSessionId, cost, cleared ? "clear" : true);
  }

  /**
   * Ends a known session at the end of a turn, for a host that has no session end event: one a turn's end
   * had ended ends again now, so its end is its last turn's.
   */
  endTurn(host: string, hostSessionId: string, cost?: ModelUsage[] | null): boolean {
    return this.recordUsage(host, hostSessionId, cost, "again");
  }

  /** Stores the provider a known session's host names for its model, in the host's own word (trustmybot/tmb#838), with the amount of all its cost at that provider's prices; writes nothing when it names none, or the one the session has. */
  setProvider(host: string, hostSessionId: string, provider: string | null | undefined): void {
    if (provider == null) return;
    this.log.transaction(() => {
      const held = this.sessionOf(host, hostSessionId);
      if (held !== null && held.provider !== provider) this.log.update(sessionActor(held), "session", held.id, this.prices.providerData(provider, held.cost));
    });
  }

  /** Stores how a known session's host says it is billed, in place of the billing it started with; writes nothing when it does not say, or says the one the session has. */
  setBilling(host: string, hostSessionId: string, billing: Billing | null | undefined): void {
    if (billing == null) return;
    this.log.transaction(() => {
      const held = this.sessionOf(host, hostSessionId);
      if (held !== null && held.billing !== billing) this.log.update(sessionActor(held), "session", held.id, { billing });
    });
  }

  /** Gives the session the role of the run its main agent claimed, with which it leaves its conversation; writes nothing when it has it. */
  setRole(actor: Actor, id: string, role: string): void {
    this.log.transaction(() => {
      const held = this.getSession(id);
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
  private inConversation(id: string): Session & { conversationId: string } {
    const held = this.getSession(id);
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
  endedByClear(): Session[] {
    const reason = `SELECT json_extract(data, '$.${END_REASON}') FROM events WHERE record_id = sessions.id AND json_extract(data, '$.ended_at') IS NOT NULL ORDER BY id DESC LIMIT 1`;
    return this.list(`WHERE ended_at IS NOT NULL AND (${reason}) = 'clear' ORDER BY id`);
  }

  /** Of the sessions a clear ended, those that were the last in use of their conversation, so that nobody carries it on yet. */
  clearedLast(): Session[] {
    return this.endedByClear().filter(({ id, conversationId, endedAt }) => {
      const used = this.log.db.query("SELECT 1 FROM sessions WHERE conversation_id = ?1 AND id <> ?2 AND (ended_at IS NULL OR ended_at > ?3 OR (ended_at = ?3 AND id > ?2))").get(conversationId, id, endedAt);
      return used === null;
    });
  }

  private list(where: string, ...values: string[]): Session[] {
    return (this.log.db.query(`${SESSIONS} ${where}`).all(...values) as SessionRow[]).map(toSession);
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
  previousSession(role: string, current: string | null): Session | null {
    const held = current === null ? null : this.getSession(current);
    const [previous] =
      held === null
        ? this.list(`WHERE role = ? AND NOT ${STARTED_IN_A_WORKTREE} ORDER BY started_at DESC, id DESC LIMIT 1`, role)
        : this.list(`WHERE role = ? AND id != ? AND started_at <= ? AND NOT ${STARTED_IN_A_WORKTREE} ORDER BY started_at DESC, id DESC LIMIT 1`, role, held.id, held.startedAt);
    return previous ?? null;
  }

  /** Every planner's session, open or closed, oldest first: none that started in a task's or a review's worktree. */
  plannerSessions(): Session[] {
    return this.list(`WHERE ${IS_PLANNERS} ORDER BY id`);
  }

  /** The current session of each conversation, open or closed, oldest first. */
  currentPlannerSessions(): Session[] {
    return this.list(`WHERE id = (SELECT other.id FROM sessions other WHERE other.conversation_id = sessions.conversation_id ORDER BY ${CURRENT_FIRST} LIMIT 1) ORDER BY id`);
  }

  /** Whether the session is a planner's, as `plannerSessions` counts them. */
  isPlannerSession(id: string): boolean {
    return this.log.db.query(`SELECT 1 FROM sessions WHERE id = ? AND ${IS_PLANNERS}`).get(id) !== null;
  }

  /** When each of these sessions last wrote to the record; one that wrote nothing is left out. */
  lastEventsAt(ids: readonly string[]): Map<string, string> {
    const rows = this.log.db.query("SELECT actor_session AS id, max(at) AS at FROM events WHERE actor_session IN (SELECT value FROM json_each(?)) GROUP BY actor_session").all(JSON.stringify(ids));
    return new Map((rows as { id: string; at: string }[]).map(({ id, at }) => [id, at]));
  }

  /** The session the host names by its own id; null when the record has none. */
  sessionOf(host: string, hostSessionId: string): Session | null {
    return this.list("WHERE host = ? AND host_session_id = ?", host, hostSessionId)[0] ?? null;
  }

  /** Sessions with a start and no end, oldest first: still running, or a host that never sent the end. */
  unendedSessions(): Session[] {
    return this.list("WHERE ended_at IS NULL ORDER BY id");
  }

  /** How many sessions ended with no cost, from `since` on and before it; one whose tokens are on the run it claimed is not counted. */
  endedWithoutCost(since: string): { recent: number; older: number } {
    return this.log.db
      .query(
        `SELECT coalesce(sum(ended_at >= ?1), 0) AS recent, coalesce(sum(ended_at < ?1), 0) AS older FROM sessions
         WHERE ended_at IS NOT NULL AND cost IS NULL AND NOT EXISTS (${CLAIMED_RUN_IDS})`,
      )
      .get(since) as { recent: number; older: number };
  }

  /** The session the task was made in (its session_id); null when it names none or the task is unknown. */
  sessionOfTask(taskId: string): Session | null {
    return this.list("WHERE id = (SELECT session_id FROM tasks WHERE id = ?)", taskId)[0] ?? null;
  }
}
