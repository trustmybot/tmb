// A process as the record names it, so that a later command can tell whether it is gone.
import { isProcessRunning, processStartedAt } from "./lock.ts";

/** A process by its id and when it started, in epoch ms; null when the OS does not say, as in a sandbox. */
export type ProcessMark = { readonly pid: number; readonly startedAt: number | null };

/** The OS gives a start in whole seconds, and a process's own clock a little after it: one that started this much later is another process. */
export const START_ROUNDING_MS = 2_000;

export function processMarkOf(pid: number): ProcessMark {
  return { pid, startedAt: processStartedAt(pid) };
}

/** Whether the process still runs; `unknown` when its id is in use and the OS does not say by a process started when. */
export function processStateOf({ pid, startedAt }: ProcessMark): "running" | "gone" | "unknown" {
  if (!isProcessRunning(pid)) return "gone";
  const now = processStartedAt(pid);
  if (startedAt === null || now === null) return "unknown";
  return now > startedAt + START_ROUNDING_MS ? "gone" : "running";
}

/** Whether the process has ended for certain: its id is free, or belongs to one that started later. */
export const isProcessGone = (mark: ProcessMark): boolean => processStateOf(mark) === "gone";
