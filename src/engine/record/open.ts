// Opens the project's database file, or refuses it with a named cause. The caller passes
// the path; the store never works out where the file lives.
import { Database, SQLiteError } from "bun:sqlite";
import { existsSync, renameSync, rmSync, statfsSync, statSync } from "node:fs";
import path from "node:path";
import { notWritableParts, runningProgram, unwritableOf, DAMAGED } from "../platform/index.ts";
import { version as tmbVersion } from "../platform/index.ts";
import { newerRecordMessage, readShapeWriter, SHAPE_WRITER_KEY, type ShapeWriter } from "./newer-record.ts";
import { SCHEMA_STEPS, SCHEMA_VERSION, runStep } from "./schema.ts";
import { Store } from "./store.ts";

export const BUSY_TIMEOUT_MS = 5000;

/** The copy of the record as it was before its last upgrade, in the record's folder. */
export const BEFORE_UPGRADE_COPY = "trajectory.before-upgrade.db";

export type StoreOpenFailure = "missing" | "unreadable" | "unwritable" | "newer";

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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What SQLite says of a file that is not the database it was. */

/**
 * Why the record at `dbPath` could not be opened, when its file or folder may not be written; null
 * when that is not it, or the error says the file is damaged. Asked only after an open failed: a
 * record in a read-only folder still opens where SQLite's side files are there.
 */
export function unwritableRecord(dbPath: string, error: unknown): { reason: string; fix: string } | null {
  if (DAMAGED.test(describe(error))) return null;
  const found = unwritableOf(dbPath);
  return found === null ? null : notWritableParts(found.target, describe(error));
}

/** The refusal of an open that threw: the record may not be written, or else `message` says what is wrong with it. */
function threw(dbPath: string, error: unknown, message: string): OpenResult {
  const unwritable = unwritableRecord(dbPath, error);
  return unwritable === null ? failed("unreadable", message) : failed("unwritable", `${unwritable.reason}. To fix it, ${unwritable.fix}`);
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

function isReadOnly(error: unknown): boolean {
  return error instanceof SQLiteError && error.code?.startsWith("SQLITE_READONLY") === true;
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

/** The record could not be copied, so its upgrade did not run. */
class CopyFailed extends Error {}

/**
 * Writes the whole record at `dbPath` to BEFORE_UPGRADE_COPY beside it, in place of the copy before.
 * Call it under the write lock, before the first write: a second connection then reads the record
 * exactly as the upgrade found it, and no other process writes the temporary file.
 */
function copyBeforeUpgrade(dbPath: string): void {
  const copy = path.join(path.dirname(dbPath), BEFORE_UPGRADE_COPY);
  const part = `${copy}.part`;
  const dropPart = (): void => {
    for (const file of [part, `${part}-journal`]) rmSync(file, { force: true });
  };
  try {
    // One a cut-short copy left; VACUUM INTO refuses a file that holds anything.
    dropPart();
    const reader = new Database(dbPath, { readonly: true });
    try {
      reader.query("VACUUM INTO ?").run(part);
    } finally {
      reader.close();
    }
    renameSync(part, copy);
  } catch (error) {
    try {
      dropPart();
    } catch {
      // The next copy tries again; what stopped this one is the error to report.
    }
    throw new CopyFailed(`tmb could not copy ${dbPath} to ${copy} before upgrading it (${describe(error)}), so the record is not upgraded and is unchanged`);
  }
}

/**
 * Runs every schema step the database still lacks in one transaction, so it is never left
 * between versions, after copying a record that already holds a schema. The version is read again
 * under the write lock: another process may have upgraded the file since it was first read.
 */
function upgrade(db: Database, dbPath: string, writer: ShapeWriter): void {
  db.transaction(() => {
    const { user_version: from } = db.query("PRAGMA user_version").get() as { user_version: number };
    if (from >= SCHEMA_VERSION) return;
    if (from > 0) copyBeforeUpgrade(dbPath);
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

/** Space in the record's file is given back to the disk once it is at least this many bytes and this share of the file. */
const SPARE_BYTES = 8 * 1024 * 1024;
const SPARE_SHARE = 0.1;
/** What a compaction can take on the disk, in sizes of the record's file: the second copy SQLite makes, and the -wal file that copy goes through. */
const COMPACTION_SIZES = 2;

/** The bytes this user can still write on the disk of `folder`; null when the system does not say. */
function freeRoomOf(folder: string): number | null {
  try {
    const { blocks, bavail, bsize } = statfsSync(folder);
    return blocks > 0 ? bavail * bsize : null;
  } catch {
    return null;
  }
}

/**
 * Gives the space the record no longer uses back to the disk, as after an upgrade that packed the log's entries. It reads three numbers of
 * the file's header and the file's size, and goes on only for much space. It never waits for another process: when one holds the record, the
 * record stays as it is, still good to use, and a later open tries again. So it does when the disk has too little room, which it asks first:
 * a try that runs out of room takes as long as a compaction, and leaves a large -wal file for a while.
 */
function compact(db: Database, dbPath: string, freeRoom: (folder: string) => number | null): void {
  const { pages, free, pageSize } = db.query("SELECT (SELECT page_count FROM pragma_page_count) AS pages, (SELECT freelist_count FROM pragma_freelist_count) AS free, (SELECT page_size FROM pragma_page_size) AS pageSize").get() as {
    pages: number;
    free: number;
    pageSize: number;
  };
  const fileBytes = statSync(dbPath).size;
  const isMuch = (bytes: number): boolean => bytes >= SPARE_BYTES && bytes >= fileBytes * SPARE_SHARE;
  const vacuums = isMuch(free * pageSize) && (freeRoom(path.dirname(dbPath)) ?? Infinity) >= fileBytes * COMPACTION_SIZES;
  // A compaction that a reader kept from reaching the file leaves the file longer than the pages it counts.
  if (!vacuums && !isMuch(fileBytes - pages * pageSize)) return;
  db.run("PRAGMA busy_timeout = 0");
  try {
    if (vacuums) db.run("VACUUM");
    db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch (error) {
    if (!(error instanceof SQLiteError)) throw error;
  } finally {
    db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  }
}

/** Fills the model names this tmb can tell; a record locked or not writable now keeps them for its next open, as nothing else waits for them. */
function fillModelNames(store: Store): void {
  try {
    store.models.fillUnknownParts();
  } catch (error) {
    if (!isBusy(error) && !isReadOnly(error)) throw error;
  }
}

/**
 * Opens the record database at `dbPath`. With `create`, a missing file is made and
 * given the current schema; a database an older tmb made is copied beside itself, then upgraded. Refuses a missing file without `create`, an empty file without `create`, a file that is not
 * a readable tmb database, one whose open needs a write it may not make, an older one it cannot copy, and a database made by a newer tmb, naming the tmb that wrote it.
 * `writer` signs a shape this open writes; the running tmb unless given.
 * `compacts` lets this open give space the record no longer uses back to the disk, which takes about half a second for 150 MB. Only three opens
 * do: the tool server's, the dashboard's and a sync's, by the syncer's poll or `tmb sync`. No hook does, as its host waits for it with a time limit, and neither does any other command: it upgrades a record and leaves the space to the next of the three.
 * `freeRoom` gives the free bytes on the disk of a folder, null when it cannot tell; the system's answer unless given.
 */
export function openStore(dbPath: string, options: { create: boolean; writer?: ShapeWriter; compacts?: boolean; freeRoom?: (folder: string) => number | null }): OpenResult {
  if (!existsSync(dbPath) && !options.create) return failed("missing", `no tmb database at ${dbPath}`);

  let db: Database;
  try {
    db = new Database(dbPath, { create: options.create, readwrite: true, strict: true });
  } catch (error) {
    return threw(dbPath, error, `cannot open ${dbPath}: ${describe(error)}`);
  }

  try {
    db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    let header: { version: number; tables: number };
    try {
      header = readHeader(db);
    } catch (error) {
      db.close();
      return threw(dbPath, error, `${dbPath} is not a readable SQLite database: ${describe(error)}`);
    }

    if (header.version > SCHEMA_VERSION) {
      const writer = readShapeWriter(db);
      db.close();
      return failed("newer", newerRecordMessage(dbPath, header.version, writer), writer);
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
    if (header.version < SCHEMA_VERSION) upgrade(db, dbPath, options.writer ?? currentWriter());
    db.run("PRAGMA foreign_keys = ON");
    if (options.compacts === true) compact(db, dbPath, options.freeRoom ?? freeRoomOf);
    const store = new Store(db);
    fillModelNames(store);
    return { ok: true, store };
  } catch (error) {
    db.close();
    if (error instanceof CopyFailed && !DAMAGED.test(error.message) && unwritableOf(dbPath) === null) {
      return failed("unwritable", `${error.message}. To fix it, free space on its disk and make sure tmb can write in ${path.dirname(dbPath)}, then try again`);
    }
    return threw(dbPath, error, `cannot use ${dbPath}: ${describe(error)}`);
  }
}
