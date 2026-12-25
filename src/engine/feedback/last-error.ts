// The last error a tmb command gave on this machine, kept beside the drafts so `tmb feedback`
// can put it in a report while it is recent.
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanMessageOf, withoutKeys } from "../platform/index.ts";
import { draftsDir, writeAtomic } from "./drafts.ts";

/** The last error a tmb command gave on this machine, kept so `tmb feedback` can report it. */
export type LastError = { at: string; command: string; message: string; stack: string | null };

/** A last error older than this is not put in a report: it is likely not what the person means. */
export const LAST_ERROR_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function lastErrorFile(stateDir: string): string {
  return path.join(draftsDir(stateDir), "last-error.json");
}

/** Keeps the error a command failed with, cleaned of anything that may be a key, as it may quote a typed argument (trustmybot/tmb#1059); best effort, as it must never hide the error itself. */
export function keepLastError(stateDir: string, error: LastError): void {
  try {
    // A thrown value's parts can be of any shape, whatever their type says.
    const cleaned: LastError = { at: error.at, command: withoutKeys(error.command), message: cleanMessageOf(error.message), stack: typeof error.stack === "string" ? withoutKeys(error.stack) : null };
    writeAtomic(lastErrorFile(stateDir), JSON.stringify(cleaned, null, 2) + "\n");
  } catch {
    // A state folder that cannot be written loses only this note.
  }
}

/** The last error, when it is recent; null otherwise. */
export function recentLastError(stateDir: string, now: Date): LastError | null {
  try {
    const error = JSON.parse(readFileSync(lastErrorFile(stateDir), "utf8")) as LastError;
    const age = now.getTime() - Date.parse(error.at);
    return Number.isFinite(age) && age >= 0 && age <= LAST_ERROR_MAX_AGE_MS ? error : null;
  } catch {
    return null;
  }
}
