// Whether an issue's work is all on the base branch, read from the record, never from git: a task
// closed by a merge, or a task whose feature branch is merged (trustmybot/tmb#438). Automatic
// closure (tools/handlers/issue-close.ts) and the session start's exceptions both read it.
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";
import { ABANDONED, DONE, MERGED } from "./values.ts";

/** The close causes that put a task's own commit, or its change, on the base branch: base_holds_change found the base already held it. */
const MERGE_CAUSES: ReadonlySet<string> = new Set(["merged", "merged_unreviewed", "merged_locally", "base_holds_change"]);

/** The cause of the newest move that closed `task`; null when no event says. */
function closeCause(store: Store, task: Task): string | null {
  const event = store.history(task.id).findLast((each) => each.type === "updated" && each.data.state === DONE);
  const cause = event?.data.cause;
  return typeof cause === "string" ? cause : null;
}

/** Whether the closed `task`'s work is on the base branch, as the record says: closed by a merge, or its feature branch is merged. */
function workMerged(store: Store, task: Task): boolean {
  if (MERGE_CAUSES.has(closeCause(store, task) ?? "")) return true;
  return task.featureId !== null && store.getFeature(task.featureId)?.state === MERGED;
}

/** Whether the issue's work is all on the base branch: at least one task that is not abandoned, each closed with its work merged. */
export function issueWorkDone(store: Store, issueId: string): boolean {
  const tasks = store.listTasks().filter((task) => task.issueId === issueId && task.state !== ABANDONED);
  return tasks.length > 0 && tasks.every((task) => task.state === DONE && workMerged(store, task));
}
