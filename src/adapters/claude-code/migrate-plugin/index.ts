// The one-way migration from a plugin project: copies the records of the tmb plugin for
// Claude Code, from its database at schema version 76, into a tmb record. The plugin's file
// is never opened for writing: a copy of it is read. Dropped features' records stay behind.
export { findPluginDb, MigrationError, PLUGIN_DB_RELATIVE, PLUGIN_SCHEMA_VERSION } from "./plugin-db.ts";
export type { MigrationCounts, MigrationResult } from "./copy.ts";
export { migratePluginProject, migratePluginWorkspace, type WorkspaceMigration } from "./migrate.ts";

/** The audit entry that records a migration: the source, the counts and the id map. */
export { PLUGIN_IMPORT } from "../../../engine/index.ts";
