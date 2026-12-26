// The Human's changes to mirrored issues: one row per edit and value, a state with its status being one, written before the remote is asked
// and kept until the remote took it or the Human answered. The issue's own row keeps the remote's value until then.
// Of a value's live rows the newest is the one that counts. A row ends by what the remote did with it. The older rows of its value end with
// it once the remote took it, whole or in part, or once it is kept itself, as it then takes their place; while it is on its way they stay
// beneath it, one that waits since then too, and one of them counts again if the remote takes nothing of it. A settled row stays, so what was
// asked for can still be read; only one that was replaced while its own send was on its way still becomes `applied` or `applied_in_part`
// where that send landed.
// The engine and the syncer decide what becomes of a row (tools/handlers/pending-changes.ts); this file only finds and writes the rows.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";
import { GH_TIMEOUT_MS, newId } from "../platform/index.ts";
import { LIVE_PENDING_CHANGE_STATES, type PendingChangeState } from "./values.ts";

/** An issue's state with its status, which say one thing and so are one value; a part a change does not name is left out, and the remote sets it. */
export type StateWithStatus = { state?: string; status?: string | null };

/** A field's value: a text, a list of names, a state with its status, or null for none. */
export type FieldValue = string | readonly string[] | StateWithStatus | null;

/** The remote's value a change is in conflict with or, while it waits, is to replace as the Human answered. */
type Theirs = { value: FieldValue; changedAt: string; changedBy: string | null; token: string | null };

export type PendingChange = {
  id: string;
  issueId: string;
  /** The field, `state` for a state with its status. */
  field: string;
  /** The value asked for, as it is sent: a milestone by the remote's own id, a list or a body once merged with the remote's changes. */
  value: FieldValue;
  /** The value it is to replace: what the record held of the field when the change was asked for, then the remote's value it was merged onto or a write of tmb's left; undefined when the record had never read it. */
  base: FieldValue | undefined;
  /** The remote's update time of the issue as the record held it then; null when it held none. */
  baseUpdatedAt: string | null;
  /** When the value was asked for. */
  askedAt: string;
  state: PendingChangeState;
  /** Why it waits, or how it was settled, in plain words; null when the state says it all. */
  why: string | null;
  theirs: Theirs | null;
  /**
   * Until when a send of it may reach, or have reached, the remote, whatever became of the row since: the mark by which the run that sends it
   * knows the row as its own, and once that send is over the time it ended. Null when none was made, the remote named another value or took nothing, or, of a
   * body, a read that began after that time showed another. A body the remote held already has the time that was read, and a row just asked for a mark until its call has read the issue.
   */
  sendingUntil: string | null;
};

/** What a new change sets. */
export type NewPendingChange = Pick<PendingChange, "issueId" | "field" | "value" | "base" | "baseUpdatedAt" | "askedAt" | "why" | "theirs"> & { state: (typeof LIVE_PENDING_CHANGE_STATES)[number] | "applied"; sendingUntil?: string };

/** What becomes of a row; a field left out stays as it is. */
export type PendingChangeUpdate = Partial<Pick<PendingChange, "state" | "why" | "value" | "base" | "theirs" | "sendingUntil">>;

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
  sending_until: string | null;
};

const theirsOfRow = (row: PendingChangeRow): Theirs | null =>
  row.theirs === null ? null : { value: JSON.parse(row.theirs) as FieldValue, changedAt: row.theirs_changed_at!, changedBy: row.theirs_changed_by, token: row.token };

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
  theirs: theirsOfRow(row),
  sendingUntil: row.sending_until,
});

const theirsColumns = (theirs: Theirs | null): Record<string, string | null> => ({
  theirs: theirs === null ? null : JSON.stringify(theirs.value),
  theirs_changed_at: theirs?.changedAt ?? null,
  theirs_changed_by: theirs?.changedBy ?? null,
  token: theirs?.token ?? null,
});

/** The field a change of `name` is kept, sent, guarded and answered under: an issue's state and its status are one value, `state`. */
export const changeField = (name: string): string => (name === "status" ? "state" : name);

/** What a change is called to a person: its field, or which of the state and the status it names. Only a text may lack its value. */
export const changeLabel = ({ field, value }: { field: string; value?: FieldValue }): string => (field === "state" ? Object.keys(value as StateWithStatus).join(", ") : field);

/** How long a send that has started may still reach the remote: the time limit of the three requests it makes at most, the priority's being apart, and one more. */
export const SENDING_MS = 4 * GH_TIMEOUT_MS;

/** Whether a send that can last until `until` may still be under way at `now`. One further off than a send can last was set before the clock was put back, so it is over. */
export function isUnderWay(until: string, now: number): boolean {
  const left = Date.parse(until) - now;
  return left > 0 && left <= SENDING_MS;
}

/** Whether some run is sending the change at `now`. */
export const isSending = ({ sendingUntil }: PendingChange, now: number): boolean => sendingUntil !== null && isUnderWay(sendingUntil, now);

/** Whether the remote may hold the change's value as the Human asked for it: they still do, or the remote took or held it, or a send of it may have reached the remote, and no read since then showed another. Not one given up, replaced or refused before that. */
export const mayHaveLanded = ({ state, sendingUntil }: PendingChange): boolean => isLive({ state }) || sendingUntil !== null;

/** Why a change was settled that the user asked for another value after. Stored, and compared with rows of earlier versions, so its words stay. */
export const REPLACED = "the Human asked for another value later";

export const isLive = ({ state }: { state: PendingChangeState }): boolean => (LIVE_PENDING_CHANGE_STATES as readonly PendingChangeState[]).includes(state);
/** Whether a change was settled as a newer one took its place, whatever its own send came to. */
export const isReplaced = ({ state, why }: { state: PendingChangeState; why: string | null }): boolean => state === "discarded" && why === REPLACED;

/** The states in which the remote took a change, whole or in part: what a replaced one still becomes once its own send landed. */
const LANDED: readonly (PendingChangeState | undefined)[] = ["applied", "applied_in_part"];
/** Whether a change, as it is now, may still take this state: a live one any, a replaced one only that its own send landed, another settled one none. */
export const mayBecome = (change: { state: PendingChangeState; why: string | null }, state: PendingChangeState | undefined): boolean => isLive(change) || (isReplaced(change) && LANDED.includes(state));
/** The states whose change ends every older one of its value. Of one the remote took in part, the caller says which it ends, as that depends on what the older one asks for. */
const TAKES_THE_PLACE: readonly PendingChangeState[] = ["waiting", "conflict", "applied", "superseded"];

/** The newest change of each value, of changes in the order they were asked for. */
const newestOf = (changes: readonly PendingChange[]): PendingChange[] => changes.filter(({ issueId, field }, at) => !changes.slice(at + 1).some((later) => later.issueId === issueId && later.field === field));

/** The SQL that holds for a live row. */
export const LIVE_PENDING_CHANGES = `state IN (${LIVE_PENDING_CHANGE_STATES.map((state) => `'${state}'`).join(", ")})`;

export class PendingChangeRepository {
  constructor(private readonly log: EventLog) {}

  /** Adds a change of one field, newer than every other. */
  keep(actor: Actor, change: NewPendingChange): PendingChange {
    const data = {
      issue_id: change.issueId,
      field: change.field,
      value: JSON.stringify(change.value),
      base: change.base === undefined ? null : JSON.stringify(change.base),
      base_updated_at: change.baseUpdatedAt,
      asked_at: change.askedAt,
      state: change.state,
      why: change.why,
      ...theirsColumns(change.theirs),
      sending_until: change.sendingUntil ?? null,
    };
    return this.log.transaction(() => {
      // Its id is after every other one, also after one another process made while its clock was ahead, as the order of the ids says which is newer.
      const { newest } = this.log.db.query("SELECT max(id) AS newest FROM pending_changes").get() as { newest: string | null };
      const kept = this.get(this.log.create(actor, "pending_change", data, newId(newest ?? undefined)))!;
      this.settleOlder(actor, kept);
      return kept;
    });
  }

  /** Changes a live row; one already settled stays as it is, but for `mayBecome`, and for how its own send ends, given alone. Writes nothing when nothing differs. */
  update(actor: Actor, id: string, { value, base, theirs, sendingUntil, ...rest }: PendingChangeUpdate): void {
    this.log.transaction(() => {
      const row = this.log.db.query("SELECT * FROM pending_changes WHERE id = ?").get(id) as PendingChangeRow | null;
      const isMarkAlone = [value, base, theirs, ...Object.values(rest)].every((given) => given === undefined);
      if (row === null || !(isMarkAlone || mayBecome(row, rest.state))) return;
      const wanted = { ...rest, ...(value === undefined ? {} : { value: JSON.stringify(value) }), ...(base === undefined ? {} : { base: JSON.stringify(base) }), ...(theirs === undefined ? {} : theirsColumns(theirs)), sending_until: sendingUntil };
      const data = Object.fromEntries(Object.entries(wanted).filter(([column, given]) => given !== undefined && row[column as keyof PendingChangeRow] !== given));
      if (Object.keys(data).length > 0) this.log.update(actor, "pending_change", id, data);
      if (rest.state !== undefined) this.settleOlder(actor, this.get(id)!);
    });
  }

  /** Once a change is kept, or the remote has its value or a newer one, the older ones of its value are replaced by it. */
  private settleOlder(actor: Actor, change: PendingChange): void {
    if (TAKES_THE_PLACE.includes(change.state)) this.replaceOlder(actor, change);
  }

  /** Ends the older live changes of the change's value, or those `isOver` holds for, as replaced by it. Answers them. */
  replaceOlder(actor: Actor, { id, issueId, field }: PendingChange, isOver: (older: PendingChange) => boolean = () => true): PendingChange[] {
    return this.log.transaction(() => {
      const over = this.live(issueId).filter((older) => older.field === field && older.id < id && isOver(older));
      for (const older of over) this.update(actor, older.id, { state: "discarded", why: REPLACED });
      return over;
    });
  }

  get(id: string): PendingChange | null {
    const row = this.log.db.query("SELECT * FROM pending_changes WHERE id = ?").get(id) as PendingChangeRow | null;
    return row === null ? null : toPendingChange(row);
  }

  /** The issue's live changes, oldest first. */
  live(issueId: string): PendingChange[] {
    return (this.log.db.query(`SELECT * FROM pending_changes WHERE issue_id = ? AND ${LIVE_PENDING_CHANGES} ORDER BY id`).all(issueId) as PendingChangeRow[]).map(toPendingChange);
  }

  /** The issue's newest live change of each value, on its way or not. */
  newest(issueId: string): PendingChange[] {
    return newestOf(this.live(issueId));
  }

  /** What is left to be sent or answered, one a value, of the issue or of every one: an edit on its way is not yet, and one whose run was killed waits. */
  outstanding(issueId: string | null, now: number = Date.now()): PendingChange[] {
    const isOnItsWay = (change: PendingChange) => change.state === "sending" && isSending(change, now);
    const left = (issueId === null ? this.allLive() : this.live(issueId)).filter((change) => !isOnItsWay(change));
    return newestOf(left).map((change) => (change.state === "sending" ? { ...change, state: "waiting" } : change));
  }

  /** Every issue's live changes: one repo's after another's, by path, and in each the oldest first. */
  allLive(): PendingChange[] {
    const rows = this.log.db
      .query(
        `SELECT pending_changes.* FROM pending_changes JOIN issues ON issues.id = pending_changes.issue_id LEFT JOIN repos ON repos.id = issues.repo_id
         WHERE pending_changes.${LIVE_PENDING_CHANGES} ORDER BY repos.path, pending_changes.id`,
      )
      .all() as PendingChangeRow[];
    return rows.map(toPendingChange);
  }

  /** Every change of the issue, settled ones too, oldest first. */
  list(issueId: string): PendingChange[] {
    return (this.log.db.query("SELECT * FROM pending_changes WHERE issue_id = ? ORDER BY id").all(issueId) as PendingChangeRow[]).map(toPendingChange);
  }

  /** The remote's value that a conflict of this field last showed the Human under `token`, and the change it was shown for, by the events of the changes; null where none did. */
  shownWith(issueId: string, field: string, token: unknown): { theirs: Theirs; changeId: string } | null {
    for (const { id } of this.list(issueId).filter((change) => change.field === field).reverse()) {
      const shown = this.versions(id).findLast(({ change: { state, theirs } }) => state === "conflict" && theirs !== null && theirs.token === token);
      if (shown !== undefined) return { theirs: shown.change.theirs!, changeId: id };
    }
    return null;
  }

  /** The change as each of its events left it, oldest first: the first as it was typed, the later ones as merges, sends and answers did. */
  versions(id: string): { eventId: string; change: PendingChange }[] {
    let row = { id } as PendingChangeRow;
    return this.log.history(id).map(({ id: eventId, data }) => {
      row = { ...row, ...data };
      return { eventId, change: toPendingChange(row) };
    });
  }

  /** The open issues of which the Human changed or named the state, or changed the body: what may have kept them open. */
  issuesHeldOpen(): string[] {
    const rows = this.log.db
      .query("SELECT DISTINCT issue_id AS id FROM pending_changes JOIN issues ON issues.id = issue_id WHERE field IN ('state', 'body') AND issues.state = 'open'")
      .all() as { id: string }[];
    return rows.map((row) => row.id);
  }

  /** The issues now mirrored from `remote`, as host/owner/name, that have a change to be sent, the oldest change first. */
  issuesWaiting(remote: string): string[] {
    const rows = this.log.db
      .query(
        `SELECT pending_changes.issue_id AS id FROM pending_changes JOIN issues ON issues.id = pending_changes.issue_id JOIN remotes ON remotes.id = issues.remote
         WHERE pending_changes.state IN ('sending', 'waiting') AND remotes.url = ? GROUP BY pending_changes.issue_id ORDER BY min(pending_changes.id)`,
      )
      .all(remote) as { id: string }[];
    return rows.map((row) => row.id);
  }
}
