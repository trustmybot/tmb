// One build of a graph file at a time, on this machine: `<graph file>.build.lock` names the process that builds. The
// linked worktrees and sessions that share a graph file share its lock, and lookups in one process that need the same
// result share one build.
import { graphDbPath } from "../graph/index.ts";
import { type LockHolder, MINUTE_MS, newId, processStartedAt, readLock, START_ROUNDING_MS, takeLock } from "../platform/index.ts";
import { GraphUnusable } from "./graph-unusable.ts";

/** The build a lock names beside its process, and when it began. */
type Building = { id: string; at: number };

/** How often a waiting call looks whether the build ended. */
const POLL_MS = 200;
/** How long one build may hold up a waiting call. */
const WAIT_LIMIT_MS = 15 * MINUTE_MS;
/** How old a build may grow before others stop counting on it and build themselves: it may hang while its process lives. */
const BUILD_LIMIT_MS = 30 * MINUTE_MS;

const lockOf = (graphFile: string): string => `${graphFile}.build.lock`;

function buildingOf(holder: LockHolder | null): Building | null {
  try {
    const building = JSON.parse(holder?.detail ?? "null") as Partial<Building> | null;
    return typeof building?.id === "string" && typeof building.at === "number" ? (building as Building) : null;
  } catch {
    return null;
  }
}

const waitedTooLong = (repo: string | null): GraphUnusable =>
  new GraphUnusable(
    repo,
    `a build of it has been going on for ${WAIT_LIMIT_MS / MINUTE_MS} minutes`,
    `try again later, once that build has ended or is ${BUILD_LIMIT_MS / MINUTE_MS} minutes old`,
  );

/**
 * Runs `build` as the only build of the repo's graph file, once any other has ended; one whose process is gone, or
 * that is past its limit, holds nobody up. Throws GraphUnusable when the wait passes its limit.
 */
export async function whileOnlyBuild<T>(projectDir: string, repo: string | null, build: () => Promise<T>): Promise<T> {
  const lock = lockOf(graphDbPath(projectDir, repo));
  const began = Date.now();
  let checked: string | undefined;
  /** Whether a live process id is no longer the build's: another program has it now, or the build is past its limit. */
  const left = (holder: LockHolder): boolean => {
    const building = buildingOf(holder);
    if (building === null) return false;
    if (Date.now() > building.at + BUILD_LIMIT_MS) return true;
    // Asked of the OS once per build: an id given away later is seen as ended first.
    if (building.id === checked) return false;
    const started = processStartedAt(holder.pid);
    if (started !== null && started > building.at + START_ROUNDING_MS) return true;
    checked = building.id;
    return false;
  };
  for (;;) {
    const id = newId();
    const release = takeLock(lock, JSON.stringify({ id, at: Date.now() } satisfies Building), left);
    if (release !== null) {
      try {
        return await build();
      } finally {
        // A build past its limit may have lost the lock to another.
        if (buildingOf(readLock(lock))?.id === id) release();
      }
    }
    // The wait's own start bounds it too, however many builds follow each other meanwhile.
    const rest = Math.min(began, buildingOf(readLock(lock))?.at ?? began) + WAIT_LIMIT_MS - Date.now();
    if (rest <= 0) throw waitedTooLong(repo);
    await Bun.sleep(Math.min(POLL_MS, rest));
  }
}

type SharedBuild = { at: number; outcome: Promise<unknown> };

const sharedBuilds = new Map<string, SharedBuild>();

/**
 * The outcome of `build` for every call in this process that asks for the same layer at the same commit while it runs,
 * a failure too. A call that joins it throws GraphUnusable once the build passes the wait limit; the call that runs it
 * waits to its end. A build past its own limit is not joined: the next call runs its own.
 */
export function shareBuild<T>(projectDir: string, repo: string | null, layer: string, commit: string, strategy: string, build: () => Promise<T>): Promise<T> {
  const key = JSON.stringify([graphDbPath(projectDir, repo), layer, commit, strategy]);
  const running = sharedBuilds.get(key);
  if (running !== undefined && Date.now() <= running.at + BUILD_LIMIT_MS) return joinBuild(running, repo) as Promise<T>;
  const at = Date.now();
  const outcome = build().finally(() => {
    if (sharedBuilds.get(key)?.outcome === outcome) sharedBuilds.delete(key);
  });
  sharedBuilds.set(key, { at, outcome });
  return outcome;
}

async function joinBuild({ at, outcome }: SharedBuild, repo: string | null): Promise<unknown> {
  const limit = Promise.withResolvers<never>();
  const timer = setTimeout(() => limit.reject(waitedTooLong(repo)), at + WAIT_LIMIT_MS - Date.now());
  try {
    return await Promise.race([outcome, limit.promise]);
  } finally {
    clearTimeout(timer);
  }
}
