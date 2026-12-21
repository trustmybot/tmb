// When a session's tool server may move to the installed build (docs/flows/1_INSTALL.md, "A
// running session keeps its build"): only a live run holds a build, a run with no end whose
// session's process still runs. A session moves with no live run in its project; never while one
// of its own tasks has a live run, so that work never meets a new build half way; and with only
// other sessions' live runs, only when the installed build has the record's schema, so the move
// upgrades nothing under their work. A task in progress with no live run holds nothing, whoever
// made it. A schema version that cannot be read counts as a reshape. A record already newer than
// the session's running engine can read moves the session at once: that engine serves nothing. The
// running engine is the front's own build until a move, then the build moved to, whose schema the
// front asked before it moved (tool-front.ts).
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { projectDbPath } from "../../engine/index.ts";

/** A project's tasks in progress with a live run, this session's and other sessions', and the record's schema version (null when it cannot say). */
export type ProjectTasks = { own: number; others: number; schema: number | null };

/** The session a front serves, as the host names it. */
export type HostSession = { host: string; hostSessionId: string };

/**
 * Why the session may not move now, as one short line the session file keeps (Lease.waitReason);
 * null when it may move. `project` is null when the record cannot be read; `installedSchema` is
 * asked only when other sessions' tasks have a live run, and is null when the installed build cannot say.
 * `runningSchema` is the record schema version the engine running now reads up to, null when it
 * is unknown: a record past it lets the session move whatever is open, since that engine can no
 * longer serve it; an unknown one never does.
 */
export function moveWait(project: ProjectTasks | null, installedSchema: () => number | null, runningSchema: number | null): string | null {
  if (project === null) return "the record cannot be read";
  if (pastRunning(project.schema, runningSchema)) return null;
  if (project.own > 0) return "one of its own tasks has a live run";
  if (project.others === 0) return null;
  if (project.schema === null) return "the record cannot be read";
  const installed = installedSchema();
  if (installed === null) return "the installed build's record schema cannot be read";
  if (installed === project.schema) return null;
  return `another session's task has a live run, and the installed build's record schema ${installed} differs from the record's ${project.schema}`;
}

/** True when the record's schema is known to be past the one the running engine reads up to. */
function pastRunning(recordSchema: number | null, runningSchema: number | null): boolean {
  return recordSchema !== null && runningSchema !== null && recordSchema > runningSchema;
}

/**
 * The record schema version of `projectDir`'s record, read without opening it for use, so it is
 * neither made nor upgraded; null with no record, or when it cannot be read.
 */
export function recordSchemaOf(projectDir: string): number | null {
  const dbPath = projectDbPath(projectDir);
  if (!existsSync(dbPath)) return null;
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true, strict: true });
    return (db.query("SELECT user_version AS version FROM pragma_user_version").get() as { version: number }).version;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** A task in progress with a live run, as a person names it; `mine` is true when a live run of it is the asking session's. */
type LiveTask = OpenTask & { mine: boolean };

/** The ids of the record's sessions that are one of `hostSessions` or were started by one, at any depth. */
function sessionIdsOf(rows: readonly { id: string; parent_id: string | null; host: string; host_session_id: string }[], hostSessions: readonly HostSession[]): Set<string> {
  const ids = new Set(rows.filter((row) => hostSessions.some((candidate) => candidate.host === row.host && candidate.hostSessionId === row.host_session_id)).map((row) => row.id));
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (row.parent_id !== null && ids.has(row.parent_id) && !ids.has(row.id)) {
        ids.add(row.id);
        grew = true;
      }
    }
  }
  return ids;
}

/**
 * The tasks in progress that hold a build: those with a run that has no end and whose session is
 * one of `live` (the host sessions whose process runs) or `session`, counting the sessions each
 * started. Oldest first. A run that names no session never holds, nor does one whose session's
 * process is gone, even with no end recorded: tmb never closes such a run, it stops counting it.
 * Except while a live lease of the project has no host session (`unknownLive`): then a run that
 * matches no live session counts, as that unknown session's own.
 */
function liveTasksIn(db: Database, session: HostSession | null, live: readonly HostSession[], unknownLive: boolean): LiveTask[] {
  const rows = db.query("SELECT id, parent_id, host, host_session_id FROM sessions").all() as { id: string; parent_id: string | null; host: string; host_session_id: string }[];
  const liveIds = sessionIdsOf(rows, session === null ? live : [...live, session]);
  const mineIds = session === null ? new Set<string>() : sessionIdsOf(rows, [session]);
  // A record before schema version 31 names a task in progress `open`; no later task holds that state.
  const runs = db
    .query(
      `SELECT tasks.id AS id, tasks.title AS title, runs.session_id AS session_id FROM tasks JOIN runs ON runs.task_id = tasks.id
        WHERE tasks.state IN ('in_progress', 'open') AND runs.ended_at IS NULL AND runs.session_id IS NOT NULL
        ORDER BY tasks.created_at, tasks.id`,
    )
    .all() as { id: string; title: string; session_id: string }[];
  const tasks = new Map<string, LiveTask>();
  for (const run of runs) {
    // A live session with no host session id (Codex's tool server) cannot be matched to its runs: while one lives, a run that matches no known live session is that unknown session's, which fails safe.
    const unmatched = unknownLive && !liveIds.has(run.session_id);
    if (!liveIds.has(run.session_id) && !unmatched) continue;
    const task = tasks.get(run.id) ?? { id: run.id, title: run.title, mine: false };
    task.mine ||= mineIds.has(run.session_id) || (unmatched && session === null);
    tasks.set(run.id, task);
  }
  return [...tasks.values()];
}

/** The number of tasks in progress in the record, with a live run or not. */
function inProgressIn(db: Database): number {
  return (db.query("SELECT count(*) AS count FROM tasks WHERE state IN ('in_progress', 'open')").get() as { count: number }).count;
}

/**
 * Counts `projectDir`'s tasks in progress that hold a build, by session, reading the record
 * without upgrading or writing it. A task holds only while it has a live run (liveTasksIn): `live`
 * are the host sessions whose process runs, from the leases. A task is this session's when a live
 * run of it is this session's, counting the sessions this one started. An unknown session owns
 * nothing, unless `unknownLive` (liveTasksIn) and then it owns the runs no known live session
 * owns. A project with no record has no task; null when the record cannot be read. A record
 * past `runningSchema` (as in moveWait) is not counted, since a later schema may have reshaped
 * its tables: its counts are 0.
 */
export function projectTasks(projectDir: string, session: HostSession | null, runningSchema: number | null, live: readonly HostSession[], unknownLive: boolean = false): ProjectTasks | null {
  const dbPath = projectDbPath(projectDir);
  if (!existsSync(dbPath)) return { own: 0, others: 0, schema: null };
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true, strict: true });
    const schema = (db.query("SELECT user_version AS version FROM pragma_user_version").get() as { version: number }).version;
    if (pastRunning(schema, runningSchema) || inProgressIn(db) === 0) return { own: 0, others: 0, schema };
    const tasks = liveTasksIn(db, session, live, unknownLive);
    const own = tasks.filter((task) => task.mine).length;
    return { own, others: tasks.length - own, schema };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** A task in progress, as a person names it. */
export type OpenTask = { id: string; title: string };

/**
 * The tasks of `projectDir` in progress with a live run (projectTasks), oldest first, read without
 * upgrading or writing the record, so a person can be told which ones hold a project on an old
 * build. Empty with no record; null when it cannot be read.
 */
export function liveTasksOf(projectDir: string, live: readonly HostSession[], unknownLive: boolean = false): OpenTask[] | null {
  const dbPath = projectDbPath(projectDir);
  if (!existsSync(dbPath)) return [];
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true, strict: true });
    return inProgressIn(db) === 0 ? [] : liveTasksIn(db, null, live, unknownLive).map(({ id, title }) => ({ id, title }));
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
