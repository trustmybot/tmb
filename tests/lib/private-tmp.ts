// code-graph runs its type tools only from a state folder that no other user can write to, nor to any
// folder above it, and many tests keep a state folder under os.tmpdir(), which on Linux is /tmp,
// every user's. So a test run moves TMPDIR under the user's cache folder when it must.
import { mkdirSync, mkdtempSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

export type FolderAccess = { uid: number; gid: number; mode: number };

/**
 * Whether no user but `user` and root can write to the last of `folders`, given from the root down,
 * or to any above it: code-graph's rule for a state folder. The sticky bit does not count. A group
 * may write where it is the user's private one or a folder above lets nobody else through.
 */
export function onlyUserWrites(folders: readonly FolderAccess[], user: number): boolean {
  let closed = false;
  for (const { uid, gid, mode } of folders) {
    const privateGroup = gid === user;
    if ((uid !== user && uid !== 0) || (mode & 0o002) !== 0) return false;
    if ((mode & 0o020) !== 0 && !privateGroup && !closed) return false;
    closed ||= (mode & 0o001) === 0 && !((mode & 0o010) !== 0 && !privateGroup);
  }
  return true;
}

function isPrivate(folder: string): boolean {
  const user = process.getuid?.();
  // code-graph checks nothing on Windows.
  if (user === undefined) return true;
  const chain = [realpathSync(folder)];
  while (path.dirname(chain[0]!) !== chain[0]) chain.unshift(path.dirname(chain[0]!));
  return onlyUserWrites(chain.map((each) => statSync(each)), user);
}

/**
 * Points TMPDIR, of this process and those it starts, at a new private folder when the system's
 * temporary folder is not the user's alone, and returns it for the caller to remove; null when
 * TMPDIR stays, also when no private folder can be made.
 */
export function usePrivateTmp(): string | null {
  if (isPrivate(tmpdir())) return null;
  for (const base of [process.env.XDG_CACHE_HOME, path.join(homedir(), ".cache")]) {
    if (!base) continue;
    try {
      mkdirSync(base, { recursive: true });
      if (!isPrivate(base)) continue;
      const made = mkdtempSync(path.join(base, "tmb-test-tmp-"));
      process.env.TMPDIR = made;
      // The downloaded tools outlive the run, as they do in a private temporary folder.
      process.env.TMB_TOOL_CACHE ??= path.join(base, "tmb-test-tool-cache");
      return made;
    } catch {
      // Not writable: the next one.
    }
  }
  return null;
}
