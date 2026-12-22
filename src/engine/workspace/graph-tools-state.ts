// What the background install of language tools keeps in the project's data folder: the claim of the
// one process that does it now, and the builds that did not get a repo its tools. The install writes
// both (graph-tools.ts); the warnings about a missing tool read them (tool-gaps.ts).
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";

/** The claim of the one process that installs and rebuilds for a project, in its data folder. */
const CLAIM_FILE = "graph-tools.claim";
/** The builds that did not get a repo its tools, in the project's data folder. */
const RECORD_FILE = "graph-tools.json";
/** How long a failed cause is not tried again. */
export const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
/** A claim older than this is taken over although its process id runs: the system gave the id to another process. */
const CLAIM_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A claim that cannot be read is another process's write in progress for at most this long. */
const CLAIM_WRITE_MS = 60 * 1000;

/** A build that did not get a repo its tools. `cause` is the same for as long as a rebuild would meet the same facts. */
export type Failure = { cause: string; reason: string; at: string; /** A tool's download is what failed. */ download?: boolean };
type Failures = Record<string, Failure>;

/** A repo's key in the claim and the record: its name, "" for the project folder of a single-repo project. */
const keyOf = (repo: string | null): string => repo ?? "";

export type Claim = {
  /** Says which repo's graph is being rebuilt with its tools now; null when none is. */
  building(repo: { name: string | null } | null): void;
  release(): void;
};

/**
 * Claims the project for this process: a file with its id and the time. Returns null while another
 * running process holds it or is taking it over; a claim whose process is gone is taken over.
 */
export function claim(folder: string, now: () => number): Claim | null {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, CLAIM_FILE);
  const at = new Date(now()).toISOString();
  let mine = JSON.stringify({ pid: process.pid, at });
  const taken: Claim = {
    building(repo) {
      if (readText(file) !== mine) return;
      mine = JSON.stringify({ pid: process.pid, at, ...(repo === null ? {} : { repo: keyOf(repo.name) }) });
      replace(file, mine);
    },
    release() {
      if (readText(file) === mine) rmSync(file, { force: true });
    },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, mine, { flag: "wx" });
      return taken;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    let held: string;
    try {
      held = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (holds(file, held, now())) return null;
    return takeOver(file, held, mine) ? taken : null;
  }
  return null;
}

/**
 * Replaces the stale claim `held` with `mine`, in a turn only one process has at a time, made by an
 * exclusive create. The claim is read again in the turn, so a process that read `held` before another
 * replaced it takes nothing. A turn older than a claim's write is a crashed process's and is cleared,
 * for the next call to take.
 */
function takeOver(file: string, held: string, mine: string): boolean {
  const turn = `${file}.takeover`;
  try {
    writeFileSync(turn, "", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const made = statSync(turn, { throwIfNoEntry: false })?.mtimeMs;
    if (made === undefined || Date.now() - made < CLAIM_WRITE_MS) return false;
    rmSync(turn, { force: true });
    return false;
  }
  try {
    if (readText(file) !== held) return false;
    replace(file, mine);
    return true;
  } finally {
    rmSync(turn, { force: true });
  }
}

/** Whether a running process is installing tools for the repo's graph and rebuilding it now. */
export function isBuilding(projectDir: string, repo: string | null): boolean {
  const file = path.join(projectDir, PROJECT_DIR_NAME, CLAIM_FILE);
  const held = readText(file);
  if (held === null) return false;
  try {
    return (JSON.parse(held) as { repo?: string }).repo === keyOf(repo) && holds(file, held, Date.now());
  } catch {
    return false;
  }
}

/** Whether the claim `held`, read from `file`, is a running process's. */
function holds(file: string, held: string, now: number): boolean {
  try {
    const { pid, at } = JSON.parse(held) as { pid: number; at: string };
    if (!Number.isInteger(pid) || now - Date.parse(at) >= CLAIM_MAX_AGE_MS) return false;
    return isRunning(pid);
  } catch {
    try {
      return now - statSync(file).mtimeMs < CLAIM_WRITE_MS;
    } catch {
      return false;
    }
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** Written beside, then renamed, so a reader never meets half a file. */
function replace(file: string, text: string): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}

function readFailures(folder: string): Failures {
  try {
    return JSON.parse(readFileSync(path.join(folder, RECORD_FILE), "utf8")) as Failures;
  } catch {
    return {};
  }
}

/** A repo's kept failed build, or null. */
export function failureOf(projectDir: string, repo: string | null): Failure | null {
  return readFailures(path.join(projectDir, PROJECT_DIR_NAME))[keyOf(repo)] ?? null;
}

/** Keeps a repo's failed build, or with null removes it; the file goes with its last entry. */
export function recordFailure(folder: string, repo: string | null, failure: Failure | null): void {
  const file = path.join(folder, RECORD_FILE);
  const failures = readFailures(folder);
  const key = keyOf(repo);
  if (failure === null) {
    if (!(key in failures)) return;
    delete failures[key];
  } else failures[key] = failure;
  if (Object.keys(failures).length === 0) return rmSync(file, { force: true });
  replace(file, JSON.stringify(failures, null, 2));
}
