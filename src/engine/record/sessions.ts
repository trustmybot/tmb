// Host sessions (trustmybot/tmb#63): one row per session a host reports, by the host's own id for
// it. The host's session hooks open and end it; a tool call opens it when no hook has yet. A resume
// of an ended session clears its end, so the row stays one across a compaction and a resume.
import { newId, version } from "../platform/index.ts";
import type { Actor } from "./actor.ts";
import type { ModelUsage } from "./runs.ts";
import { type EventLog, actorOf, nowIso } from "./event-log.ts";

/** A session to open: the host, the host's own id for it, the role its main agent takes, and the session that started it. */
export type NewSession = { host: string; hostSessionId: string; role: string; parentId?: string | null };

export type Session = {
  id: string;
  host: string;
  hostSessionId: string;
  role: string;
  parentId: string | null;
  startedAt: string;
  endedAt: string | null;
  /** The main agent's own tokens per model, written at the session's end (trustmybot/tmb#254); null with no end or no usage read. */
  cost: ModelUsage[] | null;
  tmbVersion: string;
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
  tmb_version: string;
  created_by: string;
  created_at: string;
  updated_at: string;
};

function toSession(row: SessionRow): Session {
  return {
    id: row.id,
    host: row.host,
    hostSessionId: row.host_session_id,
    role: row.role,
    parentId: row.parent_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    cost: row.cost === null ? null : (JSON.parse(row.cost) as ModelUsage[]),
    tmbVersion: row.tmb_version,
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function nonBlank(what: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`a session's ${what} must be a non-blank text, got ${JSON.stringify(value)}`);
  return value;
}

/** The session's main agent, acting in it: the writer of its own row's events. */
function sessionActor(session: { id: string; host: string; role: string }): Actor {
  return { kind: "agent", role: session.role, host: session.host, session: session.id };
}

export class SessionRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * The session's id: its row is made on first sight, started now by this tmb, and an ended one is
   * made active again by clearing its end. Opening an active session writes nothing.
   */
  openSession(session: NewSession): string {
    const host = nonBlank("host", session.host);
    const hostSessionId = nonBlank("host session id", session.hostSessionId);
    return this.log.transaction(() => {
      const held = this.sessionOf(host, hostSessionId);
      if (held !== null) {
        if (held.endedAt !== null) this.log.update(sessionActor(held), "session", held.id, { ended_at: null });
        return held.id;
      }
      const id = newId();
      const role = nonBlank("role", session.role);
      this.log.create(
        sessionActor({ id, host, role }),
        "session",
        { host, host_session_id: hostSessionId, role, parent_id: session.parentId ?? null, started_at: nowIso(), ended_at: null, cost: null, tmb_version: version },
        id,
      );
      return id;
    });
  }

  /**
   * Ends the session the host names, once: true when it ended it, false when it had no row or had
   * ended already. The main agent's tokens, when the host's end gave them, are written in the same
   * event (trustmybot/tmb#254).
   */
  endSession(host: string, hostSessionId: string, cost?: ModelUsage[] | null): boolean {
    return this.log.transaction(() => {
      const held = this.sessionOf(host, hostSessionId);
      if (held === null || held.endedAt !== null) return false;
      this.log.update(sessionActor(held), "session", held.id, { ended_at: nowIso(), ...(cost === undefined || cost === null ? {} : { cost }) });
      return true;
    });
  }

  /** The session with this record id; null when the record has none. */
  getSession(id: string): Session | null {
    const row = this.log.db.query("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | null;
    return row === null ? null : toSession(row);
  }

  /**
   * The newest session in `role` that started before the session `current`, or, with no current
   * session, the newest in `role`; null when the record has none.
   */
  previousSession(role: string, current: string | null): Session | null {
    const held = current === null ? null : this.getSession(current);
    const row = (
      held === null
        ? this.log.db.query("SELECT * FROM sessions WHERE role = ? ORDER BY started_at DESC, id DESC LIMIT 1").get(role)
        : this.log.db.query("SELECT * FROM sessions WHERE role = ? AND id != ? AND started_at <= ? ORDER BY started_at DESC, id DESC LIMIT 1").get(role, held.id, held.startedAt)
    ) as SessionRow | null;
    return row === null ? null : toSession(row);
  }

  /** The session the host names by its own id; null when the record has none. */
  sessionOf(host: string, hostSessionId: string): Session | null {
    const row = this.log.db.query("SELECT * FROM sessions WHERE host = ? AND host_session_id = ?").get(host, hostSessionId) as SessionRow | null;
    return row === null ? null : toSession(row);
  }

  /** Sessions with a start and no end, oldest first: still running, or a host that never sent the end. */
  unendedSessions(): Session[] {
    return (this.log.db.query("SELECT * FROM sessions WHERE ended_at IS NULL ORDER BY id").all() as SessionRow[]).map(toSession);
  }

  /** The session the task was made in (its session_id); null when it names none or the task is unknown. */
  sessionOfTask(taskId: string): Session | null {
    const row = this.log.db.query("SELECT sessions.* FROM tasks JOIN sessions ON sessions.id = tasks.session_id WHERE tasks.id = ?").get(taskId) as SessionRow | null;
    return row === null ? null : toSession(row);
  }
}
