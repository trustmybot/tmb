// How long a role's runs usually take, learnt from the project's own finished runs. A run past its
// role's threshold may have stalled; a run under it is running normally.

/** How far back the finished runs are read, in days. */
export const DURATION_WINDOW_DAYS = 30;
/** The fewest finished runs a role's threshold is learnt from; with fewer it is fallbackThresholdMs. */
export const MIN_FINISHED_RUNS = 20;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** The thresholds with too few finished runs that the Human set (trustmybot/tmb#567), and any other role's. */
const FALLBACK_MINUTES: ReadonlyMap<string, number> = new Map([
  ["worker", 15],
  ["reviewer", 5],
]);
const OTHER_FALLBACK_MINUTES = 30;

/** The threshold of a role with too few finished runs. */
const fallbackThresholdMs = (role: string): number => (FALLBACK_MINUTES.get(role) ?? OTHER_FALLBACK_MINUTES) * MINUTE_MS;

/** A role's usual run: how many finished runs it is read from, their p50 and p75 (null with too few), and the threshold. */
export type UsualDuration = { runs: number; p50Ms: number | null; p75Ms: number | null; thresholdMs: number };

/** The start of the window that ends at `now`, as the record writes times. */
export function windowStart(now: Date): string {
  return new Date(now.getTime() - DURATION_WINDOW_DAYS * DAY_MS).toISOString();
}

/** The nearest-rank `p`th percentile: the smallest value with at least p% of the values at or below it. */
function nearestRank(sorted: readonly number[], p: number): number {
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/** The usual run of `role`, whose finished runs in the window took `durationsMs`. */
export function usualDurationOf(role: string, durationsMs: readonly number[]): UsualDuration {
  const runs = durationsMs.length;
  if (runs < MIN_FINISHED_RUNS) return { runs, p50Ms: null, p75Ms: null, thresholdMs: fallbackThresholdMs(role) };
  const sorted = [...durationsMs].sort((a, b) => a - b);
  const p75Ms = nearestRank(sorted, 75);
  return { runs, p50Ms: nearestRank(sorted, 50), p75Ms, thresholdMs: p75Ms };
}
