// The program a project runs: the one its host wiring calls (docs/architecture/ENGINE.md rule 1).
// tmb reads it from the wiring, never from the record: the record's `program` rows keep only the
// history of what wired the project, for the version a refresh starts from.
import { statSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../adapters/index.ts";
import { hostsSetUp, PROJECT_DIR_NAME, programOfCommand, readProjectSettings, type Settings } from "../../engine/index.ts";

/** The program the project's wiring calls, by name, and the command it runs it with. */
export type WiredProgram = { program: string; command: string[] };

/**
 * The program the project's wiring calls: from the first host the settings name, in `host_roles`
 * order, whose adapter reads a wired command. A host whose entry other projects share counts only when
 * no other host is wired: an init elsewhere changes that entry, and moves no project's own wiring. When the settings name no host, as in a
 * project wired before its hosts were set or not yet moved to config.toml, every adapter is asked
 * in `adapters` order. Null when none reads a command.
 */
export function wiredProgram(projectDir: string, adapters: readonly HostAdapter[], settings: Settings): WiredProgram | null {
  const ids = hostsSetUp(settings);
  const asked = ids.length === 0 ? adapters : ids.flatMap((id) => adapters.filter((adapter) => adapter.id === id));
  let shared: WiredProgram | null = null;
  for (const adapter of asked) {
    const command = adapter.wiredCommand?.(projectDir) ?? null;
    if (command === null || command.length === 0) continue;
    const wired = { program: programOfCommand(command), command };
    if (adapter.sharesWiring?.(projectDir) !== true) return wired;
    shared ??= wired;
  }
  return shared;
}

/**
 * `wiredProgram` for a project folder, reading its settings from its config.toml alone. It never
 * opens the record: opening it would upgrade a record at an older schema before the command runs.
 * Null when the folder holds no project folder, when config.toml does not parse, or on any other
 * error. Never throws.
 */
export function wiredProgramAt(projectDir: string, adapters: readonly HostAdapter[]): WiredProgram | null {
  try {
    if (!(statSync(path.join(projectDir, PROJECT_DIR_NAME), { throwIfNoEntry: false })?.isDirectory() ?? false)) return null;
    return wiredProgram(projectDir, adapters, readProjectSettings(projectDir));
  } catch {
    return null;
  }
}
