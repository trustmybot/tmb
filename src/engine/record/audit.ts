// What the audit trail held, each in its own table (trustmybot/tmb#408): setting changes,
// freezes, feedback reports, imports and gate decisions.
import { type Actor, isShippedRole, sessionOfActor } from "./actor.ts";
import { type EntryDetail, type EventLog, actorOf } from "./event-log.ts";
import { repoIdOfNamed, selectWithRepoPath } from "./repos.ts";
import { ValueError } from "./values.ts";

// Reads each row with `repo`, the name its repo_id points at, as the column held before version 19.
const SETTING_CHANGE_SELECT = selectWithRepoPath("setting_changes");
const IMPORT_SELECT = selectWithRepoPath("imports");

/** One change to a setting: its key, the repo for one repo's own, and the values as JSON text. */
export type NewSettingChange = { key: string; repo?: string | null; oldValue: string | null; newValue: string | null; how?: string | null; detail?: EntryDetail };
export type SettingChange = {
  id: string;
  key: string;
  repo: string | null;
  oldValue: string | null;
  newValue: string | null;
  how: string | null;
  createdBy: Actor;
  createdAt: string;
};
/** The freeze in force: who froze the project, when and why. */
export type ActiveFreeze = { id: string; reason: string; createdBy: Actor; createdAt: string };
export type NewFeedbackReport = { route: string; url?: string | null; issueId?: string | null; detail?: EntryDetail };
export type FeedbackReport = { id: string; route: string; url: string | null; issueId: string | null; createdBy: Actor; createdAt: string };
export type ImportEntry = { id: string; source: string; repo: string | null; detail: unknown; createdBy: Actor; createdAt: string };
/** The gate's answer to one event. */
export type GateAnswer = "allow" | "deny";
/** A gate decision is `pending`, with no reason, from before the gate's work until its one answer (trustmybot/tmb#445). */
export type GateDecision = {
  id: string;
  event: string;
  decision: GateAnswer | "pending";
  reason: string | null;
  /** The session the event came from, and the run it started or was about, when known (trustmybot/tmb#406). */
  sessionId: string | null;
  runId: string | null;
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};

/** A project's grant or revoke of one permission for one role. */
export type NewRoleChange = { role: string; permission: string; change: "grant" | "revoke" };
export type RoleChange = NewRoleChange & { id: string; createdBy: Actor; createdAt: string };
/** A role the project created: its name, what it is for, and its prompt. Its permissions are role changes. */
export type NewProjectRole = { name: string; purpose: string; prompt: string };
export type ProjectRole = NewProjectRole & { id: string; state: "active" | "deleted"; createdBy: Actor; createdAt: string; updatedAt: string };
type ProjectRoleRow = { id: string; name: string; purpose: string; prompt: string; state: "active" | "deleted"; created_by: string; created_at: string; updated_at: string };
type RoleChangeRow = { id: string; role: string; permission: string; change: "grant" | "revoke"; created_by: string; created_at: string };

type SettingChangeRow = {
  id: string;
  key: string;
  repo: string | null;
  old_value: string | null;
  new_value: string | null;
  how: string | null;
  created_by: string;
  created_at: string;
};
type FeedbackReportRow = { id: string; route: string; url: string | null; issue_id: string | null; created_by: string; created_at: string };
type ImportRow = { id: string; source: string; repo: string | null; detail: string; created_by: string; created_at: string };
type GateDecisionRow = {
  id: string;
  event: string;
  decision: GateAnswer | "pending";
  reason: string | null;
  session_id: string | null;
  run_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

function toSettingChange(row: SettingChangeRow): SettingChange {
  return {
    id: row.id,
    key: row.key,
    repo: row.repo,
    oldValue: row.old_value,
    newValue: row.new_value,
    how: row.how,
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
  };
}

/** Every change to the project's and its repos' settings. */
export class SettingChangeRepository {
  constructor(private readonly log: EventLog) {}

  recordSettingChange(actor: Actor, change: NewSettingChange): string {
    return this.log.create(actor, "setting_change", {
      ...change.detail,
      key: change.key,
      repo_id: repoIdOfNamed(this.log, actor, change.repo ?? null),
      old_value: change.oldValue,
      new_value: change.newValue,
      how: change.how ?? null,
    });
  }

  /**
   * The newest change to `key`: for one repo's own setting when `repo` is given, else the project's.
   * With `valued`, the newest that set a value: that value is the one in force until the config
   * file holds it (trustmybot/tmb#305). A change with no value records
   * that the setting was removed, or only how a mode was chosen.
   */
  newestSettingChange(key: string, repo: string | null = null, valued = false): SettingChange | null {
    const value = valued ? " AND new_value IS NOT NULL" : "";
    const row = (
      repo === null
        ? this.log.db.query(`${SETTING_CHANGE_SELECT} WHERE key = ? AND repo_id IS NULL${value} ORDER BY setting_changes.id DESC LIMIT 1`).get(key)
        : this.log.db.query(`${SETTING_CHANGE_SELECT} WHERE key = ? AND repos.path = ?${value} ORDER BY setting_changes.id DESC LIMIT 1`).get(key, repo)
    ) as SettingChangeRow | null;
    return row ? toSettingChange(row) : null;
  }

  /** Every setting change, oldest first; only those of `key` when given. */
  listSettingChanges(key?: string): SettingChange[] {
    const rows = (
      key === undefined
        ? this.log.db.query(`${SETTING_CHANGE_SELECT} ORDER BY setting_changes.id`).all()
        : this.log.db.query(`${SETTING_CHANGE_SELECT} WHERE key = ? ORDER BY setting_changes.id`).all(key)
    ) as SettingChangeRow[];
    return rows.map(toSettingChange);
  }
}

function assertAnswer(decision: string): void {
  if (decision !== "allow" && decision !== "deny") throw new ValueError(`a gate decision's answer must be one of allow, deny, got ${JSON.stringify(decision)}`);
}

function toGateDecision(row: GateDecisionRow): GateDecision {
  return {
    id: row.id,
    event: row.event,
    decision: row.decision,
    reason: row.reason,
    sessionId: row.session_id,
    runId: row.run_id,
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Freezes, feedback reports, imports and gate decisions: entries kept for the trail. */
export class AuditRepository {
  constructor(private readonly log: EventLog) {}

  /** A freeze of agent work, with why; it names the session given, or else the one its writer acted in (trustmybot/tmb#408, trustmybot/tmb#63). */
  recordFreeze(actor: Actor, freeze: { reason: string; sessionId?: string | null }): string {
    return this.log.create(actor, "freeze", { reason: freeze.reason, session_id: freeze.sessionId ?? sessionOfActor(actor) });
  }

  /** Lifts a freeze: who lifted it and when. */
  liftFreeze(actor: Actor, id: string, at: string): void {
    this.log.update(actor, "freeze", id, { lifted_by: actor, lifted_at: at });
  }

  /** The freeze in force, the one not lifted, or null when the project is not frozen. */
  activeFreeze(): ActiveFreeze | null {
    const row = this.log.db.query("SELECT id, reason, created_by, created_at FROM freezes WHERE lifted_at IS NULL ORDER BY id DESC LIMIT 1").get() as
      | { id: string; reason: string; created_by: string; created_at: string }
      | null;
    return row === null ? null : { id: row.id, reason: row.reason, createdBy: actorOf(row.created_by), createdAt: row.created_at };
  }

  recordFeedbackReport(actor: Actor, report: NewFeedbackReport): string {
    return this.log.create(actor, "feedback_report", { ...report.detail, route: report.route, url: report.url ?? null, issue_id: report.issueId ?? null });
  }

  /** Every feedback report filed or opened, oldest first. */
  listFeedbackReports(): FeedbackReport[] {
    const rows = this.log.db.query("SELECT * FROM feedback_reports ORDER BY id").all() as FeedbackReportRow[];
    return rows.map((row) => ({
      id: row.id,
      route: row.route,
      url: row.url,
      issueId: row.issue_id,
      createdBy: actorOf(row.created_by),
      createdAt: row.created_at,
    }));
  }

  /** Every import from `source`, oldest first. */
  listImports(source: string): ImportEntry[] {
    const rows = this.log.db.query(`${IMPORT_SELECT} WHERE source = ? ORDER BY imports.id`).all(source) as ImportRow[];
    return rows.map((row) => ({
      id: row.id,
      source: row.source,
      repo: row.repo,
      detail: JSON.parse(row.detail) as unknown,
      createdBy: actorOf(row.created_by),
      createdAt: row.created_at,
    }));
  }

  /**
   * Writes a gate decision `pending` for `event`, before the gate's work, so a hook that hangs or
   * crashes leaves a record (trustmybot/tmb#445). Commit it before the work; answer it once after.
   * It names the session its writer acted in, when there is one (trustmybot/tmb#406).
   */
  askGateDecision(actor: Actor, event: string): string {
    return this.log.create(actor, "gate_decision", { event, decision: "pending", reason: null, session_id: this.knownSession(actor), run_id: null });
  }

  /** The session row its writer acted in, when this record holds it: an actor a push carries in its environment may name another record's. */
  private knownSession(actor: Actor): string | null {
    const session = sessionOfActor(actor);
    if (session === null) return null;
    return this.log.db.query("SELECT 1 FROM sessions WHERE id = ?").get(session) === null ? null : session;
  }

  /**
   * Answers a `pending` gate decision, once, naming the run the event started or was about when
   * one is known: a decision already answered, or not in the record, is refused.
   */
  answerGateDecision(actor: Actor, id: string, decision: GateAnswer, reason: string, runId: string | null = null): void {
    assertAnswer(decision);
    this.log.transaction(() => {
      const row = this.log.db.query("SELECT decision FROM gate_decisions WHERE id = ?").get(id) as { decision: string } | null;
      if (row === null) throw new Error(`no gate decision ${id} to answer`);
      if (row.decision !== "pending") throw new Error(`gate decision ${id} was already answered ${row.decision}; a gate decision is answered once`);
      this.log.update(actor, "gate_decision", id, { decision, reason, ...(runId === null ? {} : { run_id: runId }) });
    });
  }

  /** The gate decisions still `pending` that were asked before `askedBefore`, an ISO time, oldest first. */
  unansweredGateDecisions(askedBefore: string): GateDecision[] {
    const rows = this.log.db.query("SELECT * FROM gate_decisions WHERE decision = 'pending' AND created_at < ? ORDER BY id").all(askedBefore) as GateDecisionRow[];
    return rows.map(toGateDecision);
  }

  /** Whether a gate decision of the session is on an event of this type. */
  hasSessionDecision(sessionId: string, type: string): boolean {
    // A push's event is git's text, not always JSON, and json_extract throws on what is not.
    return this.log.db.query("SELECT 1 FROM gate_decisions WHERE session_id = ? AND CASE WHEN json_valid(event) THEN json_extract(event, '$.type') END = ? LIMIT 1").get(sessionId, type) !== null;
  }

  /** The gate's denials whose event names `taskId`, in any case, oldest first: a start prompt or a folder that names the task. */
  gateDenialsNaming(taskId: string): GateDecision[] {
    const rows = this.log.db
      .query("SELECT * FROM gate_decisions WHERE decision = 'deny' AND instr(upper(event), ?) > 0 ORDER BY id")
      .all(taskId.toUpperCase()) as GateDecisionRow[];
    return rows.map(toGateDecision);
  }
}

/** The project's grants and revokes of roles' permissions. */
export class RoleChangeRepository {
  constructor(private readonly log: EventLog) {}

  recordRoleChange(actor: Actor, change: NewRoleChange): string {
    return this.log.create(actor, "role_change", { role: change.role, permission: change.permission, change: change.change });
  }

  /** Every grant and revoke, oldest first, those of a project's own role that has or had a shipped role's name included. */
  listRoleChanges(): RoleChange[] {
    const rows = this.log.db.query("SELECT * FROM role_changes ORDER BY id").all() as RoleChangeRow[];
    return rows.map((row) => ({ id: row.id, role: row.role, permission: row.permission, change: row.change, createdBy: actorOf(row.created_by), createdAt: row.created_at }));
  }

  /**
   * listRoleChanges without the changes made for a project's own role that has or had a shipped role's name: those
   * recorded from that role's creation to its deletion, the ones its deletion made included, whichever build made it.
   */
  listChangesWithoutNamesakes(): RoleChange[] {
    // Only event ids are sure to follow the order of writing, and a deleted role's last event is its deletion.
    const rows = this.log.db
      .query(
        `SELECT role_changes.id, role_changes.role FROM role_changes JOIN events AS made ON made.record_id = role_changes.id AND made.type = 'created'
         WHERE EXISTS (SELECT 1 FROM roles WHERE roles.name = role_changes.role
           AND made.id > (SELECT min(id) FROM events WHERE record_id = roles.id)
           AND (roles.state = 'active' OR made.id < (SELECT max(id) FROM events WHERE record_id = roles.id)))`,
      )
      .all() as Pick<RoleChangeRow, "id" | "role">[];
    const ofOwnRoles = new Set(rows.filter(({ role }) => isShippedRole(role)).map(({ id }) => id));
    return this.listRoleChanges().filter(({ id }) => !ofOwnRoles.has(id));
  }
}

/** The roles the project created. A deleted one keeps its row. */
export class ProjectRoleRepository {
  constructor(private readonly log: EventLog) {}

  createRole(actor: Actor, role: NewProjectRole): string {
    return this.log.create(actor, "role", { name: role.name, purpose: role.purpose, prompt: role.prompt });
  }

  deleteRole(actor: Actor, id: string): void {
    this.log.update(actor, "role", id, { state: "deleted" });
  }

  /** The roles in use, oldest first, without the namesakes: tmb's own role has the name now. */
  listRoles(): ProjectRole[] {
    return this.activeRoles().filter((role) => !isShippedRole(role.name));
  }

  /** The roles in use that the project created before tmb shipped one of the same name. They are out of force until deleted. */
  namesakes(): ProjectRole[] {
    return this.activeRoles().filter((role) => isShippedRole(role.name));
  }

  private activeRoles(): ProjectRole[] {
    const rows = this.log.db.query("SELECT * FROM roles WHERE state = 'active' ORDER BY id").all() as ProjectRoleRow[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      purpose: row.purpose,
      prompt: row.prompt,
      state: row.state,
      createdBy: actorOf(row.created_by),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }
}
