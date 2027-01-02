// One run of a test suite at a commit at a time, on this machine: a call that finds the run going on, in this process
// or another, waits for it and takes its result. Two small files stand beside the kept outcomes `file`: `<file>.lock`
// names the process running the suite, and `<file>.last` holds what the last run gave, for the calls that waited for it.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type LockHolder, newId, processStartedAt, readLock, START_ROUNDING_MS, takeLock } from "../platform/index.ts";

/** Why a run gave nothing to compare. */
type Problem = { problem: string };
/** The run a lock names beside its process: when it began, and how long its suite may take; `waits` while it waits for a place to run in (test-places.ts), which has no end of its own. */
type Running = { id: string; at: number; limitMs: number; waits?: true };
/** Told by a run that it waits for a place, and that it got one: its time limit starts then, for the calls that wait for it too. */
export type OnWait = (waits: boolean) => void;
/** What the last run gave. `uncompared` while no comparison has read it, so that a later call may still use it. */
type LastRun<T> = { id: string; uncompared: boolean; result: T | Problem };

/** How often a waiting call looks whether the run ended. */
const POLL_MS = 100;
/** How long past its limit a run may still be stopping before its lock counts as left. */
export const STOPPING_MS = 60_000;

const lockOf = (file: string): string => `${file}.lock`;
const lastOf = (file: string): string => `${file}.last`;

/** Writes `value` as JSON whole, through a temp file, so a reader never meets half of it. */
export function writeWhole(file: string, value: unknown): void {
  writeWholeText(file, JSON.stringify(value));
}

function writeWholeText(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}

function readLast<T extends object>(file: string): LastRun<T> | null {
  try {
    const last = JSON.parse(readFileSync(lastOf(file), "utf8")) as Partial<LastRun<T>> | null;
    return typeof last?.id === "string" && typeof last.result === "object" && last.result !== null ? (last as LastRun<T>) : null;
  } catch {
    return null;
  }
}

function runningOf(holder: LockHolder | null): Running | null {
  try {
    const running = JSON.parse(holder?.detail ?? "null") as Partial<Running> | null;
    return typeof running?.at === "number" && typeof running.limitMs === "number" ? (running as Running) : null;
  } catch {
    return null;
  }
}

/** The result of the last run when no comparison has read it, or null. */
export function uncomparedRun<T extends object>(file: string): T | null {
  const last = readLast<T>(file);
  return last === null || !last.uncompared || "problem" in last.result ? null : (last.result as T);
}

/** Marks the last run's result as compared: only the calls that waited for that run still read it. */
export function markCompared(file: string): void {
  const last = readLast(file);
  if (last?.uncompared) writeWhole(lastOf(file), { ...last, uncompared: false });
}

/**
 * The result of one run of a suite, whose outcomes are kept at `file`: what `kept` finds; else that of a run going on,
 * once it ended; else that of `run`, called here. A run whose process is gone holds nobody up. A wait ends at the run's
 * own limit, with a problem; while that run itself waits for a place, as it says through `OnWait`, the limit has not begun. `keepUncompared` leaves the result for a later call to compare, should this one die.
 */
export async function runOnce<T extends object>(file: string, limitMs: number, keepUncompared: boolean, kept: () => T | null, run: (onWait: OnWait) => Promise<T | Problem>): Promise<T | Problem> {
  // Read before `kept`, so a run that ends from here on is seen by one of the two.
  const seen = readLast(file)?.id;
  const found = kept();
  if (found !== null) return found;
  const lock = lockOf(file);
  /** Since when the lock names no run this can read, or this call began. */
  let unnamedSince = Date.now();
  let checked: string | undefined;
  /** Whether a live process id is no longer the run's: another program has it now, or the run is long past its limit. */
  const left = (holder: LockHolder): boolean => {
    const running = runningOf(holder);
    if (running === null) return false;
    if (!running.waits && Date.now() > running.at + running.limitMs + STOPPING_MS) return true;
    // Asked of the OS once per run: an id given away later is seen as ended first.
    if (running.id === checked) return false;
    const started = processStartedAt(holder.pid);
    if (started !== null && started > running.at + START_ROUNDING_MS) return true;
    checked = running.id;
    return false;
  };
  for (;;) {
    const id = newId();
    const release = takeLock(lock, JSON.stringify({ id, at: Date.now(), limitMs } satisfies Running), left);
    if (release !== null) {
      try {
        const last = readLast<T>(file);
        if (last !== null && last.id !== seen) return last.result;
        const result = await run((waits) => {
          if (runningOf(readLock(lock))?.id !== id) return;
          writeWholeText(lock, `${process.pid}\n${JSON.stringify({ id, at: Date.now(), limitMs, ...(waits && { waits }) } satisfies Running)}`);
        });
        writeWhole(lastOf(file), { id, uncompared: keepUncompared && !("problem" in result), result } satisfies LastRun<T>);
        return result;
      } finally {
        // A run long past its limit may have lost the lock to another.
        if (runningOf(readLock(lock))?.id === id) release();
      }
    }
    const holder = readLock(lock);
    const running = runningOf(holder);
    if (running !== null) unnamedSince = Date.now();
    const rest = running?.waits ? POLL_MS : (running === null ? unnamedSince + limitMs : running.at + running.limitMs) - Date.now();
    if (rest <= 0) return { problem: `another call still runs them${holder === null ? "" : `, in process ${holder.pid}`}, past their time limit of ${Math.round((running?.limitMs ?? limitMs) / 1000)} s; make the call again in a minute` };
    await Bun.sleep(Math.min(POLL_MS, rest));
  }
}
