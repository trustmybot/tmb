// Process-level exclusive file locks: a lock file made with O_EXCL holds the holder's pid (and an
// optional note on the next line, such as a start time). A lock left by an ended process is taken
// over through a companion lock, so two processes racing to take over never both win.
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";

/** How long a lock that names no process yet is taken for one just made. */
const LOCK_WRITE_MS = 5_000;

/** Ends the name of the lock a process holds while it takes over the one before the suffix. */
const TAKEOVER_SUFFIX = ".takeover";

/** The holder recorded in a lock file: its process id, and any note written after it. */
export type LockHolder = { pid: number; detail: string | null };

/** Whether a process is alive; EPERM means it is, and belongs to someone else. */
export function isProcessRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** When a process started, in epoch ms, or null when the OS does not say, as on Windows. A process id can be used again: a process that started after a lock was made did not make it. */
export function processStartedAt(pid: number): number | null {
  if (pid === process.pid) return performance.timeOrigin;
  if (process.platform === "win32") return null;
  const said = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 5_000 });
  const at = said.status === 0 ? Date.parse(`${said.stdout.trim()} UTC`) : Number.NaN;
  return Number.isNaN(at) ? null : at;
}

function readLockText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** The holder recorded in `file`, or null when `file` cannot be read or names no process id yet. */
export const readLock = (file: string): LockHolder | null => holderIn(readLockText(file));

function holderIn(text: string): LockHolder | null {
  const [first = "", ...rest] = text.split("\n");
  const pid = Number.parseInt(first, 10);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const detail = rest.join("\n").trim();
  return { pid, detail: detail === "" ? null : detail };
}

/** Whether a live process holds the lock `file`. */
export function isLocked(file: string): boolean {
  return isProcessRunning(Number.parseInt(readLockText(file), 10));
}

/** Whether the holder of the lock `file` ended without letting it go, or is `left` though its process id is alive; false when there is no such lock. */
function isLeft(file: string, left?: (holder: LockHolder) => boolean): boolean {
  const text = readLockText(file);
  const pid = Number.parseInt(text, 10);
  if (Number.isInteger(pid)) {
    if (!isProcessRunning(pid)) return true;
    const holder = left === undefined ? null : holderIn(text);
    return holder !== null && left!(holder);
  }
  // Between its making and its writing, a lock names no one.
  const madeAt = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  return madeAt !== undefined && Date.now() - madeAt >= LOCK_WRITE_MS;
}

/** Makes the lock `file`, naming this process and an optional note; returns what lets it go, or null when the file is there already. */
function makeLock(file: string, detail?: string): (() => void) | null {
  let fd: number;
  try {
    fd = openSync(file, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return null;
  }
  try {
    writeSync(fd, detail === undefined ? String(process.pid) : `${process.pid}\n${detail}`);
  } finally {
    closeSync(fd);
  }
  return () => rmSync(file, { force: true });
}

/**
 * Takes the lock `file`, which names this process (and an optional note on the next line) while it
 * is held; returns what lets it go, or null while another live process — or this process — holds it
 * or takes it over. A lock left by an ended process is taken over, and so is one whose live holder `left`
 * says is not the one that made it.
 */
export function takeLock(file: string, detail?: string, left?: (holder: LockHolder) => boolean): (() => void) | null {
  mkdirSync(path.dirname(file), { recursive: true });
  const made = makeLock(file, detail);
  if (made !== null || !isLeft(file, left)) return made;
  // Only the holder of this second lock deletes a left one, and it looks again first: nobody else can put a
  // new lock in the place of the left one meanwhile, so it never deletes one just made. A crash here leaves
  // the second lock to an ended process, and it is taken over the same way.
  const endTakeover = takeLock(`${file}${TAKEOVER_SUFFIX}`);
  if (endTakeover === null) return null;
  try {
    if (isLeft(file, left)) rmSync(file, { force: true });
    return makeLock(file, detail);
  } finally {
    endTakeover();
  }
}
