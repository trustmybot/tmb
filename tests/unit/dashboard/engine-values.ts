// The engine's value lists a dashboard test needs at run time. A unit test of the dashboard imports
// no engine value (.dependency-cruiser.json), so each list is written here under the type of the
// engine's own: the type check fails when the engine adds, removes, renames or reorders a value.
import type { ISSUE_STATUS_CATEGORIES as CATEGORIES, ISSUE_STATUSES as STATUSES, STARTED as STARTED_VALUE } from "../../../src/engine/record/values.ts";
import type { EXCEPTION_CAUSES as CAUSES } from "../../../src/engine/index.ts";

export const ISSUE_STATUSES: typeof STATUSES = ["draft", "backlog", "todo", "in_progress", "in_review", "done", "not_planned", "duplicate"];
export const STARTED: typeof STARTED_VALUE = "started";
export const ISSUE_STATUS_CATEGORIES: typeof CATEGORIES = ["backlog", "planned", STARTED, "completed", "not_planned", "duplicate"];
export const EXCEPTION_CAUSES: typeof CAUSES = ["task_failed", "review_failed", "review_stale", "text_edited", "ticks_unconfirmed", "close_missed", "outcomes_unmet", "outcomes_missing"];
