// The open work in the record a new session is told: open issues, open tasks and tasks in review,
// so the session resumes from the record rather than from any earlier conversation, and the extensions
// whose wiring failed, so a broken install is never silent (trustmybot/tmb#468).
import { type Store, clip, othersAssignees } from "../record/index.ts";
import { readSettings } from "../workspace/index.ts";

export const OPEN_WORK_HEADING = "## Open work in the record";
export const OPEN_WORK_MAX = 20;

export function openWork(store: Store, max: number): string {
  return `${OPEN_WORK_HEADING}\n\n${openIssues(store, max)}${openTasks(store, max)}${inReviewTasks(store, max)}${brokenExtensions(store)}`;
}

function openIssues(store: Store, max: number): string {
  // Ids sort in time order, so the newest issues come last in the store's list.
  const open = store.listIssues({ state: "open" }).reverse();
  if (open.length === 0) return "No open issues.";
  const { account } = readSettings(store);
  const lines = open.slice(0, max).map((issue) => {
    const decision = store.newestDecision(issue.id);
    const others = othersAssignees(issue.assignees, account);
    return `- ${issue.id} ${issue.title}${others ? ` (assigned to ${others.join(", ")})` : ""}${decision ? ` (decision: ${clip(decision.body)})` : ""}`;
  });
  if (open.length > max) lines.push(`- …and ${open.length - max} older open issues; issue_list shows them all.`);
  return `Newest first:\n\n${lines.join("\n")}`;
}

/** The open tasks, oldest first, so a session resumes a task a worker left open; empty when none is. */
function openTasks(store: Store, max: number): string {
  const open = store.listTasks("in_progress");
  if (open.length === 0) return "";
  const lines = open.slice(0, max).map((task) => {
    const feature = task.featureId === null ? null : store.getFeature(task.featureId)?.name;
    const session = store.sessionOfTask(task.id);
    return `- ${task.id} ${task.title} (issue ${task.issueId}${feature ? `, feature branch ${feature}` : ""}, worktree ${task.worktree ?? "none"})${session === null ? "" : ` (session ${session.hostSessionId})`}`;
  });
  if (open.length > max) lines.push(`- …and ${open.length - max} newer open tasks; task_list shows them all.`);
  return `\n\nOpen tasks, oldest first:\n\n${lines.join("\n")}`;
}

/** Truest tasks waiting on their review or their pull request, oldest first; empty when none is. */
function inReviewTasks(store: Store, max: number): string {
  const waiting = store.listTasks("in_review");
  if (waiting.length === 0) return "";
  const lines = waiting.slice(0, max).map((task) => `- ${task.id} ${task.title} (issue ${task.issueId}, at ${task.commitSha?.slice(0, 12) ?? "no commit"})`);
  if (waiting.length > max) lines.push(`- …and ${waiting.length - max} newer tasks in review; task_list shows them all.`);
  return `\n\nTasks in review, oldest first (task_brief shows whether a review covers each; task_pr opens a covered task's pull request, or updates the one already open):\n\n${lines.join("\n")}`;
}

/** One line per broken extension, with its kind, name and source; empty when none is broken. */
function brokenExtensions(store: Store): string {
  const broken = store.listExtensions({ state: "broken" });
  if (broken.length === 0) return "";
  const lines = broken.map((extension) => `- ${extension.kind} ${extension.name} (source ${extension.source ?? "written in the project"})`);
  return `\n\nBroken extensions (each landed, but its wiring failed):\n\n${lines.join("\n")}`;
}
