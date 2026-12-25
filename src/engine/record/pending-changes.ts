// The Human's changes to mirrored issues that the remote did not take at once: one live row per issue and field, kept until the
// remote took it, the remote's newer change stood, or the Human answered. The issue's own row keeps the remote's value until then.
// A settled row stays, so what was asked for can still be read. The engine and the syncer decide what becomes of a row
// (tools/handlers/pending-changes.ts); this file only finds and writes the rows.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";
import { LIVE_PENDING_CHANGE_STATES, type PendingChangeState } from "./values.ts";

/** A field's value: a text, a list of names, or null for none. */
type FieldValue = string | readonly string[] | null;

/** The remote's value a change is in conflict with, gave way to, or, while it waits, is to replace as the Human answered; `changedAt` is null when the remote does not say. */
type Theirs = { value: FieldValue; changedAt: string | null; changedBy: string | null; token: string | null };

export type PendingChange = {
  id: string;
  issueId: string;
  field: string;
  /** The value asked for, as it is sent: a milestone by the remote's own id. */
  value: FieldValue;
  /** What the record held of the field when the change was asked for; undefined when it had never read it from the remote. */
  base: FieldValue | undefined;
  /** The remote's update time of the issue as the record held it then; null when it held none. */
  baseUpdatedAt: string | null;
  /** When the value was asked for. */
  askedAt: string;
  state: PendingChangeState;
  /** Why it waits, or how it was settled, in plain words; null when the state says it all. */
  why: string | null;
  theirs: Theirs | null;
  /** The token of the remote's value the Human was shown, once a sync read a newer one into `theirs`; null while `theirs` is what was shown. */
  shownToken: string | null;
  /** Until when a send of it that has started may still reach the remote; null when none has. */
  sendingUntil: string | null;
  /** The remote's update time of the issue right before a send that may have reached it unheard, or for the priority, which does not move that time, the remote's own clock then; null when no send is in doubt. */
  sentAfter: string | null;
};

/** What a new change, or a newer edit of a live one, sets. */
export type NewPendingChange = Pick<PendingChange, "issueId" | "field" | "value" | "base" | "baseUpdatedAt" | "askedAt" | "why" | "theirs"> & Partial<Pick<PendingChange, "shownToken" | "sentAfter">> & { state: (typeof LIVE_PENDING_CHANGE_STATES)[number] };

/** What becomes of a row; a field left out stays as it is. */
export type PendingChangeUpdate = Partial<Pick<PendingChange, "state" | "why" | "theirs" | "shownToken" | "sendingUntil" | "sentAfter">>;

type PendingChangeRow = {
  id: string;
  issue_id: string;
  field: string;
  value: string;
  base: string | null;
  base_updated_at: string | null;
  asked_at: string;
  state: PendingChangeState;
  why: string | null;
  theirs: string | null;
  theirs_changed_at: string | null;
  theirs_changed_by: string | null;
  token: string | null;
  shown_token: string | null;
  sending_until: string | null;
  sent_after: string | null;
};

const toPendingChange = (row: PendingChangeRow): PendingChange => ({
  id: row.id,
  issueId: row.issue_id,
  field: row.field,
  value: JSON.parse(row.value) as FieldValue,
  base: row.base === null ? undefined : (JSON.parse(row.base) as FieldValue),
  baseUpdatedAt: row.base_updated_at,
  askedAt: row.asked_at,
  state: row.state,
  why: row.why,
  theirs: row.theirs === null ? null : { value: JSON.parse(row.theirs) as FieldValue, changedAt: row.theirs_changed_at, changedBy: row.theirs_changed_by, token: row.token },
  shownToken: row.shown_token,
  sendingUntil: row.sending_until,
  sentAfter: row.sent_after,
});

const theirsColumns = (theirs: Theirs | null): Record<string, string | null> => ({
  theirs: theirs === null ? null : JSON.stringify(theirs.value),
  theirs_changed_at: theirs?.changedAt ?? null,
  theirs_changed_by: theirs?.changedBy ?? null,
  token: theirs?.token ?? null,
});

/** An issue's state and status say one thing, so a change of the two is sent, kept, answered and counted as one: both are `state` here. */
export const changeUnit = (field: string): string => (field === "status" ? "state" : field);

/** Changes grouped as they are answered: one group per issue and field, a state with its status, in the order given. */
export function pendingGroups(changes: readonly PendingChange[]): PendingChange[][] {
  return [...Map.groupBy(changes, ({ issueId, field }) => `${issueId} ${changeUnit(field)}`).values()];
}

const LIVE = `state IN (${LIVE_PENDING_CHANGE_STATES.map((state) => `'${state}'`).join(", ")})`;

export class PendingChangeRepository {
  constructor(private readonly log: EventLog) {}

  /** Keeps a change of one field: a new row, or, when the field has a live one, its new value and base in place of the old ones. */
  keep(actor: Actor, change: NewPendingChange): PendingChange {
    const data = {
      value: JSON.stringify(change.value),
      base: change.base === undefined ? null : JSON.stringify(change.base),
      base_updated_at: change.baseUpdatedAt,
      asked_at: change.askedAt,
      state: change.state,
      why: change.why,
      ...theirsColumns(change.theirs),
      shown_token: change.shownToken ?? null,
      sending_until: null,
      sent_after: change.sentAfter ?? null,
    };
    return this.log.transaction(() => {
      const held = this.live(change.issueId).find((row) => row.field === change.field);
      if (held === undefined) return this.get(this.log.create(actor, "pending_change", { issue_id: change.issueId, field: change.field, ...data }))!;
      this.log.update(actor, "pending_change", held.id, data);
      return this.get(held.id)!;
    });
  }

  /** Changes a live row; one already settled stays as it is. Writes nothing when nothing differs. */
  update(actor: Actor, id: string, { theirs, shownToken, sendingUntil, sentAfter, ...rest }: PendingChangeUpdate): void {
    this.log.transaction(() => {
      const row = this.log.db.query(`SELECT * FROM pending_changes WHERE id = ? AND ${LIVE}`).get(id) as Record<string, unknown> | null;
      if (row === null) return;
      const wanted = { ...rest, ...(theirs === undefined ? {} : theirsColumns(theirs)), shown_token: shownToken, sending_until: sendingUntil, sent_after: sentAfter };
      const data = Object.fromEntries(Object.entries(wanted).filter(([column, value]) => value !== undefined && row[column] !== value));
      if (Object.keys(data).length > 0) this.log.update(actor, "pending_change", id, data);
    });
  }

  get(id: string): PendingChange | null {
    const row = this.log.db.query("SELECT * FROM pending_changes WHERE id = ?").get(id) as PendingChangeRow | null;
    return row === null ? null : toPendingChange(row);
  }

  /** The issue's live changes, one a field, oldest first. */
  live(issueId: string): PendingChange[] {
    return (this.log.db.query(`SELECT * FROM pending_changes WHERE issue_id = ? AND ${LIVE} ORDER BY id`).all(issueId) as PendingChangeRow[]).map(toPendingChange);
  }

  /** Every issue's live changes: one repo's after another's, by path, and in each the oldest first. */
  allLive(): PendingChange[] {
    const rows = this.log.db
      .query(
        `SELECT pending_changes.* FROM pending_changes JOIN issues ON issues.id = pending_changes.issue_id LEFT JOIN repos ON repos.id = issues.repo_id
         WHERE pending_changes.${LIVE} ORDER BY repos.path, pending_changes.id`,
      )
      .all() as PendingChangeRow[];
    return rows.map(toPendingChange);
  }

  /** Every change of the issue, settled ones too, oldest first. */
  list(issueId: string): PendingChange[] {
    return (this.log.db.query("SELECT * FROM pending_changes WHERE issue_id = ? ORDER BY id").all(issueId) as PendingChangeRow[]).map(toPendingChange);
  }

  /** The issues now mirrored from `remote`, as host/owner/name, that have a change waiting to be sent, the oldest change first. */
  issuesWaiting(remote: string): string[] {
    const rows = this.log.db
      .query(
        `SELECT pending_changes.issue_id AS id FROM pending_changes JOIN issues ON issues.id = pending_changes.issue_id JOIN remotes ON remotes.id = issues.remote
         WHERE pending_changes.state = 'waiting' AND remotes.url = ? GROUP BY pending_changes.issue_id ORDER BY min(pending_changes.id)`,
      )
      .all(remote) as { id: string }[];
    return rows.map((row) => row.id);
  }
}
