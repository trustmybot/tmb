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
import { type Actor, SYNCER } from "./actor.ts";
import type { AttributionColumns } from "./attribution.ts";
import type { EventLog } from "./event-log.ts";
import { assertCommentParent } from "./issues.ts";
import { tableOf } from "./projections.ts";
import { LinkEvidence, type TaskLinkCandidate } from "./pull-request-links.ts";
import { ownPullRequest } from "./pull-requests.ts";
import { PROJECT_FOLDER_PATH, repoIdOfPath } from "./repos.ts";
import { ValueError } from "./values.ts";

/**
 * Who wrote an issue, for a query of `issues`: `author`, else the account its first event names, as a row from before version 52 holds
 * none; and `ours`, one made in the record, which an older tmb then published by the project's account and named no author of.
 */
const ISSUE_WRITER = `coalesce(issues.remote_author, (SELECT events.actor_remote FROM events WHERE events.record_id = issues.id AND events.type = 'created' LIMIT 1)) AS author,
  EXISTS (SELECT 1 FROM events WHERE events.record_id = issues.id AND events.type = 'created' AND events.actor_source IS NOT 'syncer') AS ours`;

/** The record kinds that mirror an item on the remote. */
export type MirrorKind = "issue" | "comment" | "milestone" | "pull_request";

/** A mirrored row as stored: its columns by name. */
export type MirroredRow = Record<string, string | number | null> & { id: string };

/** A pull request as the rule that links by evidence reads it, the remote account that opened it, whether it is tmb's own work (`ours` is 1), and whether its commit list was read (`commits_cut` is null until then). */
export type HeldPullRequest = TaskLinkCandidate & { url: string; author: string | null; ours: number; commits_cut: number | null };
const HELD_PULL_REQUEST = `SELECT id, url, author, ${ownPullRequest()} AS ours, repo_id, feature_id, task_id, link_source, head_commit, head_branch, head_remote, base_branch, commits_cut,
  coalesce(remote_created_at, created_at) AS opened_at, CASE WHEN state = 'open' THEN NULL ELSE coalesce(remote_merged_at, remote_closed_at) END AS ended_at FROM pull_requests`;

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

/** The SQL that reads rows of `table` with `remote` as the remote's text; the join's column comes last, so it wins over the id. */
const withRemoteText = (table: string): string => `SELECT ${table}.*, remotes.url AS remote FROM ${table} LEFT JOIN remotes ON remotes.id = ${table}.remote`;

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

  /**
   * Whether an event names a status of the issue since the one that mirrored it. Where none does, as of an issue an older tmb published, the
   * status it holds is the record's own from before, which the remote named at most as the same one.
   */
  isStatusMirrored(id: string): boolean {
    return (
      this.log.db
        .query(
          `SELECT 1 FROM events WHERE record_id = ?1 AND json_extract(data, '$.status') IS NOT NULL
             AND id >= (SELECT min(id) FROM events WHERE record_id = ?1 AND json_extract(data, '$.remote_id') IS NOT NULL) LIMIT 1`,
        )
        .get(id) !== null
    );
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
   * The milestone of this repo titled exactly `title` that has no remote yet, as issue_create,
   * issue_update and the dashboard make one; null when there is none. The syncer adopts it for the
   * remote's milestone of that title, as the one-title-per-repo rule allows no second row.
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

  /** The pull request row at this address, one an older tmb made when it opened it included; null when there is none. */
  pullRequestAt(url: string): MirroredRow | null {
    return this.log.db.query(`${withRemoteText("pull_requests")} WHERE pull_requests.url = ?`).get(url) as MirroredRow | null;
  }

  /** Whether the pull request with this record id is tmb's own work, whoever its author is; false for one the record does not hold. */
  isOwnPullRequest(id: string): boolean {
    return this.log.db.query(`SELECT 1 FROM pull_requests WHERE id = ? AND ${ownPullRequest()}`).get(id) !== null;
  }

  /** The feature branch's current pull request row, the newest tmb linked to it; null when it has none. */
  currentPullRequestOf(featureId: string): MirroredRow | null {
    return this.log.db.query(`${withRemoteText("pull_requests")} WHERE pull_requests.feature_id = ? AND pull_requests.link_source = 'tmb' ORDER BY pull_requests.id DESC LIMIT 1`).get(featureId) as MirroredRow | null;
  }

  /**
   * The open pull requests of tmb's own work: linked by tmb, not by evidence, to a feature branch not merged, closed or
   * abandoned, or to a task not done or abandoned, and not marked gone, oldest first.
   */
  openPullRequestsOfOpenWork(): { id: string; url: string }[] {
    return this.log.db
      .query(
        `SELECT pull_requests.id, pull_requests.url FROM pull_requests
         LEFT JOIN features ON features.id = pull_requests.feature_id
         LEFT JOIN tasks ON tasks.id = pull_requests.task_id
         WHERE pull_requests.state = 'open' AND pull_requests.remote_gone_at IS NULL AND pull_requests.link_source = 'tmb'
           AND ((features.id IS NOT NULL AND features.state NOT IN ('merged', 'closed', 'abandoned'))
             OR (tasks.id IS NOT NULL AND tasks.state NOT IN ('done', 'abandoned')))
         ORDER BY pull_requests.id`,
      )
      .all() as { id: string; url: string }[];
  }

  /**
   * The pull request the record holds with this number on this remote, one an older tmb made when it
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

  /** The issues mirrored from one remote whose `fields` hold a value of the issue field of that name, with it and their priority. */
  issuesWithField(remote: string, field: string): { id: string; priority: string | null; held: string }[] {
    return this.log.db
      .query(
        `SELECT issues.id, issues.priority, kept.value AS held FROM issues JOIN remotes ON remotes.id = issues.remote, json_each(issues.fields) AS kept
         WHERE remotes.url = ? AND issues.remote_id IS NOT NULL AND kept.key = ? AND kept.type = 'text' ORDER BY issues.id`,
      )
      .all(remote, field) as { id: string; priority: string | null; held: string }[];
  }

  /** The remote ids of the pull requests tmb linked to a feature branch or a task on one remote, not gone from it, the newest opened first. */
  pullRequestsTmbOpened(remote: string): string[] {
    const rows = this.log.db
      .query(
        `SELECT pull_requests.remote_id AS remoteId FROM pull_requests JOIN remotes ON remotes.id = pull_requests.remote
         WHERE remotes.url = ? AND pull_requests.remote_id IS NOT NULL AND pull_requests.remote_gone_at IS NULL
           AND pull_requests.link_source = 'tmb'
         ORDER BY julianday(coalesce(pull_requests.remote_created_at, pull_requests.created_at)) DESC, pull_requests.id DESC`,
      )
      .all(remote) as { remoteId: string }[];
    return rows.map((row) => row.remoteId);
  }

  /** The remote ids of the open pull requests on one remote, whoever opened them, whose checks are not known to have all passed, the oldest first. */
  openPullRequestsNotPassed(remote: string): string[] {
    const rows = this.log.db
      .query(
        `SELECT pull_requests.remote_id AS remoteId FROM pull_requests JOIN remotes ON remotes.id = pull_requests.remote
         WHERE remotes.url = ? AND pull_requests.remote_id IS NOT NULL AND pull_requests.remote_gone_at IS NULL
           AND pull_requests.state = 'open' AND pull_requests.checks IS NOT 'success' ORDER BY pull_requests.id`,
      )
      .all(remote) as { remoteId: string }[];
    return rows.map((row) => row.remoteId);
  }

  /** The remote ids of the other open pull requests on one remote, whose checks all passed: first those after the record id `after`, then the rest, each the oldest first. */
  openPullRequestsPassed(remote: string, after = ""): string[] {
    const rows = this.log.db
      .query(
        `SELECT pull_requests.remote_id AS remoteId FROM pull_requests JOIN remotes ON remotes.id = pull_requests.remote
         WHERE remotes.url = ? AND pull_requests.remote_id IS NOT NULL AND pull_requests.remote_gone_at IS NULL
           AND pull_requests.state = 'open' AND pull_requests.checks = 'success' ORDER BY pull_requests.id <= ?, pull_requests.id`,
      )
      .all(remote, after) as { remoteId: string }[];
    return rows.map((row) => row.remoteId);
  }

  /**
   * The issues and pull requests of one repo, not gone from their remote, whose fields that only the syncer's
   * batched ask gives were never read, the newest pull requests first and then the newest issues, each with who
   * wrote it (`ISSUE_WRITER`); `ours` is also a pull request of tmb's own work. Every GitHub answers a pull
   * request's commit count and commit list; an older GitHub Enterprise Server gives no pin, so there an issue asked for stays here.
   */
  detailsUnread(repoId: string): { kind: "issue" | "pull_request"; remoteId: string; author: string | null; ours: boolean }[] {
    const unread = (kind: "issue" | "pull_request", columns: string, neverRead: string) =>
      (
        this.log.db
          .query(`SELECT remote_id AS remoteId, ${columns} FROM ${tableOf(kind)} WHERE repo_id = ? AND remote_id IS NOT NULL AND remote_gone_at IS NULL AND ${neverRead} ORDER BY id DESC`)
          .all(repoId) as { remoteId: string; author: string | null; ours: number }[]
      ).map((row) => ({ ...row, kind, ours: row.ours === 1 }));
    return [
      ...unread("pull_request", `author, ${ownPullRequest()} AS ours`, "(commit_count IS NULL OR commits_cut IS NULL)"),
      ...unread("issue", ISSUE_WRITER, "pinned IS NULL"),
    ];
  }

  /**
   * The issues and pull requests of one repo, not gone from their remote, held from before the record kept what a list
   * gives of them (version 52), as `detailsUnread` gives its items. What marks such a row is a column every fold since
   * writes and that it holds nothing in. A pull request: `locked`, to which a fold and this kind's fill write a boolean. Its
   * title and branches do not mark it, as the version 52 step copied them from its events, nor does its text, which stays
   * NULL when the description is empty; and when the remote says it was opened marks no further row, as it was kept before
   * version 52 and a fold writes it with the lock. One of tmb's own work with no author is such a row too: the fold left it
   * out until it stopped being the mark of that work. An issue: its lock and its author's role, or when the remote says it was
   * opened.
   */
  listFieldsLacking(repoId: string): ReturnType<MirrorRepository["detailsUnread"]> {
    const lacking = (kind: "issue" | "pull_request", who: string, neverStored: string) => {
      const table = tableOf(kind);
      const rows = this.log.db
        .query(`SELECT remote_id AS remoteId, ${who} FROM ${table} WHERE repo_id = ? AND remote_id IS NOT NULL AND remote_gone_at IS NULL AND (${neverStored}) ORDER BY id DESC`)
        .all(repoId) as { remoteId: string; author: string | null; ours: number }[];
      return rows.map((row) => ({ ...row, kind, ours: row.ours === 1 }));
    };
    return [
      ...lacking("pull_request", `author, ${ownPullRequest()} AS ours`, "locked IS NULL OR (author IS NULL AND link_source IS 'tmb')"),
      ...lacking("issue", ISSUE_WRITER, "(author_association IS NULL AND locked IS NULL) OR remote_created_at IS NULL"),
    ];
  }

  /**
   * The issues and pull requests of one repo, not gone from their remote, that hold an event the syncer wrote with no
   * remote account and that sets one of `columns`, as `detailsUnread` gives its items.
   */
  changesUnnamed(repoId: string, columns: readonly string[]): ReturnType<MirrorRepository["detailsUnread"]> {
    const unnamed = (kind: "issue" | "pull_request", who: string) => {
      const table = tableOf(kind);
      const rows = this.log.db
        .query(
          `SELECT remote_id AS remoteId, ${who} FROM ${table} WHERE repo_id = ? AND remote_id IS NOT NULL AND remote_gone_at IS NULL AND EXISTS (
             SELECT 1 FROM events WHERE events.record_id = ${table}.id AND events.type = 'updated' AND events.actor_source = 'syncer' AND events.actor_remote IS NULL
               AND EXISTS (SELECT 1 FROM json_each(events.data) WHERE key IN (SELECT value FROM json_each(?)))) ORDER BY id DESC`,
        )
        .all(repoId, JSON.stringify(columns)) as { remoteId: string; author: string | null; ours: number }[];
      return rows.map((row) => ({ ...row, kind, ours: row.ours === 1 }));
    };
    return [...unnamed("pull_request", `author, ${ownPullRequest()} AS ours`), ...unnamed("issue", ISSUE_WRITER)];
  }

  /** The pull requests of one repo not gone from their remote, linked or not, oldest first. */
  heldPullRequests(repoId: string): HeldPullRequest[] {
    return this.log.db.query(`${HELD_PULL_REQUEST} WHERE repo_id = ? AND remote_id IS NOT NULL AND remote_gone_at IS NULL ORDER BY id`).all(repoId) as HeldPullRequest[];
  }

  /** The pull request with this remote id, as the link rule reads it; null when the record holds none. */
  heldPullRequest(remoteId: string): HeldPullRequest | null {
    return this.log.db.query(`${HELD_PULL_REQUEST} WHERE remote_id = ? ORDER BY id LIMIT 1`).get(remoteId) as HeldPullRequest | null;
  }

  /** What the record holds now to link a pull request by; one is read for all the pull requests judged together. */
  linkEvidence(): LinkEvidence {
    return new LinkEvidence(this.log);
  }

  /** The pull requests the record holds with this number, on any remote, oldest first. */
  pullRequestsNumbered(number: number): string[] {
    return (this.log.db.query("SELECT id FROM pull_requests WHERE url LIKE ? ORDER BY id").all(`%/pull/${number}`) as { id: string }[]).map((row) => row.id);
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
   * pull request row an older tmb made when it opened one, and a local milestone
   * with the remote's title: the syncer's first read of it gives its remote id. So does a local
   * issue, note or decision tmb is posting, once what that made on the remote is known.
   */
  updateMirrored(actor: Actor, kind: MirrorKind, id: string, data: Record<string, unknown>): void {
    const row = this.rowOf(kind, id);
    if (row === null) throw new Error(`no ${kind} ${id}`);
    const adopted = typeof data.remote_id === "string" && (kind === "pull_request" || kind === "milestone" || this.isBeingPosted(kind, id));
    if (row.remote_id === null && !adopted) throw new Error(`the ${kind} ${id} is local: the syncer never changes it`);
    if (kind === "comment" && row.kind !== "comment" && row.remote_id !== null) throw new Error(`the ${row.kind} ${id} is local: only a comment follows the remote`);
    this.log.transaction(() => this.log.update(actor, kind, id, this.withRemoteId(actor, data)));
  }

  /**
   * Takes an edit made on the remote of a text of the user's into its row, once it is known that they made it: the one change of a note's
   * or a decision's text that comes from its comment on the remote.
   */
  takeEditedText(actor: Actor, kind: "issue" | "comment", id: string, data: { title: string } | ({ body: string } & AttributionColumns), at: string | null): void {
    const row = this.rowOf(kind, id);
    if (row === null || row.remote_id === null) throw new Error(`no ${kind} ${id} on a remote`);
    // An issue's time is the one its last whole read kept: a later one here would hide from the next read what else changed.
    const isLater = kind === "comment" && at !== null && !(typeof row.remote_updated_at === "string" && row.remote_updated_at > at);
    const time = isLater ? at : row.remote_updated_at;
    this.log.transaction(() => this.log.update(actor, kind, id, { ...data, ...(kind === "comment" && at !== null ? { updated_at: at } : {}), ...(time === null ? {} : { remote_updated_at: time }) }));
  }

  private isBeingPosted(kind: "issue" | "comment", id: string): boolean {
    return this.log.db.query(`SELECT 1 FROM pending_posts WHERE ${kind}_id = ? AND state = 'sending' AND sent IS NOT NULL`).get(id) !== null;
  }

  /** Names, as tmb's syncer, the remote account that made each of these earlier events of a row, by the event's id. */
  nameAccounts(kind: MirrorKind, id: string, accounts: Readonly<Record<string, string>>): void {
    this.log.nameAccounts(SYNCER, kind, id, accounts);
  }

  /**
   * Renames a milestone, local or mirrored, whose title the remote's milestone is about to take. It
   * is the one change the syncer makes to a row that stays local, and it writes the title alone.
   */
  retitleMilestone(actor: Actor, id: string, title: string): void {
    this.log.transaction(() => this.log.update(actor, "milestone", id, { title }));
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
}

export function emptySyncRow(remote: string, list: string): SyncRow {
  return { remote, list, tag: null, since: null, resume: null, syncedAt: null, fullPassAt: null, waitUntil: null, claimedBy: null, claimUntil: null, lastError: null };
}
