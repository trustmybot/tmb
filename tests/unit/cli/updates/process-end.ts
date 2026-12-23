// Whether the processes a test started have ended, for the tests of a front and its engines.

/** How long an engine may take to end once its front is gone: a start of tmb's source on a busy machine, and a few seconds. */
const ENDS_WITHIN_MS = 10_000;

function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // A process that may not be signalled runs.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Waits until every process of `pids` has ended, at most ENDS_WITHIN_MS; returns those that still run. */
export async function eventuallyEnded(pids: number[]): Promise<number[]> {
  const limit = Date.now() + ENDS_WITHIN_MS;
  while (pids.some(runs) && Date.now() < limit) await Bun.sleep(10);
  return pids.filter(runs);
}

/** Ends those of `pids` that a failed test left running: such an engine can use a full core. */
export function endLeftovers(pids: number[]): void {
  for (const pid of pids.filter(runs)) process.kill(pid, "SIGKILL");
}
