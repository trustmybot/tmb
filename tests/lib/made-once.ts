// What many tests start from, such as a repo with its first commit, made once per test process by the
// code under test, then copied for each test: a copy takes a few milliseconds, the making far longer.
import { cpSync, existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const made = new Map<string, { folder: string; value: unknown }>();

/**
 * The folder `make` filled for `key`, and what it returned. It is under the run's state folder
 * (isolate-state.ts), which the run removes. A test copies it and never writes it, so `make` leaves
 * no path of the folder in a file a test reads, or the caller puts the copy's own path there.
 */
export function madeOnce<T>(key: string, make: (folder: string) => T): { folder: string; value: T } {
  let kept = made.get(key);
  if (kept === undefined || !existsSync(kept.folder)) {
    const folder = realpathSync(mkdtempSync(path.join(process.env.TMB_STATE_DIR ?? tmpdir(), "made-")));
    kept = { folder, value: make(folder) };
    made.set(key, kept);
  }
  return kept as { folder: string; value: T };
}

/** Fills `dir` with a copy of the folder `make` filled for `key`, and returns what `make` returned. */
export function copyMade<T>(key: string, dir: string, make: (folder: string) => T): T {
  const { folder, value } = madeOnce(key, make);
  cpSync(folder, dir, { recursive: true });
  return value;
}
