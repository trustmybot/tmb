// What says that nothing may write a value of an issue on its remote without the token of the value there: one guard per issue and
// value. A send sets it right before it leaves, and a conflict when it is shown. It is about the value on the issue and no change of it,
// so it is no part of a `pending_changes` row, and what becomes of a row never touches it. Like sync_state it is not folded from events:
// it says what tmb does not know of the remote, which no event can. When one is set and goes is the engine's
// (tools/handlers/pending-changes.ts).
import type { EventLog } from "./event-log.ts";
import { LIVE_PENDING_CHANGES } from "./pending-changes.ts";

export type RemoteGuard = {
  /**
   * From when on it is set, by this machine's clock: only a read that began after this ends it. Of a send, when it was over, and while it is
   * under way the time at which it can be no longer; of a conflict, when it was shown.
   */
  setAt: string;
  /** Whether a send set it whose answer did not come yet, so the remote may hold what was sent; false when a conflict was shown since. */
  sent: boolean;
  /** Whether the record has read the issue since, by a read that began after `setAt`. */
  read: boolean;
};

type GuardRow = { set_at: string; sent: number; read: number };

export class RemoteGuardRepository {
  constructor(private readonly log: EventLog) {}

  get(issueId: string, field: string): RemoteGuard | null {
    const row = this.log.db.query("SELECT set_at, sent, read FROM remote_guards WHERE issue_id = ? AND field = ?").get(issueId, field) as GuardRow | null;
    return row === null ? null : { setAt: row.set_at, sent: row.sent === 1, read: row.read === 1 };
  }

  /** Sets the guard, in place of an earlier one. */
  set(issueId: string, field: string, { setAt, sent, read }: RemoteGuard): void {
    this.log.write(() =>
      this.log.db
        .query("INSERT INTO remote_guards (issue_id, field, set_at, sent, read) VALUES (?, ?, ?, ?, ?) ON CONFLICT (issue_id, field) DO UPDATE SET set_at = excluded.set_at, sent = excluded.sent, read = excluded.read")
        .run(issueId, field, setAt, sent ? 1 : 0, read ? 1 : 0),
    );
  }

  /** Takes the guard set at `setAt` away; one another process set in its place stays. */
  remove(issueId: string, field: string, setAt: string): void {
    this.log.write(() => this.log.db.query("DELETE FROM remote_guards WHERE issue_id = ? AND field = ? AND set_at = ?").run(issueId, field, setAt));
  }

  /** The record has read the issue, all but the fields `unread`, by a read that began at `began`: marks each guard whose `setAt` is before it, and ends those that are over. */
  readSince(issueId: string, began: string, ...unread: string[]): void {
    this.log.write(() => {
      this.log.db.query("UPDATE remote_guards SET read = 1 WHERE issue_id = ? AND set_at < ? AND field NOT IN (SELECT value FROM json_each(?))").run(issueId, began, JSON.stringify(unread));
      this.endRead(issueId);
    });
  }

  /** Ends each guard of the issue that has no live change left and that the record has read the issue since. */
  endRead(issueId: string): void {
    this.log.write(() => this.log.db.query(`DELETE FROM remote_guards WHERE issue_id = ? AND read = 1 AND field NOT IN (SELECT field FROM pending_changes WHERE issue_id = ? AND ${LIVE_PENDING_CHANGES})`).run(issueId, issueId));
  }
}
