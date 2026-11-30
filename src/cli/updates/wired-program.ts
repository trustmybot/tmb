// The program a project runs: the one its host wiring calls (docs/architecture/ENGINE.md rule 1).
// tmb reads it from the wiring, never from the record: the record's `program` rows keep only the
// history of what wired the project, for the version a refresh starts from.
import path from "node:path";
import type { HostAdapter } from "../../adapters/index.ts";
import { openProjectStore, programOf, readSettings, type Settings, version } from "../../engine/index.ts";

/** The program the project's wiring calls, by name, and the command it runs it with. */
export type WiredProgram = { program: string; command: string[] };

/** The name every tmb program's file starts with; another first word, such as `bun` from source, is plain tmb. */
const PROGRAM_PREFIX = "tmb";

/** The program a wired command runs: its first word's program, or plain tmb when that word is no tmb program. */
function programNameOf(command: readonly string[]): string {
  const file = command[0]!;
  return path.basename(file).startsWith(PROGRAM_PREFIX) ? programOf(file, version).name : programOf(null, version).name;
}

/**
 * The program the project's wiring calls: from the first host the settings name, `host` then the
 * `host_roles` keys, whose adapter reads a wired command. Null when none does.
 */
export function wiredProgram(projectDir: string, adapters: readonly HostAdapter[], settings: Settings): WiredProgram | null {
  const ids = [...new Set([...(settings.host === null ? [] : [settings.host]), ...Object.keys(settings.host_roles ?? {})])];
  for (const id of ids) {
    const command = adapters.find((adapter) => adapter.id === id)?.wiredCommand?.(projectDir) ?? null;
    if (command !== null && command.length > 0) return { program: programNameOf(command), command };
  }
  return null;
}

/** `wiredProgram` for a project folder, reading its settings from its record. Null when there is no record, or on any error. Never throws. */
export function wiredProgramAt(projectDir: string, adapters: readonly HostAdapter[]): WiredProgram | null {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return null;
    try {
      return wiredProgram(projectDir, adapters, readSettings(opened.store));
    } finally {
      opened.store.close();
    }
  } catch {
    return null;
  }
}
