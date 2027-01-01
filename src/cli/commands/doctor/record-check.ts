// The project's record check: whether the record opens, has a shape this tmb reads and passes
// SQLite's check, and its repair after the Human's yes (trustmybot/tmb#160). It also holds the
// project finding, the one-line error, the record test and the read-only reader the other project checks share.
import { Database } from "bun:sqlite";
import { existsSync, renameSync, rmSync, statSync } from "node:fs";
import { cleanMessageOf, configFilePath, defaultSettings, projectDbPath, readSettings, runningName, SCHEMA_VERSION, SettingError, type Settings, SHAPE_WRITER_KEY, Store, unwritableRecord } from "../../../engine/index.ts";
import type { DoctorEnv, Finding } from "./types.ts";

export const finding = (check: string, rest: Omit<Finding, "check" | "scope">): Finding => ({ check, scope: "project", ...rest });

export function oneLine(error: unknown): string {
  return cleanMessageOf(error).replace(/\s+/g, " ").trim();
}

export function holdsRecord(dir: string): boolean {
  return statSync(projectDbPath(dir), { throwIfNoEntry: false })?.isFile() ?? false;
}

/** What `read` makes of the project's record, read only; `none` when the record cannot be read at this shape. */
export function fromRecord<T>(projectDir: string, none: T, read: (store: Store) => T): T {
  let db: Database;
  try {
    db = new Database(projectDbPath(projectDir), { readonly: true });
  } catch {
    return none;
  }
  try {
    const version = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version !== SCHEMA_VERSION) return none;
    return read(new Store(db));
  } catch {
    return none;
  } finally {
    db.close();
  }
}

/** What the record check learned, for the checks that read the record next. */
export type RecordState = { store: Store; settings: Settings } | { store: null; why: string };

function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
}

/** Moves the record and its WAL files aside under `suffix`; returns where the record went. */
function moveAside(dbPath: string, suffix: string): string {
  const aside = `${dbPath}.${suffix}`;
  renameSync(dbPath, aside);
  for (const extra of ["-wal", "-shm"]) if (existsSync(`${dbPath}${extra}`)) renameSync(`${dbPath}${extra}`, `${aside}${extra}`);
  return aside;
}

/**
 * Repairs a record SQLite can still open: copies every page it can read into a new file, checks
 * the copy, then puts it in place and keeps the old file beside it. Returns what it did.
 */
export function repairRecord(dbPath: string, now: Date): string {
  const recovered = `${dbPath}.recovered-${stamp(now)}`;
  rmSync(recovered, { force: true });
  try {
    const db = new Database(dbPath, { readonly: true });
    try {
      db.run(`VACUUM INTO '${recovered.replace(/'/g, "''")}'`);
    } finally {
      db.close();
    }
    const copy = new Database(recovered, { readonly: true });
    try {
      const check = (copy.query("PRAGMA quick_check").get() as { quick_check: string }).quick_check;
      if (check !== "ok") throw new Error(`the copy fails SQLite's check too: ${check}`);
    } finally {
      copy.close();
    }
  } catch (error) {
    rmSync(recovered, { force: true });
    return `Could not repair the record: ${oneLine(error)}. It is unchanged. Move it away to keep it, then \`${runningName()} init\` makes a new one.`;
  }
  const aside = moveAside(dbPath, `broken-${stamp(now)}`);
  renameSync(recovered, dbPath);
  return `Repaired the record: what SQLite could read is in ${dbPath}, and the damaged file is kept as ${aside}.`;
}

export function recordCheck(env: DoctorEnv, projectDir: string): { finding: Finding; state: RecordState } {
  const dbPath = projectDbPath(projectDir);
  const name = env.program.name;
  const broken = (summary: string, fix: Finding["fix"]): { finding: Finding; state: RecordState } => ({
    finding: finding("record", { status: "fail", summary, fix }),
    state: { store: null, why: "the record cannot be read" },
  });
  const moveFix = {
    say: `move it away to keep it, then \`${name} init\` makes a new record`,
    ask: `Move the record aside, so \`${name} init\` can make a new one?`,
    about: "move-aside",
    label: "Move the record aside",
    detail: `Keep the unreadable record under another name, so \`${name} init\` can make a new one`,
    where: dbPath,
    touches: [dbPath],
    rewritesRecord: true as const,
    apply: () => `Moved the record to ${moveAside(dbPath, `broken-${stamp(env.now())}`)}. Run \`${name} init\` to make a new one.`,
  };
  // A record tmb may not write is healthy, so it is never offered to be moved aside.
  const threw = (error: unknown, summary: string): { finding: Finding; state: RecordState } => {
    const unwritable = unwritableRecord(dbPath, error);
    if (unwritable === null) return broken(summary, moveFix);
    return { finding: finding("record", { status: "fail", summary: unwritable.reason, fix: { say: unwritable.fix } }), state: { store: null, why: "the record cannot be opened" } };
  };
  let db: Database;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch (error) {
    return threw(error, `${dbPath} cannot be opened: ${oneLine(error)}`);
  }
  let version: number;
  try {
    version = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    const tables = (db.query("SELECT count(*) AS n FROM sqlite_master").get() as { n: number }).n;
    if (version === 0 && tables > 0) {
      db.close();
      return broken(`${dbPath} is a SQLite database but not a tmb record`, { say: "move it away; tmb did not write it, so tmb leaves it alone" });
    }
  } catch (error) {
    db.close();
    return threw(error, `${dbPath} is not a readable SQLite database: ${oneLine(error)}`);
  }
  let writer: { program: string; version: string } | null = null;
  try {
    const row = db.query("SELECT value FROM meta WHERE key = ?").get(SHAPE_WRITER_KEY) as { value: string } | null;
    const parsed = row ? (JSON.parse(row.value) as Partial<{ program: string; version: string }>) : null;
    if (typeof parsed?.program === "string" && typeof parsed.version === "string") writer = { program: parsed.program, version: parsed.version };
  } catch {
    // An older shape keeps no writer.
  }
  const by = writer === null ? "" : `, written by ${writer.program} ${writer.version}`;
  if (version > SCHEMA_VERSION) {
    db.close();
    const use = writer !== null && writer.program !== name ? `run \`${writer.program}\` in this project, or ` : "";
    return {
      finding: finding("record", {
        status: "fail",
        summary: `the record has shape ${version}${by}; ${name} ${env.version} reads up to shape ${SCHEMA_VERSION}`,
        fix: { say: `${use}update this program: \`${name} update\`` },
      }),
      state: { store: null, why: `a newer tmb reshaped the record` },
    };
  }
  let check: string;
  try {
    check = (db.query("PRAGMA quick_check").get() as { quick_check: string }).quick_check;
  } catch (error) {
    check = oneLine(error);
  }
  if (check !== "ok") {
    db.close();
    return broken(`the record is damaged: ${check}`, {
      say: `repair it with \`${name} doctor --fix\``,
      ask: "Repair the record? tmb copies what SQLite can read into a new file and keeps the damaged one beside it.",
      about: "repair",
      label: "Repair the record",
      detail: "Copy what SQLite can read into a new file and keep the damaged one beside it",
      where: dbPath,
      touches: [dbPath],
      rewritesRecord: true,
      apply: () => repairRecord(dbPath, env.now()),
    });
  }
  if (version < SCHEMA_VERSION) {
    db.close();
    return {
      finding: finding("record", { status: "ok", summary: `readable, shape ${version}${by}; the next tmb command upgrades it to shape ${SCHEMA_VERSION}` }),
      state: { store: null, why: `the record has an older shape, which the next tmb command upgrades` },
    };
  }
  const store = new Store(db);
  try {
    return { finding: finding("record", { status: "ok", summary: `readable, shape ${version}${by}` }), state: { store, settings: readSettings(store) } };
  } catch (error) {
    if (!(error instanceof SettingError)) {
      store.close();
      return broken(`the record's settings cannot be read: ${oneLine(error)}`, undefined);
    }
    // The config file does not parse: one finding names its file and line, and the checks that
    // read the record still run, on the default settings.
    return {
      finding: finding("record", { status: "fail", summary: `readable, shape ${version}${by}, but the settings cannot be read, so the checks below use the defaults: ${oneLine(error)}`, fix: { say: `fix that line in ${configFilePath(store.folder)}, or ask the user to` } }),
      state: { store, settings: defaultSettings() },
    };
  }
}
