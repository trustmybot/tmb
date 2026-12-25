import type { LiveRun } from '../../api/index.ts';
import { MINUTE_MS } from '../../ui/index.ts';

/** An open run's state: its status, and the words the page shows for it. */
export type RunState = { status: 'running' | 'no_event'; words: string };

/** Running, or no event for so many minutes once the engine's stale rule holds the run, now or since the page read it. */
export function runState(run: LiveRun, now: number): RunState {
  const isStalled = run.stalled || (run.stalled_at !== null && now >= Date.parse(run.stalled_at));
  if (!isStalled) return { status: 'running', words: 'Running' };
  return { status: 'no_event', words: `No event for ${Math.max(0, Math.floor((now - Date.parse(run.last_event_at)) / MINUTE_MS))} min` };
}

/** How many open runs are running, by the same judgement as each run's own words. */
export const runningCount = (runs: readonly LiveRun[], now: number): number => runs.filter((run) => runState(run, now).status === 'running').length;

export { HOST_NOT_RECORDED, hostWords } from '../../shared/index.ts';
