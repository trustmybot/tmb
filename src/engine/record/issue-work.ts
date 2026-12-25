// Whether an issue's work is all on the base branch, read from the record, never from git: a task
// closed by a merge, or a task delivered by a feature branch merge (trustmybot/tmb#438). Automatic
// closure (tools/handlers/issue-close.ts) and the session start's exceptions both read it.
import type { StoredEvent } from "./projections.ts";
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";
import { ABANDONED, DONE, MERGED } from "./values.ts";

/** The close causes that put a task's own commit, or its change, on the base branch: base_holds_change found the base already held it. */
const MERGE_CAUSES: ReadonlySet<string> = new Set(["merged", "merged_unreviewed", "merged_locally", "base_holds_change"]);

/** The event that shows the task's latest completed work on the base branch, or null when the record shows none. */
function taskDeliveredAt(store: Store, task: Task): StoredEvent | null {
  if (task.state !== DONE) return null;
  const closed = store.history(task.id).findLast((event) => event.data.state === DONE);
  if (closed === undefined) return null;
  const cause = closed.data.cause;
  if (typeof cause === "string" && MERGE_CAUSES.has(cause)) return closed;
  if (task.featureId === null) return null;
  const delivery = store.history(task.featureId).find((event) => {
    if (event.type !== "updated" || event.id <= closed.id) return false;
    if (event.data.state === MERGED) return true;
    if (!Array.isArray(event.data.undelivered)) return false;
    const delivered = event.data.delivered_tasks;
    if (Array.isArray(delivered)) return delivered.includes(task.id);
    return task.commitSha !== null && event.data.merged_head === task.commitSha;
  });
  return delivery ?? null;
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
    const at = taskDeliveredAt(store, task)?.id ?? null;
    if (at === null) return null;
    if (last === null || at > last) last = at;
  }
  return last;
}

/** Whether the issue's work is all on the base branch: at least one task that is not abandoned, each closed with its work merged. */
export function issueWorkDone(store: Store, issueId: string): boolean {
  return tasksMergedAt(store, store.listTasks().filter((task) => task.issueId === issueId)) !== null;
}

/**
 * Whether a wish asked for at `askedAt`, by this machine's clock, and recorded by the event `asked` came after the issue's work was all on
 * the base branch: after the record knew it, or after the remote's own time of the merge, as the record may read of that only later. The
 * remote's times have whole seconds, so one within the same second counts as after. False while the work is not all there.
 */
export function isAfterMerge(store: Store, issueId: string, { asked, askedAt }: { asked: string; askedAt: string }): boolean {
  const tasks = store.listTasks().filter((task) => task.issueId === issueId && task.state !== ABANDONED);
  return tasks.length > 0 && tasks.every((task) => {
    const delivered = taskDeliveredAt(store, task);
    if (delivered === null) return false;
    if (asked > delivered.id) return true;
    const cause = delivered.data.cause_ref;
    const pullRequest = task.featureId !== null ? store.mirror.currentPullRequestOf(task.featureId) : typeof cause === "string" ? store.mirror.rowOf("pull_request", cause) : null;
    return typeof pullRequest?.remote_merged_at === "string" && Date.parse(askedAt) >= Date.parse(pullRequest.remote_merged_at);
  });
}

/**
 * The event by which the issue of this history was last reopened, where its newest change of state is one from closed to open; else null. An
 * open issue the remote newly gives the reason `reopened` was closed and reopened there with no read between the two.
 */
export function reopenedBy(history: readonly StoredEvent[]): StoredEvent | null {
  let state: string | undefined;
  let reopened: StoredEvent | null = null;
  for (const event of history) {
    const next = event.data.state;
    if (state === "open" && next === undefined && event.data.state_reason === "reopened") reopened = event;
    if (typeof next !== "string" || next === state) continue;
    reopened = state === "closed" && next === "open" ? event : null;
    state = next;
  }
  return reopened;
}
