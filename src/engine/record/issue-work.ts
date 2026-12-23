// Whether an issue's work is all on the base branch, read from the record, never from git: a task
// closed by a merge, or a task delivered by a feature branch merge (trustmybot/tmb#438). Automatic
// closure (tools/handlers/issue-close.ts) and the session start's exceptions both read it.
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";
import { ABANDONED, DONE, MERGED } from "./values.ts";

/** The close causes that put a task's own commit, or its change, on the base branch: base_holds_change found the base already held it. */
const MERGE_CAUSES: ReadonlySet<string> = new Set(["merged", "merged_unreviewed", "merged_locally", "base_holds_change"]);

/** The event that shows the task's latest completed work on the base branch, or null when the record shows none. */
function taskDeliveredAt(store: Store, task: Task): string | null {
  if (task.state !== DONE) return null;
  const closed = store.history(task.id).findLast((event) => event.data.state === DONE);
  if (closed === undefined) return null;
  const cause = closed.data.cause;
  if (typeof cause === "string" && MERGE_CAUSES.has(cause)) return closed.id;
  if (task.featureId === null) return null;
  const delivery = store.history(task.featureId).find((event) => {
    if (event.type !== "updated" || event.id <= closed.id) return false;
    if (event.data.state === MERGED) return true;
    if (!Array.isArray(event.data.undelivered)) return false;
    const delivered = event.data.delivered_tasks;
    if (Array.isArray(delivered)) return delivered.includes(task.id);
    return task.commitSha !== null && event.data.merged_head === task.commitSha;
  });
  return delivery?.id ?? null;
}

/** Whether the record shows that the task's latest completed work reached the base branch. */
export function taskWorkDelivered(store: Store, task: Task): boolean {
  return taskDeliveredAt(store, task) !== null;
}

/**
 * When the work of one issue's `tasks` was all on the base branch: the event that delivered the last of them. Null while
 * it is not: every task abandoned, none at all, or one whose work is not merged.
 */
export function tasksMergedAt(store: Store, tasks: readonly Task[]): string | null {
  let last: string | null = null;
  for (const task of tasks) {
    if (task.state === ABANDONED) continue;
    const at = taskDeliveredAt(store, task);
    if (at === null) return null;
    if (last === null || at > last) last = at;
  }
  return last;
}

/** Whether the issue's work is all on the base branch: at least one task that is not abandoned, each closed with its work merged. */
export function issueWorkDone(store: Store, issueId: string): boolean {
  return tasksMergedAt(store, store.listTasks().filter((task) => task.issueId === issueId)) !== null;
}
