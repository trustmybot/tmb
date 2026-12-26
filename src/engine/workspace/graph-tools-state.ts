// What the background builds of the code graph keep in the project's data folder: the claim of the one
// process that builds now, and the builds that did not get a repo its tools or its first graph. The
// install of language tools (graph-tools.ts) and every build a command makes (claimed-build.ts) write
// both; what speaks of a missing tool (tool-gaps.ts) or a missing graph (missing-graph.ts) reads them.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";

/** The claim of the one process that builds a project's graphs, in its data folder. */
const CLAIM_FILE = "graph-tools.claim";
/** The builds that did not get a repo its tools or its first graph, in the project's data folder. */
const RECORD_FILE = "graph-tools.json";
/** How long a failed cause is not tried again. */
export const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
/** A claim older than this is taken over although its process id runs: the system gave the id to another process. */
const CLAIM_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A claim that cannot be read is another process's write in progress for at most this long. */
const CLAIM_WRITE_MS = 60 * 1000;
/** How often a build looks again at a claim another process holds. */
const CLAIM_POLL_MS = 200;
/** The cause of a kept failure that left a repo with no graph at all; every other cause is a language tool's. */
const FIRST_BUILD = "first build";

/** A build that did not get a repo its tools, or its first graph. `cause` is the same for as long as a rebuild would meet the same facts. */
export type Failure = { cause: string; reason: string; at: string; /** A tool's download is what failed. */ download?: boolean };
type Failures = Record<string, Failure>;

/** A repo's key in the claim and the record: its name, "" for the project folder of a single-repo project. */
const keyOf = (repo: string | null): string => repo ?? "";

export type Claim = {
  /** Says which repo's graph is being built now, which takes it off the queue; null when none is. */
  building(repo: { name: string | null } | null): void;
  /** Says which repos this process builds after the one it builds now. */
  queued(repos: readonly { name: string | null }[]): void;
  release(): void;
};

/** What a claim's file says. `handed`: another process wrote it for `pid`, which takes it over as its own. */
type Held = { pid: number; at: string; repo?: string; queued?: string[]; handed?: true };

/**
 * Claims the project for this process: a file with its id and the time. Returns null while another
 * running process holds it or is taking it over; a claim whose process is gone is taken over, and one
 * handed to this process is taken with the queue it names.
 */
export function claim(folder: string, now: () => number): Claim | null {
  const file = path.join(folder, CLAIM_FILE);
  const handed = handedToThis(readText(file));
  let held: Held = { pid: process.pid, at: new Date(now()).toISOString(), ...(handed === null ? {} : { queued: handed.queued }) };
  let mine = JSON.stringify(held);
  if (handed !== null) replace(file, mine);
  else if (!take(folder, mine, now)) return null;
  const say = (next: Held) => {
    if (readText(file) !== mine) return;
    held = next;
    mine = JSON.stringify(held);
    replace(file, mine);
  };
  return {
    building(repo) {
      const { repo: _, queued = [], ...rest } = held;
      if (repo === null) say({ ...rest, queued });
      else say({ ...rest, repo: keyOf(repo.name), queued: queued.filter((key) => key !== keyOf(repo.name)) });
    },
    queued: (repos) => say({ ...held, queued: repos.map(({ name }) => keyOf(name)) }),
    release() {
      if (readText(file) === mine) rmSync(file, { force: true });
    },
  };
}

/** The project's claim for this process once no other holds it, and whether another did meanwhile. */
export async function waitForClaim(folder: string, now: () => number = Date.now): Promise<{ claimed: Claim; waited: boolean }> {
  for (let waited = false; ; waited = true) {
    const claimed = claim(folder, now);
    if (claimed !== null) return { claimed, waited };
    await new Promise((resolve) => setTimeout(resolve, CLAIM_POLL_MS));
  }
}

/**
 * Claims the project for the process `pid`, just started to build `repos`, so they count as being built
 * before it is up. Does nothing while another running process holds the claim, which `pid` then waits for.
 */
export function handClaim(folder: string, pid: number, repos: readonly { name: string | null }[], now: () => number = Date.now): void {
  const held: Held = { pid, at: new Date(now()).toISOString(), queued: repos.map(({ name }) => keyOf(name)), handed: true };
  take(folder, JSON.stringify(held), now);
}

/** The claim `text` when it was handed to this process, or to the one that started it, as a launcher may stand between; else null. */
function handedToThis(text: string | null): Held | null {
  if (text === null) return null;
  try {
    const held = JSON.parse(text) as Held;
    return held.handed === true && (held.pid === process.pid || held.pid === process.ppid) ? held : null;
  } catch {
    return null;
  }
}

/** Writes the claim `mine` unless a running process holds one; whether it did. */
function take(folder: string, mine: string, now: () => number): boolean {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, CLAIM_FILE);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, mine, { flag: "wx" });
      return true;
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
    if (holds(file, held, now())) return false;
    return takeOver(file, held, mine);
  }
  return false;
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

/** Whether a running process builds the repo's graph now, or does so after the one it builds. */
export function isBuilding(projectDir: string, repo: string | null): boolean {
  const file = path.join(projectDir, PROJECT_DIR_NAME, CLAIM_FILE);
  const held = readText(file);
  if (held === null) return false;
  try {
    const { repo: now, queued = [] } = JSON.parse(held) as Held;
    return (now === keyOf(repo) || queued.includes(keyOf(repo))) && holds(file, held, Date.now());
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

const keptFailure = (projectDir: string, repo: string | null): Failure | null => readFailures(path.join(projectDir, PROJECT_DIR_NAME))[keyOf(repo)] ?? null;

/** A repo's kept build that did not get it its tools, or null. */
export function failureOf(projectDir: string, repo: string | null): Failure | null {
  const kept = keptFailure(projectDir, repo);
  return kept?.cause === FIRST_BUILD ? null : kept;
}

/** A repo's kept build that failed and left it with no graph, or null. */
export function firstBuildFailureOf(projectDir: string, repo: string | null): Failure | null {
  const kept = keptFailure(projectDir, repo);
  return kept?.cause === FIRST_BUILD ? kept : null;
}

/** Keeps why a repo's first build failed, or with null removes that; a tool's kept failure stays, as its own rule ends it. */
export function recordFirstBuild(projectDir: string, repo: string | null, reason: string | null): void {
  if (reason === null && firstBuildFailureOf(projectDir, repo) === null) return;
  recordFailure(path.join(projectDir, PROJECT_DIR_NAME), repo, reason === null ? null : { cause: FIRST_BUILD, reason, at: new Date().toISOString() });
}

/** A failure's time as a sentence gives it. */
export const minute = (time: number): string => `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;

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
