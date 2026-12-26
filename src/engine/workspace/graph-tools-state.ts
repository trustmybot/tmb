// What the background builds of the code graph keep in the project's data folder: the claim of the one
// process that builds now, an entry for each process that waits for it, and the builds that did not get a
// repo its tools or its first graph. The install of language tools (graph-tools.ts) and every build a
// command makes (claimed-build.ts) write them; what speaks of a missing tool (tool-gaps.ts) or a missing
// graph (missing-graph.ts) reads them.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isProcessGone, isProcessRunning, PROJECT_DIR_NAME } from "../platform/index.ts";

/** The claim of the one process that builds a project's graphs, in its data folder. */
const CLAIM_FILE = "graph-tools.claim";
/** What a process that waits for the claim will build: one file per process, named by its id, so no two write the same. */
const WAITING_FILE = /^graph-tools\.waiting\.\d+$/;
const waitingFile = (folder: string, pid: number): string => path.join(folder, `graph-tools.waiting.${pid}`);
/** The builds that did not get a repo its tools or its first graph, in the project's data folder. */
const RECORD_FILE = "graph-tools.json";
/** How long a failed cause is not tried again. */
export const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
/** A claim older than this is taken over although its process id runs: the system may not say when that process started. */
const CLAIM_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A claim that cannot be read is another process's write in progress for at most this long. */
const CLAIM_WRITE_MS = 60 * 1000;
/** How often a build looks again at a claim another process holds. */
const CLAIM_POLL_MS = 200;
/** How often a build asks again whether an unchanged claim of a running id is that process's own, which starts a command. */
const CLAIM_RECHECK_MS = 5000;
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

/** What a claim's file, or a waiting process's, says. `handed`: another process wrote it for `pid`, which takes it over as its own. */
type Held = { pid: number; at: string; repo?: string; queued?: string[]; handed?: true };

/**
 * Claims the project for this process: a file with its id and the time. Returns null while another
 * running process holds it or is taking it over; a claim whose process is gone is taken over, and one
 * handed to this process is taken with the queue it names, as is the queue this process waited with.
 */
export function claim(folder: string, now: () => number): Claim | null {
  const file = path.join(folder, CLAIM_FILE);
  const handed = handedToThis(file);
  const queued = (handed ?? waitingFiles(folder).map(entryOfThis).find((entry) => entry !== null))?.queued;
  let held: Held = { pid: process.pid, at: new Date(now()).toISOString(), ...(queued === undefined ? {} : { queued }) };
  let mine = JSON.stringify(held);
  if (handed !== null) replace(file, mine);
  else if (!take(folder, mine, now)) return null;
  // Only now that the claim names their repos, so a reader finds them in one or the other.
  clearWaiting(folder);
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
      // init may have written this process's waiting entry after it took the claim.
      clearWaiting(folder);
      if (readText(file) === mine) rmSync(file, { force: true });
    },
  };
}

/** The waiting entry in `file` when this process wrote it or it was handed to it; else null. */
function entryOfThis(file: string): Held | null {
  const text = readText(file);
  const entry = heldIn(text);
  return entry?.pid === process.pid && holds(file, text!, Date.now()) ? entry : handedToThis(file);
}

/** Removes the waiting entries of this process, and those of processes that are gone. */
function clearWaiting(folder: string): void {
  for (const file of waitingFiles(folder)) {
    const text = readText(file);
    if (text !== null && (entryOfThis(file) !== null || !holds(file, text, Date.now()))) rmSync(file, { force: true });
  }
}

function waitingFiles(folder: string): string[] {
  try {
    return readdirSync(folder).filter((name) => WAITING_FILE.test(name)).map((name) => path.join(folder, name));
  } catch {
    return [];
  }
}

/**
 * The project's claim for this process once no other holds it, and whether another did meanwhile. While
 * it waits, the repos `toBuild` names, asked only then, count as being built.
 */
export async function waitForClaim(folder: string, toBuild: () => readonly { name: string | null }[]): Promise<{ claimed: Claim; waited: boolean }> {
  const file = path.join(folder, CLAIM_FILE);
  for (let waited = false; ; waited = true) {
    const claimed = claim(folder, Date.now);
    if (claimed !== null) return { claimed, waited };
    if (!waited) replace(waitingFile(folder, process.pid), JSON.stringify(heldFor(process.pid, toBuild(), Date.now)));
    const seen = readText(file);
    const recheckAt = Date.now() + CLAIM_RECHECK_MS;
    do await new Promise((resolve) => setTimeout(resolve, CLAIM_POLL_MS));
    while (Date.now() < recheckAt && seen !== null && readText(file) === seen && isProcessRunning(heldIn(seen)?.pid ?? 0));
  }
}

const heldFor = (pid: number, repos: readonly { name: string | null }[], now: () => number): Held => ({ pid, at: new Date(now()).toISOString(), queued: repos.map(({ name }) => keyOf(name)) });

/**
 * Claims the project for the process `pid`, just started to build `repos`, so they count as being built
 * before it is up. While another running process holds the claim, `pid` is entered as waiting for it.
 */
export function handClaim(folder: string, pid: number, repos: readonly { name: string | null }[], now: () => number = Date.now): void {
  const mine = JSON.stringify({ ...heldFor(pid, repos, now), handed: true } satisfies Held);
  if (!take(folder, mine, now)) replace(waitingFile(folder, pid), mine);
}

/** What `file` says when it was handed to this process, or to the one that started it, as a launcher may stand between; else null. */
function handedToThis(file: string): Held | null {
  const text = readText(file);
  const held = heldIn(text);
  return held?.handed === true && (held.pid === process.pid || held.pid === process.ppid) && holds(file, text!, Date.now()) ? held : null;
}

/** What the text of a claim or a waiting entry says; null when there is none, or it is half written. */
function heldIn(text: string | null): Held | null {
  if (text === null) return null;
  try {
    return JSON.parse(text) as Held;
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

/** Whether a running process builds the repo's graph now, does so after the one it builds, or waits for the claim to do so. */
export function isBuilding(projectDir: string, repo: string | null): boolean {
  const folder = path.join(projectDir, PROJECT_DIR_NAME);
  const read = (file: string) => {
    const text = readText(file);
    return { file, text, held: heldIn(text) };
  };
  // The waiting first: a process that takes the claim removes its entry after, so one of the two names its repos.
  const waiting = waitingFiles(folder).map(read);
  const claimed = read(path.join(folder, CLAIM_FILE));
  // The holder's claim says what it still builds, whatever a waiting entry of its own left behind says.
  return [claimed, ...waiting.filter(({ held }) => held?.pid !== claimed.held?.pid)].some(
    ({ file, text, held }) => held !== null && (held.repo === keyOf(repo) || held.queued?.includes(keyOf(repo)) === true) && holds(file, text!, Date.now()),
  );
}

/** Whether the claim or waiting entry `held`, read from `file`, is a running process's: one that started before it was written, as an id can be used again. */
function holds(file: string, held: string, now: number): boolean {
  try {
    const { pid, at } = JSON.parse(held) as { pid: number; at: string };
    if (!Number.isInteger(pid) || now - Date.parse(at) >= CLAIM_MAX_AGE_MS) return false;
    return !isProcessGone({ pid, startedAt: Date.parse(at) });
  } catch {
    try {
      return now - statSync(file).mtimeMs < CLAIM_WRITE_MS;
    } catch {
      return false;
    }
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
