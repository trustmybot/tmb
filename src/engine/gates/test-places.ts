// How many runs of a review's tests go on at once on this machine, over every project, session and channel of tmb. Each run
// has one file in a folder they all share: a ticket while it waits for a place, then the place itself, which names the
// processes of the suite. A file whose tmb is gone counts for nothing, and what that suite left running is stopped first.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { isProcessGone, isProcessRunning, newId, type ProcessMark, RunProcesses, takeLock, testPlacesDir } from "../platform/index.ts";
import { STOPPING_MS, writeWhole } from "./suite-runs.ts";

/** The folder the runs of a machine share, and how many of them go on at once. */
export type TestPlaces = { folder: string; count: number };

/** What another session may read of a run: the project's folder name and the branch. */
export type PlacedRun = { project: string; branch: string };

/** A run's file: a ticket since `since`, and a place from `at` on. `feature` is the id of its feature branch in the record. */
type Entry = PlacedRun & { id: string; pid: number; feature: string; since: number; limitMs: number; at?: number; processes?: readonly ProcessMark[] };

/** A place: `holds` writes down the processes of the run, for whoever takes the place over should this tmb die. */
export type HeldPlace = { holds: (processes: readonly ProcessMark[]) => void; release: () => void };

const POLL_MS = 250;
/** How long a look at the places may hold the others up: it stops what ended runs left, seconds each at most. */
const LOOK_MAX_MS = 60_000;
const CORES_PER_RUN = 8;
const ENTRY_SUFFIX = ".json";

/** How many suites a machine with `processors` takes at once: a suite starts several workers itself. */
export const placeCount = (processors: number): number => Math.max(1, Math.floor(processors / CORES_PER_RUN));

export const machineTestPlaces = (): TestPlaces => ({ folder: testPlacesDir(), count: placeCount(availableParallelism()) });

const fileOf = (folder: string, id: string): string => path.join(folder, `${id}${ENTRY_SUFFIX}`);

function readEntry(file: string): Entry | null {
  try {
    const entry = JSON.parse(readFileSync(file, "utf8")) as Partial<Entry> | null;
    return typeof entry?.id === "string" && typeof entry.pid === "number" && typeof entry.since === "number" && typeof entry.limitMs === "number" ? (entry as Entry) : null;
  } catch {
    return null;
  }
}

/** The runs of the folder, the one that came first in front. */
function entriesIn(folder: string): Entry[] {
  const names = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(ENTRY_SUFFIX)) : [];
  return names.flatMap((name) => readEntry(path.join(folder, name)) ?? []).sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1));
}

/** Whether nothing of tmb's stands behind `entry` any more: its process is gone, or its suite is long past its limit. `alive` holds the ids seen alive, which the OS is asked of once. */
function isLeft(entry: Entry, alive: Set<string>): boolean {
  if (entry.at !== undefined && Date.now() > entry.at + entry.limitMs + STOPPING_MS) return true;
  if (alive.has(entry.id)) return !isProcessRunning(entry.pid);
  if (isProcessGone({ pid: entry.pid, startedAt: entry.since })) return true;
  alive.add(entry.id);
  return false;
}

/** The runs in front of `entry`: those with a place, and those that waited longer. */
const inFrontOf = (entry: Entry, entries: readonly Entry[]): Entry[] => {
  const waiting = entries.filter(({ at }) => at === undefined);
  return [...entries.filter(({ at }) => at !== undefined), ...waiting.slice(0, waiting.findIndex(({ id }) => id === entry.id))];
};

/** Gives `own` a place when one is free and no run waited longer; null while it has to wait. */
async function tryToTake({ folder, count }: TestPlaces, own: Entry, alive: Set<string>): Promise<Entry | null> {
  const unlock = takeLock(path.join(folder, "lock"), String(Date.now()), ({ pid, detail }) => {
    const at = Number(detail ?? Number.NaN);
    return Date.now() - at > LOOK_MAX_MS || isProcessGone({ pid, startedAt: Number.isNaN(at) ? null : at });
  });
  if (unlock === null) return null;
  try {
    // Written again should it be gone, so that a waiting run never loses its turn.
    if (!existsSync(fileOf(folder, own.id))) writeWhole(fileOf(folder, own.id), own);
    const live: Entry[] = [];
    for (const entry of entriesIn(folder)) {
      if (entry.id === own.id || !isLeft(entry, alive)) {
        live.push(entry);
        continue;
      }
      if (entry.processes !== undefined) await RunProcesses.left(entry.processes).stop();
      rmSync(fileOf(folder, entry.id), { force: true });
    }
    if (inFrontOf(own, live).length >= count) return null;
    const placed = { ...own, at: Date.now() };
    writeWhole(fileOf(folder, own.id), placed);
    return placed;
  } finally {
    unlock();
  }
}

/**
 * Waits until `run` may start its suite, which it does in the order the runs came, and returns its place. The wait has no end
 * of its own. Where the shared folder cannot be written, the run goes on without a place: a limit on the load is no reason to keep a review from opening.
 */
export async function takeTestPlace(places: TestPlaces, run: PlacedRun & { feature: string; limitMs: number }): Promise<HeldPlace> {
  const { project, branch, feature, limitMs } = run;
  const own: Entry = { id: newId(), pid: process.pid, project, branch, feature, limitMs, since: Date.now() };
  const file = fileOf(places.folder, own.id);
  const release = () => {
    try {
      rmSync(file, { force: true });
    } catch {
      // The next run sees that this process is gone, or the run past its limit.
    }
  };
  const alive = new Set<string>();
  try {
    writeWhole(file, own);
    let placed: Entry | null;
    while ((placed = await tryToTake(places, own, alive)) === null) await Bun.sleep(POLL_MS);
    let { at } = placed;
    let began = false;
    const holds = (processes: readonly ProcessMark[]) => {
      // The limit is the suite's own, and making its worktree came first.
      if (!began) at = Date.now();
      began = true;
      try {
        // A place that was taken over is not this run's to write again.
        if (existsSync(file)) writeWhole(file, { ...own, at, processes } satisfies Entry);
      } catch {
        // Only a take-over after a crash reads it.
      }
    };
    return { holds, release };
  } catch (error) {
    release();
    if ((error as NodeJS.ErrnoException).code === undefined) throw error;
    return { holds: () => {}, release: () => {} };
  }
}

/** Since when a run of the feature branch `feature` waits for a place, and the runs in front of it; null when none waits. */
export function waitingForPlace(folder: string, feature: string): { since: number; waitsFor: PlacedRun[] } | null {
  const alive = new Set<string>();
  const entries = entriesIn(folder);
  if (!entries.some((entry) => entry.feature === feature && entry.at === undefined)) return null;
  const live = entries.filter((entry) => !isLeft(entry, alive));
  const own = live.find((entry) => entry.feature === feature && entry.at === undefined);
  const inFront = own === undefined ? [] : inFrontOf(own, live);
  return own === undefined || inFront.length === 0 ? null : { since: own.since, waitsFor: inFront.map(({ project, branch }) => ({ project, branch })) };
}
