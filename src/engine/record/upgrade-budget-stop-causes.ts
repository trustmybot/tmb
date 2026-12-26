// Schema version 70: a run's stop cause may be `max_budget`, for one that reached the most it may spend, or
// `input_required`, for one that waits for an answer. `runs.stop_cause` is plain text, so no table or row changes:
// raising the version keeps an older tmb, whose fold refuses a cause it does not know, from opening the record.
import type { Database } from "bun:sqlite";

/** Changes nothing: every row an older record holds has a cause of the list before, or none. */
export function upgradeBudgetStopCauses(_db: Database): void {}
