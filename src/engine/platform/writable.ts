// Whether a database can be written where it lies, and the words for one that cannot: the record
// and the code graph say them the same way.
import { accessSync, constants, existsSync } from "node:fs";
import path from "node:path";

/** The first of a database file's folder, the file and SQLite's side files that may not be written, else null. */
export function unwritableOf(file: string): { target: string; error: unknown } | null {
  for (const target of [path.dirname(file), file, `${file}-wal`, `${file}-shm`]) {
    if (!existsSync(target)) continue;
    try {
      accessSync(target, constants.W_OK);
    } catch (error) {
      return { target, error };
    }
  }
  return null;
}

/** Why `target` stops the work and what to do about it; `said` is what the system or SQLite said. */
export function notWritableParts(target: string, said: string): { reason: string; fix: string } {
  return { reason: `${target} is not writable (${said})`, fix: `make it writable, as with \`chmod u+w ${target}\`` };
}
