// When a file a host keeps for an agent was last written: what a host's "last activity" is read from.
// Only a file's times are read, never its content.
import { type Dirent, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** The environment a host's own folder is found from. */
export type HostEnv = Readonly<Record<string, string | undefined>>;

/** The user's home folder. */
export const homeFolder = (env: HostEnv): string => env.HOME || env.USERPROFILE || homedir();

/** The host's folder: the one its variable names, else `name` in the user's home folder, or that folder itself when `name` is empty. */
export function hostFolder(env: HostEnv, variable: string, name: string): string {
  return env[variable]?.trim() || path.join(homeFolder(env), name);
}

/** What a folder holds; nothing when it is missing or cannot be read. */
export function entriesIn(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** When the newest of `files` was last written; null when none can be read. */
export function lastWrite(files: readonly string[]): Date | null {
  let newest: Date | null = null;
  for (const file of files) {
    try {
      const { mtime } = statSync(file);
      if (newest === null || mtime > newest) newest = mtime;
    } catch {
      // A file that is not there says nothing.
    }
  }
  return newest;
}

/** A session's id as the listing keys it: in lower case, because some file systems ignore case. The file read decides. */
export const sessionKey = (hostSessionId: string): string => hostSessionId.toLowerCase();

/** Whether an id can stand in a file name as it is, so no id from the record leads out of the host's folder. */
export const isFileNameId = (id: string): boolean => /^[A-Za-z0-9_-]+$/.test(id);
