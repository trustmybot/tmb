// A record one schema step behind this tmb's, for a test of a module above the engine that checks a
// command leaves it unupgraded, so the test imports no engine source.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { projectDbPath } from "../../src/engine/index.ts";
import { runStep, SCHEMA_STEPS } from "../../src/engine/record/schema.ts";

/** Makes the record of the project at `dir`, which holds none, one schema step behind; returns its database file and version. */
export function makeOlderRecord(dir: string): { path: string; version: number } {
  const file = projectDbPath(dir);
  const version = SCHEMA_STEPS.length - 1;
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  for (const step of SCHEMA_STEPS.slice(0, version)) runStep(db, step);
  db.run(`PRAGMA user_version = ${version}`);
  db.close();
  return { path: file, version };
}

/** Runs the one schema step that takes a database from the version before `version` to it; the caller sets the user_version. */
export function runStepTo(db: Database, version: number): void {
  runStep(db, SCHEMA_STEPS[version - 1]!);
}

/** Runs every schema step from the one to `version` to the newest; the caller sets the user_version. */
export function runStepsFrom(db: Database, version: number): void {
  for (const step of SCHEMA_STEPS.slice(version - 1)) runStep(db, step);
}
