// The plugin's database: where a project keeps it, a readable copy of it at the schema this tool
// reads, and the repos its issues name.
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** The plugin schema this tool reads: the last one the plugin shipped before tmb. */
export const PLUGIN_SCHEMA_VERSION = 76;

/** Where the plugin keeps a project's database, relative to the folder it serves. */
export const PLUGIN_DB_RELATIVE = path.join(".claude", "tmb", "trajectory.db");

/** The plugin's issue that parents its own system-level records, not the Human's work. */
export const SYSTEM_ISSUE_ID = -1;

export class MigrationError extends Error {
  override name = "MigrationError";
}

/** The plugin database for a project: the nearest `.claude/tmb/trajectory.db` in it or a folder above it. */
export function findPluginDb(projectDir: string): string | null {
  for (let dir = path.resolve(projectDir); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, PLUGIN_DB_RELATIVE);
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
    if (path.dirname(dir) === dir) return null;
  }
}

/** Copies the database and its write-ahead log to a scratch folder, so reading it can never change the original. */
function readableCopy(dbPath: string): { db: Database; cleanup: () => void } {
  const scratch = mkdtempSync(path.join(tmpdir(), "tmb-migrate-"));
  const copy = path.join(scratch, "plugin.db");
  try {
    copyFileSync(dbPath, copy);
    if (existsSync(`${dbPath}-wal`)) copyFileSync(`${dbPath}-wal`, `${copy}-wal`);
    const db = new Database(copy, { readwrite: true, create: false, strict: true });
    return {
      db,
      cleanup: () => {
        db.close();
        rmSync(scratch, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true });
    throw new MigrationError(`cannot read ${dbPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function hasTable(db: Database, name: string): boolean {
  return db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== null;
}

function pluginMeta(db: Database, dbPath: string): { schemaVersion: number; pluginVersion: string | null } {
  if (!hasTable(db, "plugin_meta")) throw new MigrationError(`${dbPath} is not a tmb plugin database: it has no plugin_meta table`);
  const row = db.query("SELECT schema_version, plugin_version FROM plugin_meta WHERE id = 1").get() as
    | { schema_version: number; plugin_version: string }
    | null;
  if (!row) throw new MigrationError(`${dbPath} has no schema version in plugin_meta`);
  return { schemaVersion: row.schema_version, pluginVersion: row.plugin_version || null };
}

/**
 * The repo whose records to carry: one plugin database often serves several repos. With
 * one named repo or none in the issues, no choice is needed; otherwise `wanted`, or the
 * project folder's name when it is one of them.
 */
export function chooseRepo(db: Database, wanted: string | undefined, projectDir: string): string | null {
  const repos = (db.query("SELECT DISTINCT repo FROM issues WHERE repo IS NOT NULL AND id <> ? ORDER BY repo").all(SYSTEM_ISSUE_ID) as { repo: string }[]).map(
    (row) => row.repo,
  );
  if (wanted !== undefined) {
    if (!repos.includes(wanted)) {
      throw new MigrationError(`the plugin database has no issues in repo ${JSON.stringify(wanted)}; its repos are ${repos.join(", ") || "none"}`);
    }
    return wanted;
  }
  if (repos.length <= 1) return repos[0] ?? null;
  const folder = path.basename(path.resolve(projectDir));
  if (repos.includes(folder)) return folder;
  throw new MigrationError(`the plugin database serves several repos (${repos.join(", ")}); name one with --repo`);
}

/** Opens a readable copy of a plugin database at the schema this tool reads, and hands it to `use`. */
export function withPluginDb<T>(pluginDbPath: string, use: (db: Database, from: string, pluginVersion: string | null) => T): T {
  const from = path.resolve(pluginDbPath);
  if (!statSync(from, { throwIfNoEntry: false })?.isFile()) throw new MigrationError(`no plugin database at ${from}`);
  const { db, cleanup } = readableCopy(from);
  try {
    const { schemaVersion, pluginVersion } = pluginMeta(db, from);
    if (schemaVersion !== PLUGIN_SCHEMA_VERSION) {
      const advice =
        schemaVersion < PLUGIN_SCHEMA_VERSION
          ? "open a Claude Code session with the plugin in the project once to upgrade it, then migrate"
          : "this tmb reads only that version";
      throw new MigrationError(`${from} has plugin schema version ${schemaVersion}; the migration reads version ${PLUGIN_SCHEMA_VERSION}: ${advice}`);
    }
    return use(db, from, pluginVersion);
  } finally {
    cleanup();
  }
}

/** The plugin's repos, by the names its issues give them. */
export function pluginRepos(db: Database): string[] {
  return (db.query("SELECT DISTINCT repo FROM issues WHERE repo IS NOT NULL AND id <> ? ORDER BY repo").all(SYSTEM_ISSUE_ID) as { repo: string }[]).map(
    (row) => row.repo,
  );
}
