// The setup the store-*.test.ts files share: a fresh database file per test, the actors they write as, and ways to look at the tables.
import { afterEach, beforeEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { PROJECTION_TABLES } from "../../../../src/engine/record/schema.ts";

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

/** Opens or creates the test's database, throwing its error when it cannot. */
export function openTestStore(): Store {
  const result = openStore(dbPath, { create: true });
  if (!result.ok) throw result.error;
  return result.store;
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

export function snapshot(db: Database): Record<string, unknown[]> {
  const tables: Record<string, unknown[]> = {};
  for (const table of PROJECTION_TABLES) tables[table] = db.query(`SELECT * FROM ${table} ORDER BY id`).all();
  tables.search = db.query("SELECT * FROM search ORDER BY record_id").all();
  return tables;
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
