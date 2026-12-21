// The rows the record mirrors from the remote, and where each poll of the remote stopped
// (trustmybot/tmb#70). The syncer, or a change tmb first wrote to the remote, decides what changed;
// this file only finds rows by the remote's own id and writes through the event log, so the
// remote's changes are events like any other.
// sync_state is the one exception: it is not folded from events, and a poll that finds nothing
// writes nothing but it. Even the remote's time alone, when nothing else of an item changed, is
// kept by an event, so a rebuild from the events gives back every mirrored column.
// Each row names its remote repository by its `remotes` row (trustmybot/tmb#467). Callers pass and
// read the remote as its text, host/owner/name: this file finds or makes the row on a write and
// reads its text back through a join.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";
import { assertCommentParent } from "./issues.ts";
import { tableOf } from "./projections.ts";
import { PROJECT_FOLDER_PATH, repoIdOfPath } from "./repos.ts";
import { ValueError } from "./values.ts";

/** The record kinds that mirror an item on the remote. */
export type MirrorKind = "issue" | "comment" | "milestone" | "pull_request";

/** A mirrored row as stored: its columns by name. */
export type MirroredRow = Record<string, string | number | null> & { id: string };

/** One list of one remote, as the syncer keeps it between polls. */
export type SyncRow = {
  remote: string;
  list: string;
  tag: string | null;
  since: string | null;
  resume: string | null;
  syncedAt: string | null;
  fullPassAt: string | null;
  waitUntil: string | null;
  claimedBy: string | null;
  claimUntil: string | null;
  lastError: string | null;
};

type SyncStateRow = {
  remote: string;
  list: string;
  tag: string | null;
  since: string | null;
  resume: string | null;
  synced_at: string | null;
  full_pass_at: string | null;
  wait_until: string | null;
  claimed_by: string | null;
  claim_until: string | null;
  last_error: string | null;
};

const toSyncRow = (row: SyncStateRow): SyncRow => ({
  remote: row.remote,
  list: row.list,
  tag: row.tag,
  since: row.since,
  resume: row.resume,
  syncedAt: row.synced_at,
  fullPassAt: row.full_pass_at,
  waitUntil: row.wait_until,
  claimedBy: row.claimed_by,
  claimUntil: row.claim_until,
  lastError: row.last_error,
});

/** Who makes a `remotes` row that a sync_state write needs: only the syncer writes sync_state. */
const SYNCER: Actor = { kind: "tmb", source: "syncer" };

/** The SQL that reads rows of `table` with `remote` as the remote's text; the join's column comes last, so it wins over the id. */
const withRemoteText = (table: string): string => `SELECT ${table}.*, remotes.url AS remote FROM ${table} LEFT JOIN remotes ON remotes.id = ${table}.remote`;

/** Where a published issue, or a published note or decision, now lives on the remote: the remote by its text, host/owner/name, the remote's id and its address. */
export type PublishedIssue = { remote: string; remoteId: string; remoteUrl: string };

/** Why a claim on a remote was not given: another poll holds it, or it ran too recently. */
export type ClaimRefusal = { held: "claimed" | "floor" | "wait"; until: string };

export class MirrorRepository {
  constructor(private readonly log: EventLog) {}

  /** The repo row for a path inside the project, `.` for the project folder itself; made on first use. */
  repoId(actor: Actor, path: string): string {
    return repoIdOfPath(this.log, actor, path);
  }

  /**
   * The `remotes` row of the remote repository named by its text, made on first use for the repo
   * at `repoPath`, the project folder's when none is given. A row made for the project folder moves
   * to the repo the syncer polls it for, by one updated event.
   */
  remoteOf(actor: Actor, url: string, repoPath?: string): string {
    return this.log.transaction(() => {
      const row = this.log.db.query("SELECT remotes.id, repos.path FROM remotes JOIN repos ON repos.id = remotes.repo_id WHERE remotes.url = ?").get(url) as
        | { id: string; path: string }
        | null;
      if (row === null) return this.log.create(actor, "remote", { repo_id: repoIdOfPath(this.log, actor, repoPath ?? PROJECT_FOLDER_PATH), url });
      if (repoPath !== undefined && repoPath !== row.path && row.path === PROJECT_FOLDER_PATH) {
        this.log.update(actor, "remote", row.id, { repo_id: repoIdOfPath(this.log, actor, repoPath) });
      }
      return row.id;
    });
  }

  /** The data as stored: a remote named by its text becomes its `remotes` row's id. */
  private withRemoteId(actor: Actor, data: Record<string, unknown>): Record<string, unknown> {
    return typeof data.remote === "string" ? { ...data, remote: this.remoteOf(actor, data.remote) } : data;
  }

  /** The row that mirrors the remote's item with this id, wherever the item now lives; null when none does. */
  findMirrored(kind: MirrorKind, remoteId: string): MirroredRow | null {
    const table = tableOf(kind);
    return this.log.db.query(`${withRemoteText(table)} WHERE ${table}.remote_id = ? ORDER BY ${table}.id LIMIT 1`).get(remoteId) as MirroredRow | null;
  }

  /** The row of a kind with this record id, with its remote columns; null when there is none. */
  rowOf(kind: MirrorKind, id: string): MirroredRow | null {
    const table = tableOf(kind);
    return this.log.db.query(`${withRemoteText(table)} WHERE ${table}.id = ?`).get(id) as MirroredRow | null;
  }

  /** The milestone mirrored from this remote under this title and not gone from it; null when there is none. */
  milestoneTitled(remote: string, title: string): MirroredRow | null {
    return this.log.db
      .query(
        `${withRemoteText("milestones")} WHERE remotes.url = ? AND milestones.title = ? AND milestones.remote_id IS NOT NULL AND milestones.remote_gone_at IS NULL ORDER BY milestones.id LIMIT 1`,
      )
      .get(remote, title) as MirroredRow | null;
  }

  /** The milestone of this repo titled exactly `title`, local, mirrored or gone; null when there is none. */
  milestoneOfRepoTitled(repoId: string, title: string): MirroredRow | null {
    return this.log.db.query(`${withRemoteText("milestones")} WHERE milestones.repo_id = ? AND milestones.title = ?`).get(repoId, title) as MirroredRow | null;
  }

  /**
   * The milestone of this repo titled exactly `title` that has no remote yet, as issue_create and
   * issue_update make one; null when there is none. The syncer adopts it for the remote's milestone
   * of that title, as the one-title-per-repo rule allows no second row.
   */
  localMilestoneTitled(repoId: string, title: string): MirroredRow | null {
    return this.log.db
      .query(`${withRemoteText("milestones")} WHERE milestones.repo_id = ? AND milestones.title = ? AND milestones.remote_id IS NULL ORDER BY milestones.id LIMIT 1`)
      .get(repoId, title) as MirroredRow | null;
  }

  /** The issue the record holds with this number on this remote; null when it holds none. */
  issueIdOn(remote: string, number: number): string | null {
    const row = this.log.db
      .query("SELECT issues.id FROM issues JOIN remotes ON remotes.id = issues.remote WHERE remotes.url = ? AND issues.remote_url LIKE ? ORDER BY issues.id LIMIT 1")
      .get(remote, `%/issues/${number}`) as { id: string } | null;
    return row?.id ?? null;
  }

  /**
   * Every issue the record holds at an address numbered N on any remote, with that address, oldest first.
   * It scans the table: the unique index on remote_url cannot serve a suffix match, an exact lookup per
   * remote would miss an issue transferred to another repo, and the record holds a few hundred issues.
   */
  issuesNumbered(number: number): { id: string; remoteUrl: string }[] {
    return this.log.db.query("SELECT id, remote_url AS remoteUrl FROM issues WHERE remote_url LIKE ? ORDER BY id").all(`%/issues/${number}`) as { id: string; remoteUrl: string }[];
  }

  /** The feature branch or task that opened the pull request at this address, by the row tmb made when it opened it (trustmybot/tmb#405). */
  openerOf(url: string): { featureId: string | null; taskId: string | null } {
    const row = this.log.db.query("SELECT feature_id, task_id FROM pull_requests WHERE url = ?").get(url) as { feature_id: string | null; task_id: string | null } | null;
    return { featureId: row?.feature_id ?? null, taskId: row?.task_id ?? null };
  }

  /** The pull request row at this address, the one tmb made when it opened it included; null when there is none. */
  pullRequestAt(url: string): MirroredRow | null {
    return this.log.db.query(`${withRemoteText("pull_requests")} WHERE pull_requests.url = ?`).get(url) as MirroredRow | null;
  }

  /** The feature branch's current pull request row, the newest linked to it; null when it has none. */
  currentPullRequestOf(featureId: string): MirroredRow | null {
    return this.log.db.query(`${withRemoteText("pull_requests")} WHERE pull_requests.feature_id = ? ORDER BY pull_requests.id DESC LIMIT 1`).get(featureId) as MirroredRow | null;
  }

  /**
   * The open pull requests of tmb's own work: linked to a feature branch not merged, closed or
   * abandoned, or to a task not done or abandoned, and not marked gone, oldest first.
   */
  openPullRequestsOfOpenWork(): { id: string; url: string }[] {
    return this.log.db
      .query(
        `SELECT pull_requests.id, pull_requests.url FROM pull_requests
         LEFT JOIN features ON features.id = pull_requests.feature_id
         LEFT JOIN tasks ON tasks.id = pull_requests.task_id
         WHERE pull_requests.state = 'open' AND pull_requests.remote_gone_at IS NULL
           AND ((features.id IS NOT NULL AND features.state NOT IN ('merged', 'closed', 'abandoned'))
             OR (tasks.id IS NOT NULL AND tasks.state NOT IN ('done', 'abandoned')))
         ORDER BY pull_requests.id`,
      )
      .all() as { id: string; url: string }[];
  }

  /**
   * The pull request the record holds with this number on this remote, the one tmb made when it
   * opened it included; null when it holds none. Found by its address, which the remote's text and
   * the number make, as a pull request never moves to another repository.
   */
  pullRequestIdOn(remote: string, number: number): string | null {
    const row = this.log.db
      .query("SELECT id FROM pull_requests WHERE url IN (?, ?) ORDER BY id LIMIT 1")
      .get(`https://${remote}/pull/${number}`, `http://${remote}/pull/${number}`) as { id: string } | null;
    return row?.id ?? null;
  }

  /** The rows of a kind mirrored from one remote that are not marked gone, with their address. */
  presentMirrored(kind: Exclude<MirrorKind, "comment">, remote: string): { id: string; remoteId: string; url: string | null; state: string }[] {
    const table = tableOf(kind);
    const url = kind === "issue" ? `${table}.remote_url` : kind === "pull_request" ? `${table}.url` : "NULL";
    return this.log.db
      .query(
        `SELECT ${table}.id, ${table}.remote_id AS remoteId, ${url} AS url, ${table}.state FROM ${table} JOIN remotes ON remotes.id = ${table}.remote
         WHERE remotes.url = ? AND ${table}.remote_id IS NOT NULL AND ${table}.remote_gone_at IS NULL ORDER BY ${table}.id`,
      )
      .all(remote) as { id: string; remoteId: string; url: string | null; state: string }[];
  }

  /**
   * Creates a mirrored row; its `remote`, as text, names the `remotes` row found or made for it. A
   * comment is on an issue or on a pull request, exactly one of the two (trustmybot/tmb#411). An issue
   * given no repo names its remote's, as every issue names a repo (trustmybot/tmb#466).
   */
  createMirrored(actor: Actor, kind: MirrorKind, data: Record<string, unknown>): string {
    if (kind === "comment") assertCommentParent(this.log, data);
    return this.log.transaction(() => {
      const row = this.withRemoteId(actor, data);
      if (kind === "issue" && row.repo_id === undefined && typeof row.remote === "string") {
        row.repo_id = (this.log.db.query("SELECT repo_id FROM remotes WHERE id = ?").get(row.remote) as { repo_id: string }).repo_id;
      }
      return this.log.create(actor, kind, row);
    });
  }

  /**
   * Records a change the remote holds on a mirrored row: one the syncer read, or one tmb wrote to
   * the remote first. A local row, or a note or a decision, never changes this way, except the
   * pull request row tmb made when it opened one, and a milestone issue_create or issue_update made
   * with the remote's title: the syncer's first read of it gives its remote id.
   */
  updateMirrored(actor: Actor, kind: MirrorKind, id: string, data: Record<string, unknown>): void {
    const row = this.rowOf(kind, id);
    if (row === null) throw new Error(`no ${kind} ${id}`);
    const adopted = (kind === "pull_request" || kind === "milestone") && typeof data.remote_id === "string";
    if (row.remote_id === null && !adopted) throw new Error(`the ${kind} ${id} is local: the syncer never changes it`);
    if (kind === "comment" && row.kind !== "comment") throw new Error(`the ${row.kind} ${id} is local: only a comment follows the remote`);
    this.log.transaction(() => this.log.update(actor, kind, id, this.withRemoteId(actor, data)));
  }

  /**
   * Keeps the remote's newer time on a mirrored row whose columns otherwise already say what the
   * remote says, so the next poll does not take it for changed and ask for its details again. It is
   * one updated event carrying only `remote_updated_at`, so a rebuild from the events gives the time
   * back; a local row, with no remote id, is left as it is.
   */
  keepRemoteTime(actor: Actor, kind: MirrorKind, id: string, at: string): void {
    this.log.transaction(() => {
      const row = this.rowOf(kind, id);
      if (row === null || row.remote_id === null || row.remote_updated_at === at) return;
      this.log.update(actor, kind, id, { remote_updated_at: at });
    });
  }

  /**
   * Records that a local issue was published (trustmybot/tmb#409): fills its remote, remote id and
   * address once, by one updated event, and from then on the syncer follows it. Refused for an issue
   * that has a remote id already, and for an address or id another issue holds.
   */
  publishIssue(actor: Actor, id: string, published: PublishedIssue): void {
    for (const [what, value] of Object.entries(published)) {
      if (typeof value !== "string" || value.trim() === "") throw new ValueError(`a published issue's ${what} must be a non-blank text, got ${JSON.stringify(value)}`);
    }
    this.log.transaction(() => {
      const row = this.rowOf("issue", id);
      if (row === null) throw new ValueError(`no issue ${id} in the record`);
      if (row.remote_id !== null) throw new ValueError(`issue ${id} is published already, as ${row.remote_url ?? row.remote_id}: an issue is published once`);
      const holder = this.log.db
        .query("SELECT issues.id FROM issues LEFT JOIN remotes ON remotes.id = issues.remote WHERE issues.remote_url = ? OR (remotes.url = ? AND issues.remote_id = ?) LIMIT 1")
        .get(published.remoteUrl, published.remote, published.remoteId) as { id: string } | null;
      if (holder !== null) throw new ValueError(`issue ${holder.id} holds ${published.remoteUrl} already, so issue ${id} cannot be published as it`);
      this.log.update(actor, "issue", id, { remote: this.remoteOf(actor, published.remote), remote_id: published.remoteId, remote_url: published.remoteUrl });
    });
  }

  /**
   * Records that the Human published a note or a decision as a comment on its issue
   * (trustmybot/tmb#409): fills its remote and remote id once, by one updated event that also keeps
   * the comment's address. Its kind stays, so the syncer finds the comment by its id and leaves the
   * record's text as it is. Refused for a comment that has a remote id already, and for an id or
   * address another comment holds.
   */
  publishComment(actor: Actor, id: string, published: PublishedIssue): void {
    for (const [what, value] of Object.entries(published)) {
      if (typeof value !== "string" || value.trim() === "") throw new ValueError(`a published comment's ${what} must be a non-blank text, got ${JSON.stringify(value)}`);
    }
    this.log.transaction(() => {
      const row = this.rowOf("comment", id);
      if (row === null) throw new ValueError(`no comment ${id} in the record`);
      if (row.remote_id !== null) throw new ValueError(`the ${row.kind} ${id} is published already, as ${this.commentUrl(id) ?? row.remote_id}: it is published once`);
      const holder = this.log.db
        .query(
          `SELECT comments.id FROM comments LEFT JOIN remotes ON remotes.id = comments.remote WHERE remotes.url = ? AND comments.remote_id = ?
           UNION SELECT record_id AS id FROM events WHERE record_kind IN ('comment', 'discussion') AND json_extract(data, '$.remote_url') = ? LIMIT 1`,
        )
        .get(published.remote, published.remoteId, published.remoteUrl) as { id: string } | null;
      if (holder !== null) throw new ValueError(`comment ${holder.id} holds ${published.remoteUrl} already, so ${row.kind} ${id} cannot be published as it`);
      // The table has no column for a comment's address: it stays in this event's data.
      this.log.update(actor, "comment", id, { remote: this.remoteOf(actor, published.remote), remote_id: published.remoteId, remote_url: published.remoteUrl });
    });
  }

  /** The address of a note or a decision the Human published, kept in its publish event; null when it was never published. */
  commentUrl(id: string): string | null {
    const row = this.log.db
      .query("SELECT json_extract(data, '$.remote_url') AS url FROM events WHERE record_kind IN ('comment', 'discussion') AND record_id = ? AND json_extract(data, '$.remote_url') IS NOT NULL ORDER BY id DESC LIMIT 1")
      .get(id) as { url: string } | null;
    return row?.url ?? null;
  }

  // --- sync_state -------------------------------------------------------------------------

  syncRows(remote?: string): SyncRow[] {
    const rows = (
      remote === undefined
        ? this.log.db.query(`${withRemoteText("sync_state")} ORDER BY remotes.url, sync_state.list`).all()
        : this.log.db.query(`${withRemoteText("sync_state")} WHERE remotes.url = ? ORDER BY sync_state.list`).all(remote)
    ) as SyncStateRow[];
    return rows.map(toSyncRow);
  }

  /** Writes one list's row as given, outside the events: a poll that finds nothing writes only this, once its remote has its row. */
  putSyncRow(row: SyncRow): void {
    const remoteId = this.remoteOf(SYNCER, row.remote);
    this.log.db
      .query(
        `INSERT INTO sync_state (remote, list, tag, since, resume, synced_at, full_pass_at, wait_until, claimed_by, claim_until, last_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (remote, list) DO UPDATE SET tag = excluded.tag, since = excluded.since, resume = excluded.resume,
           synced_at = excluded.synced_at, full_pass_at = excluded.full_pass_at, wait_until = excluded.wait_until,
           claimed_by = excluded.claimed_by, claim_until = excluded.claim_until, last_error = excluded.last_error`,
      )
      .run(remoteId, row.list, row.tag, row.since, row.resume, row.syncedAt, row.fullPassAt, row.waitUntil, row.claimedBy, row.claimUntil, row.lastError);
  }

  /**
   * Takes the short claim on a remote's lists for `by` until `until`, in one transaction, so two
   * sessions never poll one remote at once. A claim left by a poll that died runs out by itself.
   * After a poll, the claim's end stays as the floor: no triggered poll before it, and a forced one
   * waits only for a live claim. The remote's own wait on one of `lists` is never skipped; a wait
   * kept on another row, such as the batched ask's, holds back only what that row is for.
   */
  claim(remote: string, lists: readonly string[], by: string, until: string, now: string, force: boolean): ClaimRefusal | null {
    return this.log.transaction(() => {
      const rows = new Map(this.syncRows(remote).map((row) => [row.list, row]));
      for (const row of rows.values()) {
        // A row that is not one of `lists`, such as the session listener's, holds no claim on them.
        if (!lists.includes(row.list)) continue;
        if (row.waitUntil !== null && row.waitUntil > now) return { held: "wait", until: row.waitUntil };
        if (row.claimUntil !== null && row.claimUntil > now) {
          if (row.claimedBy !== null) return { held: "claimed", until: row.claimUntil };
          if (!force) return { held: "floor", until: row.claimUntil };
        }
      }
      for (const list of lists) {
        const row = rows.get(list) ?? emptySyncRow(remote, list);
        this.putSyncRow({ ...row, claimedBy: by, claimUntil: until });
      }
      return null;
    });
  }

  /**
   * Gives back the claims `by` still holds, for a poll given up before it ended: with no claim and
   * no floor left from it, the next trigger polls at once.
   */
  releaseClaims(by: string): void {
    this.log.write(() => this.log.db.query("UPDATE sync_state SET claimed_by = NULL, claim_until = NULL WHERE claimed_by = ?").run(by));
  }
}

export function emptySyncRow(remote: string, list: string): SyncRow {
  return { remote, list, tag: null, since: null, resume: null, syncedAt: null, fullPassAt: null, waitUntil: null, claimedBy: null, claimUntil: null, lastError: null };
}
