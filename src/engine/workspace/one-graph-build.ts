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

const lockOf = (graphFile: string): string => `${graphFile}.build.lock`;

function buildingOf(holder: LockHolder | null): Building | null {
  try {
    const building = JSON.parse(holder?.detail ?? "null") as Partial<Building> | null;
    return typeof building?.id === "string" && typeof building.at === "number" ? (building as Building) : null;
  } catch {
    return null;
  }
}

/**
 * Runs `build` as the only build of the repo's graph file, once any other has ended; one whose process is gone holds
 * nobody up. Throws GraphUnusable when the wait passes its limit.
 */
export async function whileOnlyBuild<T>(projectDir: string, repo: string | null, build: () => Promise<T>): Promise<T> {
  const lock = lockOf(graphDbPath(projectDir, repo));
  const began = Date.now();
  let checked: string | undefined;
  /** Whether a live process id is no longer the build's: another program has it now. */
  const left = (holder: LockHolder): boolean => {
    const building = buildingOf(holder);
    // Asked of the OS once per build: an id given away later is seen as ended first.
    if (building === null || building.id === checked) return false;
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
        if (buildingOf(readLock(lock))?.id === id) release();
      }
    }
    // The wait's own start bounds it too, however many builds follow each other meanwhile.
    const rest = Math.min(began, buildingOf(readLock(lock))?.at ?? began) + WAIT_LIMIT_MS - Date.now();
    if (rest <= 0) throw new GraphUnusable(repo, `another process has been building it for ${WAIT_LIMIT_MS / MINUTE_MS} minutes`, "try again later, once that build has ended");
    await Bun.sleep(Math.min(POLL_MS, rest));
  }
}

const sharedBuilds = new Map<string, Promise<unknown>>();

/** The outcome of `build` for every call in this process that asks for the same layer at the same commit while it runs, a failure too. */
export function shareBuild<T>(projectDir: string, repo: string | null, layer: string, commit: string, strategy: string, build: () => Promise<T>): Promise<T> {
  const key = JSON.stringify([graphDbPath(projectDir, repo), layer, commit, strategy]);
  const running = sharedBuilds.get(key) as Promise<T> | undefined;
  if (running !== undefined) return running;
  const started = build().finally(() => sharedBuilds.delete(key));
  sharedBuilds.set(key, started);
  return started;
}
