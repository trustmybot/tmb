// Whether an issue's work is all on the base branch, read from the record, never from git: a task
// closed by a merge, or a task delivered by a feature branch merge (trustmybot/tmb#438). Automatic
// closure (tools/handlers/issue-close.ts) and the session start's exceptions both read it.
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";
import { ABANDONED, DONE, MERGED } from "./values.ts";

/** The close causes that put a task's own commit, or its change, on the base branch: base_holds_change found the base already held it. */
const MERGE_CAUSES: ReadonlySet<string> = new Set(["merged", "merged_unreviewed", "merged_locally", "base_holds_change"]);

/** Whether the record shows that the task's latest completed work reached the base branch. */
export function taskWorkDelivered(store: Store, task: Task): boolean {
  if (task.state !== DONE) return false;
  const closed = store.history(task.id).findLast((event) => event.data.state === DONE);
  if (closed === undefined) return false;
  const cause = closed.data.cause;
  if (typeof cause === "string" && MERGE_CAUSES.has(cause)) return true;
  if (task.featureId === null) return false;
  return store.history(task.featureId).some((event) => {
    if (event.type !== "updated" || event.id <= closed.id) return false;
    if (event.data.state === MERGED) return true;
    if (!Array.isArray(event.data.undelivered)) return false;
    const delivered = event.data.delivered_tasks;
    if (Array.isArray(delivered)) return delivered.includes(task.id);
    return task.commitSha !== null && event.data.merged_head === task.commitSha;
  });
}

/** Whether the issue's work is all on the base branch: at least one task that is not abandoned, each closed with its work merged. */
export function issueWorkDone(store: Store, issueId: string): boolean {
  const tasks = store.listTasks().filter((task) => task.issueId === issueId && task.state !== ABANDONED);
  return tasks.length > 0 && tasks.every((task) => taskWorkDelivered(store, task));
}
