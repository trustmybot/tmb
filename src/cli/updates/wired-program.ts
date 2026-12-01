// The program a project runs: the one its host wiring calls (docs/architecture/ENGINE.md rule 1).
// tmb reads it from the wiring, never from the record: the record's `program` rows keep only the
// history of what wired the project, for the version a refresh starts from.
import { statSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../adapters/index.ts";
import { PROJECT_DIR_NAME, programName, programOf, readProjectSettings, type Settings, version } from "../../engine/index.ts";

/** The program the project's wiring calls, by name, and the command it runs it with. */
export type WiredProgram = { program: string; command: string[] };

/** The name every tmb program's file starts with; another first word, such as `bun` from source, is plain tmb. */
const PROGRAM_PREFIX = "tmb";

/**
 * The program a wired command runs: its first word's program, named by its file name alone, or plain
 * tmb when that word is no tmb program. Never by the running tmb's version: under tmb-local, a
 * project wired to tmb is still tied to tmb.
 */
function programNameOf(command: readonly string[]): string {
  const file = command[0]!;
  return path.basename(file).startsWith(PROGRAM_PREFIX) ? programOf(file, version).name : programName("stable");
}

/**
 * The program the project's wiring calls: from the first host the settings name, `host` then the
 * `host_roles` keys, whose adapter reads a wired command. When the settings name no host, as in a
 * project wired before its hosts were set or not yet moved to config.toml, every adapter is asked
 * in `adapters` order. Null when none reads a command.
 */
export function wiredProgram(projectDir: string, adapters: readonly HostAdapter[], settings: Settings): WiredProgram | null {
  const ids = [...new Set([...(settings.host === null ? [] : [settings.host]), ...Object.keys(settings.host_roles ?? {})])];
  const asked = ids.length === 0 ? adapters : ids.flatMap((id) => adapters.filter((adapter) => adapter.id === id));
  for (const adapter of asked) {
    const command = adapter.wiredCommand?.(projectDir) ?? null;
    if (command !== null && command.length > 0) return { program: programNameOf(command), command };
  }
  return null;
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
