// When a session's tool server may move to the installed build (docs/flows/1_INSTALL.md, "A
// running session keeps its build"): with no task open in its project; never while one of its own
// tasks is open, so that task never meets a new build half way; and with only other sessions'
// tasks open, only when the installed build has the record's schema, so the move upgrades nothing
// under their work. A schema version that cannot be read counts as a reshape. A record already
// newer than the session's running engine can read moves the session at once: that engine serves
// nothing. The running engine is the front's own build until a move, then the build moved to, whose
// schema the front asked before it moved (tool-front.ts).
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { projectDbPath } from "../../engine/index.ts";

/** A project's tasks in progress, this session's and other sessions', and the record's schema version (null when it cannot say). */
export type ProjectTasks = { own: number; others: number; schema: number | null };

/** The session a front serves, as the host names it. */
export type HostSession = { host: string; hostSessionId: string };

/**
 * Why the session may not move now, as one short line the session file keeps (Lease.waitReason);
 * null when it may move. `project` is null when the record cannot be read; `installedSchema` is
 * asked only when other sessions' tasks are open, and is null when the installed build cannot say.
 * `runningSchema` is the record schema version the engine running now reads up to, null when it
 * is unknown: a record past it lets the session move whatever is open, since that engine can no
 * longer serve it; an unknown one never does.
 */
export function moveWait(project: ProjectTasks | null, installedSchema: () => number | null, runningSchema: number | null): string | null {
  if (project === null) return "the record cannot be read";
  if (pastRunning(project.schema, runningSchema)) return null;
  if (project.own > 0) return "one of its own tasks is in progress";
  if (project.others === 0) return null;
  if (project.schema === null) return "the record cannot be read";
  const installed = installedSchema();
  if (installed === null) return "the installed build's record schema cannot be read";
  if (installed === project.schema) return null;
  return `another session's task is in progress, and the installed build's record schema ${installed} differs from the record's ${project.schema}`;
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

/**
 * Counts `projectDir`'s tasks in progress by session, reading the record without upgrading or
 * writing it. A task is this session's when it was made in this session, or one of its runs was,
 * counting the sessions this one started; a task that names no session, and every task when the
 * session is unknown, counts as this session's, which keeps it on its build. A project with no
 * record has no task; null when the record cannot be read. A record past `runningSchema` (as in
 * moveWait) is not counted, since a later schema may have reshaped its tables: its counts are 0.
 */
export function projectTasks(projectDir: string, session: HostSession | null, runningSchema: number | null): ProjectTasks | null {
  const dbPath = projectDbPath(projectDir);
  if (!existsSync(dbPath)) return { own: 0, others: 0, schema: null };
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true, strict: true });
    const schema = (db.query("SELECT user_version AS version FROM pragma_user_version").get() as { version: number }).version;
    if (pastRunning(schema, runningSchema)) return { own: 0, others: 0, schema };
    // A record before schema version 31 names a task in progress `open`; no later task holds that state.
    const open = (db.query("SELECT count(*) AS count FROM tasks WHERE state IN ('in_progress', 'open')").get() as { count: number }).count;
    if (open === 0 || session === null) return { own: open, others: 0, schema };
    const mine = `WITH RECURSIVE mine(id) AS (
        SELECT id FROM sessions WHERE host = $host AND host_session_id = $hostSessionId
        UNION SELECT sessions.id FROM sessions JOIN mine ON sessions.parent_id = mine.id)`;
    const known = db.query(`${mine} SELECT count(*) AS count FROM mine`).get(session) as { count: number };
    if (known.count === 0) return { own: open, others: 0, schema };
    const others = db
      .query(
        `${mine} SELECT count(*) AS count FROM tasks
          WHERE state IN ('in_progress', 'open')
            AND (session_id IS NOT NULL OR EXISTS (SELECT 1 FROM runs WHERE runs.task_id = tasks.id AND runs.session_id IS NOT NULL))
            AND (session_id IS NULL OR session_id NOT IN (SELECT id FROM mine))
            AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.task_id = tasks.id AND runs.session_id IN (SELECT id FROM mine))`,
      )
      .get(session) as { count: number };
    return { own: open - others.count, others: others.count, schema };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** A task in progress, as a person names it. */
export type OpenTask = { id: string; title: string };

/**
 * The tasks of `projectDir` in progress, oldest first, read without upgrading or writing the
 * record, so a person can be told which ones hold a project on an old build. Empty with no record;
 * null when it cannot be read.
 */
export function openTasksOf(projectDir: string): OpenTask[] | null {
  const dbPath = projectDbPath(projectDir);
  if (!existsSync(dbPath)) return [];
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true, strict: true });
    return db.query("SELECT id, title FROM tasks WHERE state IN ('in_progress', 'open') ORDER BY created_at, id").all() as OpenTask[];
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
