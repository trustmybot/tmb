// Opens the project's database file, or refuses it with a named cause. The caller passes
// the path; the store never works out where the file lives.
import { Database, SQLiteError } from "bun:sqlite";
import { existsSync } from "node:fs";
import { runningProgram, upgradeAdvice } from "../platform/index.ts";
import { version as tmbVersion } from "../platform/index.ts";
import { SCHEMA_STEPS, SCHEMA_VERSION, runStep } from "./schema.ts";
import { SHAPE_WRITER_KEY, type ShapeWriter, Store } from "./store.ts";

const BUSY_TIMEOUT_MS = 5000;

export type StoreOpenFailure = "missing" | "unreadable" | "newer";

export class StoreOpenError extends Error {
  override name = "StoreOpenError";
  constructor(
    readonly failure: StoreOpenFailure,
    message: string,
    /** For a newer database: the tmb that wrote its shape, when it says. */
    readonly writer: ShapeWriter | null = null,
  ) {
    super(message);
  }
}

/** The tmb that is running, as it signs a shape it writes. */
export function currentWriter(): ShapeWriter {
  return { version: tmbVersion, program: runningProgram(tmbVersion).name };
}

export type OpenResult = { ok: true; store: Store } | { ok: false; error: StoreOpenError };

function failed(failure: StoreOpenFailure, message: string, writer: ShapeWriter | null = null): OpenResult {
  return { ok: false, error: new StoreOpenError(failure, message, writer) };
}

/** The tmb a newer database names as the writer of its shape; null when it names none. */
function readShapeWriter(db: Database): ShapeWriter | null {
  try {
    const row = db.query("SELECT value FROM meta WHERE key = ?").get(SHAPE_WRITER_KEY) as { value: string } | null;
    if (!row) return null;
    const writer = JSON.parse(row.value) as Partial<ShapeWriter>;
    return typeof writer.version === "string" && typeof writer.program === "string" ? { version: writer.version, program: writer.program } : null;
  } catch {
    return null;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Reads the schema version and whether the file holds any table, the first reads that fail on a
 * non-database file. Both come from one statement, so one snapshot: read apart, another process
 * creating the schema between them would show tables with no version, a file that is not tmb's.
 */
function readHeader(db: Database): { version: number; tables: number } {
  return db.query("SELECT (SELECT user_version FROM pragma_user_version) AS version, (SELECT count(*) FROM sqlite_master) AS tables").get() as {
    version: number;
    tables: number;
  };
}

function isBusy(error: unknown): boolean {
  return error instanceof SQLiteError && (error.code === "SQLITE_BUSY" || error.code?.startsWith("SQLITE_BUSY_") === true);
}

/**
 * Puts the database in WAL mode. The switch needs the file to itself, and SQLite answers
 * busy at once, without waiting, when another process opening the same new file holds it
 * too. So it is tried again until the busy timeout runs out. A database already in WAL
 * mode needs no switch and answers at once.
 */
function useWal(db: Database): void {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      db.run("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if (!isBusy(error) || Date.now() >= deadline) throw error;
      Bun.sleepSync(5 + Math.floor(Math.random() * 20));
    }
  }
}

/**
 * Runs every schema step the database still lacks in one transaction, so it is never left
 * between versions. The version is read again under the write lock: another process may
 * have upgraded the file since it was first read.
 */
function upgrade(db: Database, writer: ShapeWriter): void {
  db.transaction(() => {
    const { user_version: from } = db.query("PRAGMA user_version").get() as { user_version: number };
    if (from >= SCHEMA_VERSION) return;
    for (const step of SCHEMA_STEPS.slice(from)) runStep(db, step);
    // A step may copy a table that others point at, so the upgrade runs with foreign keys off
    // and refuses to commit a record whose links it broke.
    const broken = db.query("PRAGMA foreign_key_check").all();
    if (broken.length > 0) throw new Error(`the upgrade to schema version ${SCHEMA_VERSION} would break ${broken.length} links between records`);
    // The shape is signed by the tmb that wrote it, so an older one that meets it can say which.
    db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(SHAPE_WRITER_KEY, JSON.stringify({ ...writer, shape: SCHEMA_VERSION }));
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }).immediate();
}

/**
 * Whether the database at `dbPath` holds an open task, read without changing the file: nothing is
 * created and no schema step runs, so a newer tmb may ask of a record an older one still serves.
 * False for a missing file; null when the file cannot say: it is not a readable tmb database, or
 * a newer tmb made it.
 */
export function peekOpenTask(dbPath: string): boolean | null {
  if (!existsSync(dbPath)) return false;
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true, strict: true });
    if (readHeader(db).version > SCHEMA_VERSION) return null;
    // A record before schema version 31 names a task in progress `open`; no later task holds that state.
    return db.query("SELECT 1 FROM tasks WHERE state IN ('in_progress', 'open') LIMIT 1").get() !== null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * Opens the trajectory database at `dbPath`. With `create`, a missing file is made and
 * given the current schema; a database an older tmb made is upgraded. Refuses a missing file without `create`, an empty file without `create`, a file that is not
 * a readable tmb database, and a database made by a newer tmb, naming the tmb that wrote it.
 * `writer` signs a shape this open writes; the running tmb unless given.
 */
export function openStore(dbPath: string, options: { create: boolean; writer?: ShapeWriter }): OpenResult {
  if (!existsSync(dbPath) && !options.create) return failed("missing", `no tmb database at ${dbPath}`);

  let db: Database;
  try {
    db = new Database(dbPath, { create: options.create, readwrite: true, strict: true });
  } catch (error) {
    return failed("unreadable", `cannot open ${dbPath}: ${describe(error)}`);
  }

  try {
    db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    let header: { version: number; tables: number };
    try {
      header = readHeader(db);
    } catch (error) {
      db.close();
      return failed("unreadable", `${dbPath} is not a readable SQLite database: ${describe(error)}`);
    }

    if (header.version > SCHEMA_VERSION) {
      const writer = readShapeWriter(db);
      db.close();
      const by = writer === null ? "made by a newer tmb" : `made by a newer tmb (${writer.program} ${writer.version} wrote it)`;
      // Names a command the person can run, never a version: the writer may be a build no channel offers.
      const running = runningProgram(tmbVersion);
      const upgrade = upgradeAdvice(running, tmbVersion);
      const remedy = writer === null || writer.program === running.name ? `; ${upgrade}` : `; run ${writer.program} in this project, or ${upgrade}`;
      return failed(
        "newer",
        `${dbPath} has schema version ${header.version}, ${by}; this tmb (${tmbVersion}) reads up to version ${SCHEMA_VERSION}${remedy}`,
        writer,
      );
    }
    if (header.version === 0 && header.tables > 0) {
      db.close();
      return failed("unreadable", `${dbPath} is a SQLite database but not a tmb one: it has tables and no schema version`);
    }
    // A record file that is there but holds nothing is a damaged record, not a missing one, so the gate denies (trustmybot/tmb#185).
    if (header.version === 0 && !options.create) {
      db.close();
      return failed("unreadable", `${dbPath} is empty: the record file is there but holds no tmb database`);
    }

    useWal(db);
    // Foreign keys go on after the upgrade: SQLite cannot turn them off inside its transaction.
    if (header.version < SCHEMA_VERSION) upgrade(db, options.writer ?? currentWriter());
    db.run("PRAGMA foreign_keys = ON");
    return { ok: true, store: new Store(db) };
  } catch (error) {
    db.close();
    return failed("unreadable", `cannot use ${dbPath}: ${describe(error)}`);
  }
}
