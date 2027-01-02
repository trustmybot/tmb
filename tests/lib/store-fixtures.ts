// The setup the store-*.test.ts files share: a fresh database file per test, the actors they write as, and ways to look at the tables.
import { afterEach, beforeEach, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventLog } from "../../src/engine/record/event-log.ts";
import { type Actor, type Store, openStore } from "../../src/engine/record/index.ts";
import { entryData } from "../../src/engine/record/packed-entries.ts";
import { type StoredEvent, applyEvent } from "../../src/engine/record/projections.ts";
import { PROJECTION_TABLES } from "../../src/engine/record/schema.ts";
import { copyEmptyRecord } from "./record.ts";

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "host-b" };

export let dir: string;
export let dbPath: string;

/**
 * Gives each test of the calling file its own folder and database path. Bun runs every file in one process,
 * so each file calls this once; `closeStore` closes the file's own store before its folder goes.
 */
export function useStoreFixture(closeStore: () => void): void {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "tmb-store-"));
    dbPath = path.join(dir, "tmb.db");
  });

  afterEach(() => {
    closeStore();
    rmSync(dir, { recursive: true, force: true });
  });
}

/** Opens the test's database, a copy of the empty record when it has none yet, throwing its error when it cannot. */
export function openTestStore(): Store {
  copyEmptyRecord(dbPath);
  const result = openStore(dbPath, { create: true });
  if (!result.ok) throw result.error;
  return result.store;
}

/**
 * Writes what an older tmb wrote when the Human published a local issue, or a note or a decision:
 * one updated event that fills its remote, remote id and address. Nothing writes it any more, and a
 * record that holds it stays readable.
 */
export function publishedByOlderTmb(store: Store, kind: "issue" | "comment", id: string, at: { remote: string; remoteId: string; remoteUrl: string }, file = dbPath): void {
  const remote = store.mirror.remoteOf(HUMAN, at.remote);
  const db = new Database(file);
  try {
    new EventLog(db).update(HUMAN, kind, id, { remote, remote_id: at.remoteId, remote_url: at.remoteUrl });
  } finally {
    db.close();
  }
}

/** A second connection to the same file, for looking at the tables the store keeps. */
export function peek<T>(read: (db: Database) => T): T {
  const db = new Database(dbPath, { readonly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/** Runs `sql` on the test's database file outside the store, as another build of tmb or an older one could have left it. */
export function raw(sql: string): void {
  const db = new Database(dbPath);
  try {
    db.run(sql);
  } finally {
    db.close();
  }
}

/** A WHERE condition that leaves out the events the upgrades to versions 43 and 49 write to give a local issue its status and that status's category, which an older record never held. */
export const NOT_STATUS_UPGRADE =
  "NOT (record_kind = 'issue' AND type = 'updated' AND actor_source = 'upgrade' AND coalesce(json_type(data, '$.status'), json_type(data, '$.status_category')) IS NOT NULL AND (SELECT count(*) FROM json_each(data)) = 1)";
/** A WHERE condition that leaves out the events the upgrade to version 46 writes to say where a run's effort came from, or to fill it. */
const NOT_EFFORT_UPGRADE = "NOT (record_kind = 'run' AND type = 'updated' AND actor_source = 'upgrade' AND json_type(data, '$.effort_source') IS NOT NULL)";
/** A WHERE condition that leaves out the events the upgrade to version 53 writes to say how a pull request's link was made. */
const NOT_LINK_SOURCE_UPGRADE = "NOT (record_kind = 'pull_request' AND type = 'updated' AND actor_source = 'upgrade' AND json_type(data, '$.link_source') IS NOT NULL)";
/** A WHERE condition that leaves out the events the upgrade to version 58 writes to make a row of each login the record's rows name. */
const NOT_ACCOUNT_UPGRADE = "NOT (record_kind = 'account' AND actor_source = 'upgrade')";
/** A WHERE condition that leaves out the events the upgrade to version 79 writes to make the conversations and to link the sessions to them. */
const NOT_CONVERSATION_UPGRADE = "NOT (actor_source IS 'upgrade' AND (record_kind = 'conversation' OR (record_kind = 'session' AND json_type(data, '$.conversation_id') IS NOT NULL)))";
/** Every event but those the five conditions above leave out. */
export const EVENTS_SQL = `SELECT * FROM events WHERE ${NOT_STATUS_UPGRADE} AND ${NOT_EFFORT_UPGRADE} AND ${NOT_LINK_SOURCE_UPGRADE} AND ${NOT_ACCOUNT_UPGRADE} AND ${NOT_CONVERSATION_UPGRADE} ORDER BY id`;

/** The events `sql` selects, each with every value it holds in `data` and no `packed`: what an upgrade from before version 83 leaves as it was. */
export function storedEvents(db: Database, sql: string = EVENTS_SQL): unknown[] {
  return (db.query(sql).all() as (Parameters<typeof entryData>[0] & Record<string, unknown>)[]).map(({ packed = null, ...event }) => ({ ...event, data: JSON.stringify(entryData({ ...event, packed })) }));
}

/** Every event, as `storedEvents` gives it. */
export const allStoredEvents = (db: Database): unknown[] => storedEvents(db, "SELECT * FROM events ORDER BY id");

/** The columns version 51 adds to issues, comments and pull requests, as it leaves a row it did not read. */
export const UNREAD_ATTRIBUTION = { decided_by: null, agent_family: null };
/** What the upgrade to version 46 gives an ended run that had no effort, in a record that never set a role's. */
export const BACKFILLED_EFFORT = { effort: "medium", effort_source: "backfilled" };

export function snapshot(db: Database): Record<string, unknown[]> {
  const tables: Record<string, unknown[]> = {};
  for (const table of PROJECTION_TABLES) {
    // A record turned back into an older version has no table a later one adds.
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== null) tables[table] = db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all();
  }
  // An upgrade from before version 43 sets each local issue's status, and so its category, from its tasks as they are then, which a
  // record built at the current version need not equal; store-issue-status-upgrade.test.ts compares it.
  for (const row of tables.issues as Record<string, unknown>[]) {
    delete row.status;
    delete row.status_category;
  }
  tables.search = db.query("SELECT * FROM search ORDER BY record_id").all();
  return tables;
}

/** A session's row without what the upgrade to version 79 changes: the columns that moved to its conversation, its link and when it last changed. */
export function besidesConversation(row: unknown): Record<string, unknown> {
  const { conversation_id: _, areas: __, name: ___, name_source: ____, host_name: _____, continues_id: ______, updated_at: _______, apart: ________, ...rest } = row as Record<string, unknown>;
  return rest;
}

/** Fills the `cost` and `amount` of the runs and sessions of a record from before version 81 from their events, as the fold of its time did. */
export function storeUsageOfEvents(db: Database): void {
  const held = db.query("SELECT record_kind, record_id, data FROM events WHERE record_kind IN ('run', 'session') ORDER BY id").all() as { record_kind: string; record_id: string; data: string }[];
  for (const { record_kind: kind, record_id: id, data } of held) {
    for (const [key, value] of Object.entries(JSON.parse(data) as object)) if (key === "cost" || key === "amount") db.query(`UPDATE ${kind}s SET ${key} = ? WHERE id = ?`).run(value === null ? null : JSON.stringify(value), id);
  }
}

/** A run's or a session's row from before version 81 without the columns that step drops: a session alone loses who made it and when it last changed. */
export function besidesUsage(row: unknown): Record<string, unknown> {
  const { cost: _cost, amount: _amount, extension_id: _extension, ...run } = row as Record<string, unknown>;
  if (!("host_session_id" in run)) return run;
  const { created_by: _createdBy, updated_at: _updatedAt, ...session } = run;
  return session;
}

/** A snapshot without the conversations and what the upgrade to version 79 changes of a session, which an upgraded record and an older or a fresh one do not share; store-conversations-upgrade.test.ts compares them. */
export function besidesConversations({ conversations: _, ...tables }: Record<string, unknown[]>): Record<string, unknown[]> {
  return { ...tables, sessions: tables.sessions!.map(besidesConversation) };
}

const V31_TASK_STATES: Record<string, string> = { open: "in_progress", closed: "done", ready: "approved", dropped: "abandoned" };
const V31_FEATURE_STATES: Record<string, string> = { ready: "approved", dropped: "abandoned" };

/** A task or feature row from before version 31 as the upgrade leaves it: the adopted state name, and `drop_reason` as `abandon_reason`. */
export function atV31(kind: "task" | "feature", row: Record<string, unknown>): Record<string, unknown> {
  const states = kind === "task" ? V31_TASK_STATES : V31_FEATURE_STATES;
  const { drop_reason: dropReason, ...rest } = row;
  const upgraded: Record<string, unknown> = { ...rest, state: states[row.state as string] ?? row.state };
  if ("drop_reason" in row) upgraded.abandon_reason = dropReason;
  return upgraded;
}

/** Runs `rewrite` with the events table's triggers, which refuse an UPDATE, lifted, and puts them back after it. */
function rewritingEvents(db: Database, rewrite: () => void): void {
  const triggers = db.query("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'").all() as { name: string; sql: string }[];
  for (const trigger of triggers) db.run(`DROP TRIGGER ${trigger.name}`);
  rewrite();
  for (const trigger of triggers) db.run(trigger.sql);
}

/** Turns a current database back into what version 73 stored: no edit on the remote was noted, in rows or in events. The caller sets the user_version. */
export function downgradeRemoteEditsToV73(db: Database): void {
  downgradeFailedCheckPlacesToV74(db);
  db.run("DROP TABLE remote_edits");
  rewritingEvents(db, () => db.run("DELETE FROM events WHERE record_kind = 'remote_edit'"));
}

function addOldSessionColumns(db: Database): void {
  for (const column of ["created_by", "updated_at"]) db.run(`ALTER TABLE sessions ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
}

/** Lets today's tmb open a session in a record older schema steps built: the two columns version 81 drops are then empty unless given. */
export function takeTodaysSessions(db: Database): void {
  for (const column of ["created_by", "updated_at"]) db.run(`ALTER TABLE sessions DROP COLUMN ${column}`);
  addOldSessionColumns(db);
}

/** Turns a current database back into what version 85 stored: no report of a request. The caller sets the user_version. */
export function downgradeRequestReportsToV85(db: Database): void {
  db.run("DROP TABLE request_reports");
}

/** Turns a current database, whose decisions have no link, back into what version 84 stored. The caller sets the user_version. */
export function downgradeDecisionLinksToV84(db: Database): void {
  downgradeRequestReportsToV85(db);
  db.run("DROP TABLE decision_links");
}

/** Turns a current database back into what version 83 stored: the full-text index holds its own copy of each text. The caller sets the user_version. */
export function downgradeSearchIndexToV83(db: Database): void {
  downgradeDecisionLinksToV84(db);
  db.run("CREATE TEMP TABLE held AS SELECT entry, record_kind, record_id, issue_id, title, body FROM search_texts");
  db.run(`
DROP TABLE search;
DROP VIEW search_texts;
DROP TABLE search_entries;
CREATE VIRTUAL TABLE search USING fts5(
  record_kind UNINDEXED,
  record_id UNINDEXED,
  issue_id UNINDEXED,
  title,
  body,
  tokenize = 'porter unicode61 remove_diacritics 2'
);
INSERT INTO search (rowid, record_kind, record_id, issue_id, title, body) SELECT entry, record_kind, record_id, issue_id, title, body FROM held ORDER BY entry;
DROP TABLE held;
`);
}

/**
 * Folds an event with today's fold into a record older schema steps built, whose full-text index holds the texts itself: tables of this
 * connection alone take what the fold writes of today's index, and the record's own index gets the entry of an issue or a task as its tmb wrote it.
 */
export function applyOlderEvent(db: Database, event: StoredEvent): void {
  db.run(`
CREATE TEMP TABLE search (search, title, body);
CREATE TEMP TABLE search_entries (entry INTEGER PRIMARY KEY, record_kind, record_id, issue_id, UNIQUE (record_kind, record_id));
CREATE TEMP VIEW search_texts AS SELECT entry, record_kind, record_id, '' AS title, '' AS body FROM search_entries;
`);
  applyEvent(db, event);
  db.run("DROP VIEW temp.search_texts; DROP TABLE temp.search_entries; DROP TABLE temp.search;");
  const texts = { issue: "'issue', id, id, title, body FROM issues", task: "'task', id, issue_id, title, spec FROM tasks" }[event.recordKind as string];
  if (texts === undefined) return;
  db.query("DELETE FROM search WHERE record_id = ?").run(event.recordId);
  db.query(`INSERT INTO search (record_kind, record_id, issue_id, title, body) SELECT ${texts} WHERE id = ?`).run(event.recordId);
}

/** Turns a current database, already turned back by `downgradeSearchIndexToV83`, into what version 82 stored: an event holds all its values in `data`. The caller sets the user_version. */
export function downgradePackedEntriesToV82(db: Database): void {
  const packed = db.query("SELECT id, data, packed FROM events WHERE packed IS NOT NULL").all() as Parameters<typeof entryData>[0][];
  rewritingEvents(db, () => {
    for (const row of packed) db.query("UPDATE events SET data = ? WHERE id = ?").run(JSON.stringify(entryData(row)), row.id);
  });
  db.run("ALTER TABLE events DROP COLUMN packed");
}

/** Writes events with today's log into a record older schema steps built, which then holds them as a tmb of its version wrote them. */
export function writeOlderEvents<T>(db: Database, write: (log: EventLog) => T): T {
  db.run("ALTER TABLE events ADD COLUMN packed BLOB");
  const written = write(new EventLog(db));
  downgradePackedEntriesToV82(db);
  return written;
}

/** Turns a current database back into what version 81 stored: no call of the gate beside its decisions. The caller sets the user_version. */
export function downgradeGateCallsToV81(db: Database): void {
  downgradeSearchIndexToV83(db);
  downgradePackedEntriesToV82(db);
  for (const table of ["allowed_gate_calls", "pending_gate_calls"]) db.run(`DROP TABLE ${table}`);
}

/** Turns a current database back into what version 80 stored: no request a model answered and no total carried over, runs and sessions have a `cost` and an `amount`, each NULL, a run has an `extension_id`, NULL too, and a session a `created_by` and an `updated_at`, each empty. The caller sets the user_version. */
export function downgradeModelRequestsToV80(db: Database): void {
  downgradeGateCallsToV81(db);
  for (const table of ["model_requests", "usage_groups", "request_sources"]) db.run(`DROP TABLE ${table}`);
  db.run("ALTER TABLE runs DROP COLUMN missing_requests");
  for (const table of ["runs", "sessions"]) for (const column of ["cost", "amount"]) db.run(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT CHECK (${column} IS NULL OR json_valid(${column}))`);
  db.run("DELETE FROM meta WHERE key = 'usage_left_out'");
  db.run("ALTER TABLE runs ADD COLUMN extension_id TEXT REFERENCES extensions(id)");
  db.run("CREATE INDEX idx_runs_extension ON runs(extension_id, id)");
  addOldSessionColumns(db);
}

/** Turns a current database back into what version 79 stored. The caller sets the user_version. */
export function downgradeBotobCommentRoutesToV79(db: Database): void {
  downgradeModelRequestsToV80(db);
  db.run("DROP TABLE botob_comment_routes");
}

/** Turns a current database, whose sessions have no address, no shown name and no areas, back into what version 78 stored: no conversation, in rows or in events, and the columns that moved there on `sessions`. The caller sets the user_version. */
export function downgradeConversationsToV78(db: Database): void {
  downgradeBotobCommentRoutesToV79(db);
  db.run(`
    DROP INDEX idx_sessions_conversation;
    ALTER TABLE sessions DROP COLUMN conversation_id;
    ALTER TABLE sessions DROP COLUMN apart;
    DROP TABLE conversations;
    ALTER TABLE sessions ADD COLUMN areas TEXT CHECK (areas IS NULL OR json_valid(areas));
    ALTER TABLE sessions ADD COLUMN name TEXT;
    ALTER TABLE sessions ADD COLUMN name_source TEXT;
    ALTER TABLE sessions ADD COLUMN host_name TEXT;
    ALTER TABLE sessions ADD COLUMN continues_id TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED;
    CREATE UNIQUE INDEX idx_sessions_name ON sessions(name COLLATE NOCASE) WHERE name IS NOT NULL;
    CREATE UNIQUE INDEX idx_sessions_continues ON sessions(continues_id) WHERE continues_id IS NOT NULL;
  `);
  rewritingEvents(db, () => {
    db.run("DELETE FROM events WHERE record_kind = 'conversation'");
    db.run("UPDATE events SET data = json_remove(data, '$.conversation_id', '$.apart') WHERE record_kind = 'session'");
    db.run("DELETE FROM events WHERE record_kind = 'session' AND type = 'updated' AND data = '{}'");
  });
}

/** Turns a current database back into what version 77 stored. The caller sets the user_version. */
export function downgradeBotobDeliveryToV77(db: Database): void {
  downgradeConversationsToV78(db);
  db.run("DROP TABLE botob_wake_routes");
  db.run("DROP TABLE botob_bindings");
}

/** Turns a current database, whose requests all took tmb's own wake, back into what version 76 stored. The caller sets the user_version. */
export function downgradeMessageRoutesToV76(db: Database): void {
  downgradeBotobDeliveryToV77(db);
  db.run("DROP TABLE message_routes");
}

/** Turns a current database, none of whose runs a local server served, back into what version 75 stored: no model has a row. The caller sets the user_version. */
export function downgradeModelsToV75(db: Database): void {
  downgradeMessageRoutesToV76(db);
  for (const table of ["local_runs", "model_builds", "models"]) db.run(`DROP TABLE ${table}`);
}

/** Turns a current database, whose failed checks all ran on a pull request, back into what version 74 stored: none says where it ran, and none is tied to more pull requests. The caller sets the user_version. */
export function downgradeFailedCheckPlacesToV74(db: Database): void {
  downgradeModelsToV75(db);
  db.run(`
    CREATE TABLE failed_checks_before (
      id TEXT PRIMARY KEY, pull_request_id TEXT NOT NULL REFERENCES pull_requests(id), remote_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, head_commit TEXT NOT NULL,
      conclusion TEXT NOT NULL, ended_at TEXT, url TEXT, next_pass_commit TEXT, next_pass_at TEXT, last_pass_commit TEXT, last_pass_at TEXT,
      no_pass INTEGER NOT NULL DEFAULT 0, failures TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, workflow TEXT);
    INSERT INTO failed_checks_before
      SELECT id, pull_request_id, remote_id, name, head_commit, conclusion, ended_at, url, next_pass_commit, next_pass_at, last_pass_commit, last_pass_at, no_pass, failures, created_by, created_at, workflow
      FROM failed_checks ORDER BY id;
    DROP TABLE failed_check_pull_requests;
    DROP TABLE failed_checks;
    ALTER TABLE failed_checks_before RENAME TO failed_checks;
    CREATE INDEX idx_failed_checks_pull_request ON failed_checks(pull_request_id, id);
  `);
}

/** Turns a current database back into what version 72 stored: nothing is to be posted, in rows or in events. The caller sets the user_version. */
export function downgradePendingPostsToV72(db: Database): void {
  downgradeRemoteEditsToV73(db);
  db.run("DROP TABLE pending_posts");
  rewritingEvents(db, () => db.run("DELETE FROM events WHERE record_kind = 'pending_post'"));
}

/** Turns a current database back into what version 70 stored: no question of a run, in rows or in events. The caller sets the user_version. */
export function downgradeQuestionsToV70(db: Database): void {
  downgradePendingPostsToV72(db);
  db.run("DROP TABLE questions");
  rewritingEvents(db, () => db.run("DELETE FROM events WHERE record_kind = 'question'"));
}

/** Turns a current database, whose sessions have no name and sent no message, back into what version 68 stored: neither the columns nor the tables are there. The caller sets the user_version. */
export function downgradeMessagesToV68(db: Database): void {
  downgradeQuestionsToV70(db);
  for (const table of ["deliveries", "messages"]) db.run(`DROP TABLE ${table}`);
  for (const index of ["idx_sessions_name", "idx_sessions_continues", "idx_events_actor_session"]) db.run(`DROP INDEX ${index}`);
  for (const column of ["name", "name_source", "host_name", "continues_id"]) db.run(`ALTER TABLE sessions DROP COLUMN ${column}`);
}

/** Turns a current database, on whose feature branches no review was opened, back into what version 67 stored: none has the column. The caller sets the user_version. */
export function downgradeOpenedReviewToV67(db: Database): void {
  downgradeMessagesToV68(db);
  db.run("ALTER TABLE features DROP COLUMN opened_review");
}

/** Turns a current database back into what version 66 stored: no change waits for the remote, in rows or in events. The caller sets the user_version. */
export function downgradePendingChangesToV66(db: Database): void {
  downgradeOpenedReviewToV67(db);
  for (const table of ["pending_changes", "remote_guards"]) db.run(`DROP TABLE ${table}`);
  rewritingEvents(db, () => db.run("DELETE FROM events WHERE record_kind = 'pending_change'"));
}

/** Turns a current database, whose feature branches have no panel, back into what version 65 stored: none has the column. The caller sets the user_version. */
export function downgradePanelToV65(db: Database): void {
  downgradePendingChangesToV66(db);
  db.run("ALTER TABLE features DROP COLUMN panel");
}

/** Turns a current database, whose runs and sessions name no billing and no provider, back into what version 64 stored: neither has the columns. The caller sets the user_version. */
export function downgradeBillingToV64(db: Database): void {
  downgradePanelToV65(db);
  for (const table of ["runs", "sessions"]) for (const column of ["billing", "provider"]) db.run(`ALTER TABLE ${table} DROP COLUMN ${column}`);
}

/** Turns a current database back into what version 63 stored: no issue, pull request or comment keeps a team it mentions, in its row or its events. The caller sets the user_version. */
export function downgradeMentionedTeamsToV63(db: Database): void {
  downgradeBillingToV64(db);
  for (const table of ["issues", "pull_requests", "comments"]) db.run(`ALTER TABLE ${table} DROP COLUMN mentioned_teams`);
  rewritingEvents(db, () => db.run("UPDATE events SET data = json_remove(data, '$.mentioned_teams') WHERE record_kind IN ('issue', 'pull_request', 'comment')"));
}

/** Turns a current database, whose sessions hold no launch folder, back into what version 62 stored: a session has no `launch_folder`. The caller sets the user_version. */
export function downgradeLaunchFolderToV62(db: Database): void {
  downgradeMentionedTeamsToV63(db);
  db.run("ALTER TABLE sessions DROP COLUMN launch_folder");
}

/** Turns a current database back into what version 61 stored: the word search holds no pull request review, and a session has no `launch_folder`. The caller sets the user_version. */
export function downgradeReviewSearchToV61(db: Database): void {
  downgradeLaunchFolderToV62(db);
  db.run("DELETE FROM search WHERE record_kind = 'pull_request_review'");
}

/** Turns a current database, whose runs hold no host report, back into what version 60 stored: no review in the word search, and a run has no `host_report`. The caller sets the user_version. */
export function downgradeRunHostReportToV60(db: Database): void {
  downgradeReviewSearchToV61(db);
  db.run("ALTER TABLE runs DROP COLUMN host_report");
}

/** The columns version 52 added, by record kind, but for the three a pull request's created event held before it. */
const V52_COLUMNS = {
  issue: ["remote_author", "author_association", "remote_closed_at", "locked", "lock_reason", "reactions", "sub_issues", "pinned_comment", "pinned", "linked_branches"],
  pull_request: ["body", "author_association", "requested_reviewers", "requested_teams", "remote_closed_at", "remote_merged_at", "merge_commit", "auto_merge", "locked", "lock_reason", "commit_count", "additions", "deletions", "changed_files", "mergeable", "merge_state", "in_merge_queue", "merge_queue_position", "reactions", "reviews_cut", "review_threads_cut"],
  comment: ["url", "review_comment", "path", "line", "start_line", "side", "start_side", "reply_to", "remote_review_id", "commit_sha", "original_commit_sha", "diff_hunk", "subject_type", "reactions", "pinned", "minimized", "minimized_reason", "thread_resolved", "thread_resolved_by", "thread_outdated"],
  milestone: ["number", "url", "open_issues", "closed_issues", "remote_closed_at", "remote_created_at"],
};
const V52_FROM_EVENTS = ["title", "base_branch", "head_branch"];

/** What the upgrades to versions 54, 56, 57, 58, 67, 69, 71, 73, 74, 75, 79 and 85 add to a record of a version before that names no login and holds no session: no commit of a pull request read, none linked to a task, no release, no passed check, no account, no change that waits, no message, no question, no post, no edit on the remote, no pull request tied to a failed check, no conversation and no link of a decision. */
export const NO_COMMITS = { pull_request_commits: [], pull_request_tasks: [], releases: [], passed_checks: [], accounts: [], pending_changes: [], messages: [], questions: [], pending_posts: [], remote_edits: [], failed_check_pull_requests: [], local_runs: [], conversations: [], decision_links: [] };

/** What the upgrade to version 55 adds to a record of the version before: no label read. */
export const NO_LABELS = { labels: [] };

/** Rows from before version 52 as the upgrade leaves them where no event gave a pull request its title or branches: each new column NULL; a pull request also as version 53 leaves it, its link marked `tmb`, and as version 54 does, its commits not read; an issue, a pull request and a comment as version 59 does, mentioning no one. */
export function atV52(kind: keyof typeof V52_COLUMNS, rows: readonly unknown[]): Record<string, unknown>[] {
  const added = Object.fromEntries((kind === "pull_request" ? [...V52_COLUMNS[kind], ...V52_FROM_EVENTS] : V52_COLUMNS[kind]).map((column) => [column, null]));
  return (rows as Record<string, unknown>[]).map((row) => ({
    ...row,
    ...added,
    ...(kind === "pull_request" ? { link_source: (row.feature_id ?? null) === null && (row.task_id ?? null) === null ? null : "tmb", commits_cut: null } : {}),
    ...(kind === "milestone" ? {} : { mentioned: 0, mentioned_teams: null }),
  }));
}

/** Turns a current database back into what version 58 stored: no review in the word search, no host report on a run, and no issue, pull request or comment says whether it mentioned the project's account, in its row or in the events that wrote it. The caller sets the user_version. */
export function downgradeMentionsToV58(db: Database): void {
  downgradeRunHostReportToV60(db);
  for (const table of ["issues", "pull_requests", "comments"]) db.run(`ALTER TABLE ${table} DROP COLUMN mentioned`);
  rewritingEvents(db, () => db.run("UPDATE events SET data = json_remove(data, '$.mentioned') WHERE record_kind IN ('issue', 'pull_request', 'comment')"));
}

/** Turns a current database back into what version 57 stored: no mention marks, and no accounts, in rows or in events. The caller sets the user_version. */
export function downgradeAccountsToV57(db: Database): void {
  downgradeMentionsToV58(db);
  db.run("DROP TABLE accounts");
  rewritingEvents(db, () => db.run("DELETE FROM events WHERE record_kind = 'account'"));
}

/** Turns a current database back into what version 56 stored: no accounts, no passed checks, and a failed check has no workflow, in rows or in events. The caller sets the user_version. */
export function downgradePassedChecksToV56(db: Database): void {
  downgradeAccountsToV57(db);
  db.run("DROP TABLE passed_checks");
  db.run("ALTER TABLE failed_checks DROP COLUMN workflow");
  rewritingEvents(db, () => {
    db.run("DELETE FROM events WHERE record_kind = 'passed_check'");
    db.run("UPDATE events SET data = json_remove(data, '$.workflow') WHERE record_kind = 'failed_check'");
  });
}

/** Turns a current database back into what version 55 stored: no releases or tags, in rows or in events. The caller sets the user_version. */
export function downgradeReleasesToV55(db: Database): void {
  downgradePassedChecksToV56(db);
  db.run("DROP TABLE releases");
  rewritingEvents(db, () => db.run("DELETE FROM events WHERE record_kind = 'release'"));
}

/** Turns a current database back into what version 54 stored: no releases, and no labels of a repo, in rows or in events. The caller sets the user_version. */
export function downgradeLabelsToV54(db: Database): void {
  downgradeReleasesToV55(db);
  db.run("DROP TABLE labels");
  rewritingEvents(db, () => db.run("DELETE FROM events WHERE record_kind = 'label'"));
}

/** Turns a current database back into what version 53 stored: no commits of pull requests and no links to tasks, in rows or in events. The caller sets the user_version. */
export function downgradeCommitsToV53(db: Database): void {
  downgradeLabelsToV54(db);
  db.run("DROP TABLE pull_request_commits");
  db.run("DROP TABLE pull_request_tasks");
  db.run("ALTER TABLE pull_requests DROP COLUMN commits_cut");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_remove(data, '$.commits', '$.commits_cut', '$.linked_tasks') WHERE record_kind = 'pull_request'");
    db.run("DELETE FROM events WHERE record_kind = 'pull_request' AND type = 'updated' AND data = '{}'");
  });
}

/** Turns a current database back into what version 52 stored: a pull request has no `link_source`, in its row or in the events that wrote it. The caller sets the user_version. */
export function downgradeLinkSourceToV52(db: Database): void {
  downgradeCommitsToV53(db);
  db.run("ALTER TABLE pull_requests DROP COLUMN link_source");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_remove(data, '$.link_source') WHERE record_kind = 'pull_request'");
    db.run("DELETE FROM events WHERE record_kind = 'pull_request' AND type = 'updated' AND data = '{}'");
  });
}

/**
 * Turns a current database back into what version 51 stored: no reviews of pull requests, and none of the fields version 52 added, in the rows or in the
 * events that wrote them, but a pull request's title and branches in its created event. The caller sets the user_version.
 */
export function downgradeGithubFieldsToV51(db: Database): void {
  downgradeLinkSourceToV52(db);
  db.run("DROP TABLE pull_request_reviews");
  for (const [kind, columns] of Object.entries(V52_COLUMNS)) {
    for (const column of kind === "pull_request" ? [...columns, ...V52_FROM_EVENTS] : columns) db.run(`ALTER TABLE ${kind}s DROP COLUMN ${column}`);
  }
  const paths = (columns: readonly string[]): string => columns.map((column) => `'$.${column}'`).join(", ");
  rewritingEvents(db, () => {
    for (const [kind, columns] of Object.entries(V52_COLUMNS)) db.run(`UPDATE events SET data = json_remove(data, ${paths(columns)}) WHERE record_kind = '${kind}'`);
    db.run(`UPDATE events SET data = json_remove(data, ${paths(V52_FROM_EVENTS)}) WHERE record_kind = 'pull_request' AND type = 'updated'`);
    db.run("DELETE FROM events WHERE record_kind = 'pull_request_review' OR (type = 'updated' AND data = '{}')");
  });
}

/** Turns a current database back into what version 50 stored: nothing version 52 added, and no `decided_by` or `agent_family` column. The caller sets the user_version. */
export function downgradeAttributionToV50(db: Database): void {
  downgradeGithubFieldsToV51(db);
  for (const table of ["issues", "comments", "pull_requests"]) {
    for (const column of ["decided_by", "agent_family"]) db.run(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
}

/** Turns a current database back into what version 49 stored: nothing versions 51 and 52 added, and a milestone has no `due_on`, in its row or in the events that wrote it. The caller sets the user_version. */
export function downgradeMilestoneDueOnToV49(db: Database): void {
  downgradeAttributionToV50(db);
  db.run("ALTER TABLE milestones DROP COLUMN due_on");
  rewritingEvents(db, () => db.run("UPDATE events SET data = json_remove(data, '$.due_on') WHERE record_kind = 'milestone'"));
}

/**
 * Turns a current database back into what version 48 stored: no milestone due date, and an issue has no `status_category`,
 * in its row or in the events that wrote it. The caller sets the user_version.
 */
export function downgradeIssueStatusCategoryToV48(db: Database): void {
  downgradeMilestoneDueOnToV49(db);
  db.run("ALTER TABLE issues DROP COLUMN status_category");
  rewritingEvents(db, () => {
    db.run("DELETE FROM events WHERE record_kind = 'issue' AND type = 'updated' AND json_type(data, '$.status_category') IS NOT NULL AND (SELECT count(*) FROM json_each(data)) = 1");
    db.run("UPDATE events SET data = json_remove(data, '$.status_category') WHERE record_kind = 'issue'");
  });
}

/** Turns a current database back into what version 46 stored: no failed checks, in rows or in events, and no issue status category. The caller sets the user_version. */
export function downgradeFailedChecksToV46(db: Database): void {
  downgradeIssueStatusCategoryToV48(db);
  db.run("DROP TABLE failed_checks");
  rewritingEvents(db, () => db.run("DELETE FROM events WHERE record_kind = 'failed_check'"));
}

/**
 * Turns a current database back into what version 45 stored: no failed checks, and a run has no `effort_source`,
 * in its row or in the events that wrote it. The caller sets the user_version.
 */
export function downgradeRunEffortSourceToV45(db: Database): void {
  downgradeFailedChecksToV46(db);
  db.run("ALTER TABLE runs DROP COLUMN effort_source");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_remove(data, '$.effort_source') WHERE record_kind = 'run'");
  });
}

/**
 * Turns a current database back into what version 44 stored: no issue fields, pull request labels,
 * assignees or milestone, or session areas, in the rows or in the events that wrote them. The caller
 * sets the user_version.
 */
export function downgradeRequiredReadsToV44(db: Database): void {
  downgradeRunEffortSourceToV45(db);
  db.run("ALTER TABLE issues DROP COLUMN fields");
  for (const column of ["labels", "assignees", "milestone_id", "closes_read", "remote_created_at"]) db.run(`ALTER TABLE pull_requests DROP COLUMN ${column}`);
  db.run("ALTER TABLE sessions DROP COLUMN areas");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_remove(data, '$.fields') WHERE record_kind = 'issue'");
    db.run("UPDATE events SET data = json_remove(data, '$.labels', '$.assignees', '$.milestone_id', '$.closes_read', '$.remote_created_at') WHERE record_kind = 'pull_request'");
  });
}

/**
 * Turns a current database back into what version 43 stored: no copied prices or exchange rates, and no
 * `amount` on a run or a session. The caller sets the user_version.
 */
export function downgradePricesToV43(db: Database): void {
  downgradeRequiredReadsToV44(db);
  db.run("DROP TABLE prices");
  db.run("DROP TABLE exchange_rates");
  db.run("ALTER TABLE runs DROP COLUMN amount");
  db.run("ALTER TABLE sessions DROP COLUMN amount");
}

/**
 * Turns a current database back into what version 42 stored: an issue has no `status`, in its row or in the
 * events that wrote it, and the events that only set a status are gone. The caller sets the user_version.
 */
export function downgradeIssueStatusToV42(db: Database): void {
  downgradePricesToV43(db);
  db.run("ALTER TABLE issues DROP COLUMN status");
  rewritingEvents(db, () => {
    db.run("DELETE FROM events WHERE record_kind = 'issue' AND type = 'updated' AND json_type(data, '$.status') IS NOT NULL AND (SELECT count(*) FROM json_each(data)) = 1");
    db.run("UPDATE events SET data = json_remove(data, '$.status') WHERE record_kind = 'issue'");
  });
}

/**
 * Turns a current database back into what version 41 stored: a comment has no `author_association`, in its
 * row or in the events that wrote it. The caller sets the user_version.
 */
export function downgradeAuthorAssociationToV41(db: Database): void {
  downgradeIssueStatusToV42(db);
  db.run("ALTER TABLE comments DROP COLUMN author_association");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_remove(data, '$.author_association') WHERE record_kind = 'comment'");
  });
}

/**
 * Turns a current database back into what version 40 stored: a run has no `requested_model`, in its row or
 * in the events that wrote it. The caller sets the user_version.
 */
export function downgradeRequestedModelToV40(db: Database): void {
  downgradeAuthorAssociationToV41(db);
  db.run("ALTER TABLE runs DROP COLUMN requested_model");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_remove(data, '$.requested_model') WHERE record_kind = 'run'");
  });
}

/**
 * Turns a current database back into what version 39 stored: a repo row has no `root_commit`, in its row or
 * in the events that wrote it. The caller sets the user_version.
 */
export function downgradeRepoRootToV39(db: Database): void {
  downgradeRequestedModelToV40(db);
  db.run("ALTER TABLE repos DROP COLUMN root_commit");
  rewritingEvents(db, () => {
    db.run("DELETE FROM events WHERE record_kind = 'repo' AND type = 'updated' AND json_type(data, '$.root_commit') IS NOT NULL AND json_type(data, '$.path') IS NULL");
    db.run("UPDATE events SET data = json_remove(data, '$.root_commit') WHERE record_kind = 'repo'");
  });
}

/**
 * Turns a current database back into the shape version 38 stored: `repo_id` of issues, tasks and features
 * is nullable again, each table rebuilt with every row and index. The caller sets the user_version.
 */
export function downgradeRepoRequiredToV38(db: Database): void {
  downgradeRepoRootToV39(db);
  for (const table of ["issues", "tasks", "features"]) {
    const { sql } = db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string };
    const indexes = (db.query("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table) as { sql: string }[]).map((row) => row.sql);
    db.run(
      sql
        .replace(/^CREATE TABLE ("?)\w+\1/, `CREATE TABLE ${table}_v38`)
        .replace("repo_id TEXT NOT NULL DEFAULT '' REFERENCES repos(id) DEFERRABLE INITIALLY DEFERRED", "repo_id TEXT REFERENCES repos(id)"),
    );
    db.run(`INSERT INTO ${table}_v38 SELECT * FROM ${table}`);
    db.run(`DROP TABLE ${table}`);
    db.run(`ALTER TABLE ${table}_v38 RENAME TO ${table}`);
    for (const index of indexes) db.run(index);
  }
}

/**
 * Turns a current database back into what version 37 stored: an issue link has no `stage`, in its row
 * or in the events that wrote it. The caller sets the user_version.
 */
export function downgradeIssueLinkStageToV37(db: Database): void {
  downgradeRepoRequiredToV38(db);
  db.run("ALTER TABLE issue_links DROP COLUMN stage");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_remove(data, '$.stage') WHERE record_kind = 'issue_link'");
  });
}

/**
 * Turns a current database back into the shape version 36 stored, after what version 37 stored: issues have the `milestone` text
 * column again, empty, and keep the `milestone_id` each holds. The caller sets the user_version.
 */
export function downgradeIssueMilestoneToV36(db: Database): void {
  downgradeIssueLinkStageToV37(db);
  db.run("ALTER TABLE issues ADD COLUMN milestone TEXT");
}

/**
 * Turns a current database back into what version 35 stored, after what version 36 stored: a feature
 * branch has no `area`, in its row or in the events that wrote it. The caller sets the user_version.
 */
export function downgradeFeatureAreaToV35(db: Database): void {
  downgradeIssueMilestoneToV36(db);
  db.run("ALTER TABLE features DROP COLUMN area");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_remove(data, '$.area') WHERE record_kind = 'feature'");
  });
}

/**
 * Turns a current database back into what version 34 stored, after what version 35 stored: a role change's permission `task.abandon`
 * is `task.drop` and `feature.abandon` is `feature.drop`, in its row and in the events that wrote it.
 * The caller sets the user_version.
 */
export function downgradeAbandonPermissionsToV34(db: Database): void {
  downgradeFeatureAreaToV35(db);
  db.run("UPDATE role_changes SET permission = 'task.drop' WHERE permission = 'task.abandon'");
  db.run("UPDATE role_changes SET permission = 'feature.drop' WHERE permission = 'feature.abandon'");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_set(data, '$.permission', 'task.drop') WHERE record_kind = 'role_change' AND json_extract(data, '$.permission') = 'task.abandon'");
    db.run("UPDATE events SET data = json_set(data, '$.permission', 'feature.drop') WHERE record_kind = 'role_change' AND json_extract(data, '$.permission') = 'feature.abandon'");
  });
}

/**
 * Turns a current database back into what version 33 stored, after what version 34 stored: a run's stop cause `max_turns` is
 * `out_of_turns` and `canceled` is `killed`, in its row and in the events that wrote it. The caller
 * sets the user_version.
 */
export function downgradeStopCausesToV33(db: Database): void {
  downgradeAbandonPermissionsToV34(db);
  db.run("UPDATE runs SET stop_cause = 'out_of_turns' WHERE stop_cause = 'max_turns'");
  db.run("UPDATE runs SET stop_cause = 'killed' WHERE stop_cause = 'canceled'");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_set(data, '$.stop_cause', 'out_of_turns') WHERE record_kind = 'run' AND json_extract(data, '$.stop_cause') = 'max_turns'");
    db.run("UPDATE events SET data = json_set(data, '$.stop_cause', 'killed') WHERE record_kind = 'run' AND json_extract(data, '$.stop_cause') = 'canceled'");
  });
}

/**
 * Turns a current database back into what version 32 stored, after what version 33 stored: a pending
 * gate decision is `asked`, in its row and in the events that wrote it. The caller sets the user_version.
 */
export function downgradeVocabularyToV32(db: Database): void {
  downgradeStopCausesToV33(db);
  db.run("UPDATE gate_decisions SET decision = 'asked' WHERE decision = 'pending'");
  rewritingEvents(db, () => {
    db.run("UPDATE events SET data = json_set(data, '$.decision', 'asked') WHERE record_kind = 'gate_decision' AND json_extract(data, '$.decision') = 'pending'");
    db.run("UPDATE events SET data = json_set(json_remove(data, '$.permission'), '$.action', json_extract(data, '$.permission')) WHERE record_kind = 'role_change' AND json_type(data, '$.permission') IS NOT NULL");
  });
  db.run("ALTER TABLE role_changes RENAME COLUMN permission TO action");
}

/**
 * Turns a current database back into the table names version 31 stored, after what version 32 stored: `comments` is `discussions`,
 * `gate_decisions` is `guard_decisions`, with their indexes, the search rows and the events naming the
 * old record kinds. The caller sets the user_version.
 */
export function downgradeTableNamesToV31(db: Database): void {
  downgradeVocabularyToV32(db);
  db.run(`
ALTER TABLE comments RENAME TO discussions;
DROP INDEX idx_comments_issue;
DROP INDEX idx_comments_remote;
DROP INDEX idx_comments_pull_request;
CREATE INDEX idx_discussions_issue ON discussions(issue_id, kind, id);
CREATE UNIQUE INDEX idx_discussions_remote ON discussions(remote, remote_id);
CREATE INDEX idx_discussions_pull_request ON discussions(pull_request_id, kind, id);
ALTER TABLE gate_decisions RENAME TO guard_decisions;
DROP INDEX idx_gate_decisions_session;
DROP INDEX idx_gate_decisions_run;
CREATE INDEX idx_guard_decisions_session ON guard_decisions(session_id, id);
CREATE INDEX idx_guard_decisions_run ON guard_decisions(run_id, id);
UPDATE search SET record_kind = 'discussion' WHERE record_kind = 'comment';
`);
  rewritingEvents(db, () => {
    db.run("UPDATE events SET record_kind = 'discussion' WHERE record_kind = 'comment'");
    db.run("UPDATE events SET record_kind = 'guard_decision' WHERE record_kind = 'gate_decision'");
  });
}

/**
 * Checks that an upgrade kept every event of `before` and wrote no event of its own but version 39's: the
 * project folder's `repos` row, and one event per row that named no repo, setting only its `repo_id`. Version 43's status events and version 46's effort events are left out.
 */
export function expectOnlyRepoRequiredEvents(db: Database, before: unknown[]): void {
  const events = storedEvents(db) as { record_kind: string; type: string; data: string; actor_source: string | null }[];
  expect(events.slice(0, before.length)).toEqual(before as typeof events);
  for (const event of events.slice(before.length)) {
    const shape = event.record_kind === "repo" ? ["created", ["path"]] : ["updated", ["repo_id"]];
    expect([event.actor_source, event.type, Object.keys(JSON.parse(event.data))]).toEqual(["upgrade", ...shape]);
  }
}

/** Rebuilds the store's projections from its events and expects the tables it had. */
export function expectRebuildEqual(store: Store): void {
  const before = peek(snapshot);
  store.rebuildProjections();
  expect(peek(snapshot)).toEqual(before);
}

export function eventCount(): number {
  return peek((db) => (db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n);
}
