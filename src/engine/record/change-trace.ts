// One change followed through the record, whichever session handled it: from the issues it belongs to, to the
// goal above them, their decisions, tasks, sessions, agents and pull requests, and what still waits. It follows
// only links the record holds as rows; a shared session, area, label or milestone is never one. Reads only.
import { type IssueProgress, issueProgress } from "./issue-progress.ts";
import { taskWorkDelivered } from "./issue-work.ts";
import type { Comment, Issue, IssueLink, IssueMilestone } from "./issues.ts";
import type { StoredEvent } from "./projections.ts";
import type { PullRequest } from "./pull-requests.ts";
import type { TaskAgent, TaskSession } from "./session-work.ts";
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";

/** What a trace starts from, by its record id. */
export type TraceStart = { kind: "issue" | "task" | "pull_request" | "decision"; id: string };
/** One task with the feature branch it is on, who worked on it, and the pull requests it is linked to, by their ids. */
export type TracedTask = { task: Task; featureBranch: string | null; merged: boolean; sessions: TaskSession[]; agents: TaskAgent[]; pullRequestIds: string[] };
/** One of the issues, with its goal: the issues above it, nearest first, and its milestone. */
export type TracedIssue = { issue: Issue; parents: Issue[]; milestone: IssueMilestone | null; progress: IssueProgress };
export type ChangeTrace = {
  issues: TracedIssue[];
  /** Every decision on the issues and those above them, oldest first. */
  decisions: Comment[];
  /** The ids of the issues that have a task and no decision of their own. */
  withoutRationale: string[];
  tasks: TracedTask[];
  pullRequests: PullRequest[];
  /** Each live link of the issues once, with the issue at its other end. */
  links: { link: IssueLink; other: Issue }[];
};

/** The ids of the issues a change belongs to. */
function issuesOf(store: Store, { kind, id }: TraceStart): string[] {
  if (kind === "issue") return [id];
  if (kind === "task") return [store.getTask(id)!.issueId];
  if (kind === "decision") return [String(store.mirror.rowOf("comment", id)!.issue_id)];
  return store.sessionWork.issuesLinkedTo(id);
}

/** The same store for one trace, which answers the task list and the events of `records` from one read each. */
function readOnce(store: Store, tasks: Task[], records: readonly string[]): Store {
  const events = new Map<string, StoredEvent[]>(records.map((id) => [id, []]));
  for (const event of store.sessionWork.eventsOf(records)) events.get(event.recordId)!.push(event);
  const once = Object.create(store) as Store;
  once.listTasks = (state) => (state === undefined ? tasks : store.listTasks(state));
  once.history = (id) => events.get(id) ?? store.history(id);
  return once;
}

/** `items` by the task each names. */
function byTask<T extends { taskId: string | null }>(items: readonly T[]): Map<string, T[]> {
  const found = new Map<string, T[]>();
  for (const item of items) if (item.taskId !== null) found.set(item.taskId, [...(found.get(item.taskId) ?? []), item]);
  return found;
}

/** The change `start` is part of, with the issues above it followed at most `parentDepth` levels. `start` names a record that exists. */
export function changeTrace(store: Store, start: TraceStart, parentDepth: number): ChangeTrace {
  const issueIds = issuesOf(store, start);
  const allTasks = store.listTasks();
  const tasks = allTasks.filter((task) => issueIds.includes(task.issueId));
  const taskIds = tasks.map(({ id }) => id);
  const featureIds = [...new Set(tasks.flatMap(({ featureId }) => (featureId === null ? [] : [featureId])))];
  const once = readOnce(store, allTasks, [...taskIds, ...featureIds]);

  const issues = issueIds.map((id): TracedIssue => ({
    issue: store.getIssue(id)!,
    parents: store.parentsOf(id, parentDepth),
    milestone: store.milestoneOf(id),
    progress: issueProgress(once, id)!,
  }));
  const decisions = [...new Set(issues.flatMap(({ issue, parents }) => [issue.id, ...parents.map(({ id }) => id)]))]
    .flatMap((id) => store.listComments(id))
    .filter(({ kind }) => kind === "decision")
    .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1));

  const featureNames = store.sessionWork.featureNames(featureIds);
  const sessions = byTask(store.sessionWork.sessionsOfTasks(taskIds));
  const agents = byTask(store.sessionWork.agentsOfTasks(taskIds));
  const pullRequestLinks = store.sessionWork.pullRequestsOfIssues(issueIds);
  const pullRequestsByTask = byTask(pullRequestLinks);
  const pullRequestIds = new Set([...(start.kind === "pull_request" ? [start.id] : []), ...pullRequestLinks.map(({ pullRequestId }) => pullRequestId)]);

  const links = new Map(issues.flatMap(({ issue }) => issue.links.map((link) => [link.id, { link, otherId: link.issueId === issue.id ? link.targetId : link.issueId }])));
  return {
    issues,
    decisions,
    withoutRationale: issueIds.filter((id) => tasks.some(({ issueId }) => issueId === id) && !decisions.some(({ issueId }) => issueId === id)),
    tasks: tasks.map((task) => ({
      task,
      featureBranch: task.featureId === null ? null : (featureNames.get(task.featureId) ?? null),
      merged: taskWorkDelivered(once, task),
      sessions: sessions.get(task.id) ?? [],
      agents: agents.get(task.id) ?? [],
      pullRequestIds: (pullRequestsByTask.get(task.id) ?? []).map(({ pullRequestId }) => pullRequestId),
    })),
    pullRequests: [...pullRequestIds].sort().map((id) => store.getPullRequest(id)!),
    links: [...links.values()].map(({ link, otherId }) => ({ link, other: store.getIssue(otherId)! })),
  };
}
