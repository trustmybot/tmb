// A record a newer tmb has reshaped: the words that refuse it, and the check an open store makes
// before each write (trustmybot/tmb#827).
import type { Database } from "bun:sqlite";
import { runningProgram, upgradeAdvice, version as tmbVersion } from "../platform/index.ts";
import { SCHEMA_VERSION } from "./schema.ts";

/** The key under which the record names the tmb that wrote its shape. */
export const SHAPE_WRITER_KEY = "shape_writer";

/** A tmb as it signs a shape it wrote: its version and the program it ran as. */
export type ShapeWriter = { version: string; program: string };

/** The tmb a newer database names as the writer of its shape; null when it names none. */
export function readShapeWriter(db: Database): ShapeWriter | null {
  try {
    const row = db.query("SELECT value FROM meta WHERE key = ?").get(SHAPE_WRITER_KEY) as { value: string } | null;
    if (!row) return null;
    const writer = JSON.parse(row.value) as Partial<ShapeWriter>;
    return typeof writer.version === "string" && typeof writer.program === "string" ? { version: writer.version, program: writer.program } : null;
  } catch {
    return null;
  }
}

/** The refusal of a record at schema `version`, above what this tmb reads; `writer` is the tmb that wrote its shape, when it says. */
export function newerRecordMessage(dbPath: string, version: number, writer: ShapeWriter | null): string {
  const by = writer === null ? "made by a newer tmb" : `made by a newer tmb (${writer.program} ${writer.version} wrote it)`;
  // Names a command the person can run, never a version: the writer may be a build no channel offers.
  const running = runningProgram(tmbVersion);
  const upgrade = upgradeAdvice(running, tmbVersion);
  const remedy = writer === null || writer.program === running.name ? `; ${upgrade}` : `; run ${writer.program} in this project, or ${upgrade}`;
  return `${dbPath} has schema version ${version}, ${by}; this tmb (${tmbVersion}) reads up to version ${SCHEMA_VERSION}${remedy}`;
}

/** A call refused because a newer tmb reshaped the record: at a write after this store opened it, or at the open. */
export class NewerRecordError extends Error {
  override name = "NewerRecordError";
}

/**
 * Refuses when the record's schema version is above this tmb's. It runs inside the write
 * transaction, after the write lock is taken: the upgrade takes the same lock, so a reshape
 * cannot land between this check and the write.
 */
export function assertRecordNotNewer(db: Database): void {
  const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
  if (version <= SCHEMA_VERSION) return;
  throw new NewerRecordError(
    // Only this write is refused: a call may have written before it, while the record was still this tmb's.
    `${newerRecordMessage(db.filename, version, readShapeWriter(db))}. This write was refused; anything written before it stays`,
  );
}
