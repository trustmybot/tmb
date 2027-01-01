// One change followed through the record, whichever session handled it: from the issues it belongs to, to the
// goal above them, their decisions, tasks, sessions, agents and pull requests, and what still waits. It follows
// only links the record holds as rows; a shared session, area, label or milestone is never one. Reads only.
import { type Affected, affectedBy } from "./change-affected.ts";
import { type DecisionLink, type StatusLink, statusLinks, statusOf } from "./decision-links.ts";
import { type IssueProgress, issueProgress } from "./issue-progress.ts";
import { mergedTaskIds } from "./issue-work.ts";
import type { Comment, Issue, IssueLink, IssueMilestone } from "./issues.ts";
import type { StoredEvent } from "./projections.ts";
import type { PullRequest } from "./pull-requests.ts";
import type { BranchAgent, TaskAgent, TaskSession } from "./session-work.ts";
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";
import { ABANDONED, type DecisionStatus, OPEN } from "./values.ts";
import type { BaseOfRepo } from "./work-base.ts";

/** What a trace starts from, by its record id. */
export type TraceStart = { kind: "issue" | "task" | "pull_request" | "decision" | "note"; id: string };
/** One task with the feature branch it is on, who worked on it and, apart, on its branch for no task, and the pull requests it is linked to, by their ids. */
export type TracedTask = { task: Task; featureBranch: string | null; merged: boolean; sessions: TaskSession[]; agents: TaskAgent[]; branchAgents: BranchAgent[]; pullRequestIds: string[] };
/** One of the issues, with its goal: the issues above it, nearest first, and its milestone. */
export type TracedIssue = { issue: Issue; parents: Issue[]; milestone: IssueMilestone | null; progress: IssueProgress };
/** A decision or a note with its status, the links that give it, and its own links to the work it applies to. */
export type TracedEntry = { entry: Comment; status: DecisionStatus; because: StatusLink[]; appliesTo: DecisionLink[] };
/** An entry outside the traced issues that a link joins to them or to something of theirs, with its own status. */
export type LinkedEntry = { link: DecisionLink; other: Comment; status: DecisionStatus; issue: Issue | null };
export type ChangeTrace = {
  issues: TracedIssue[];
  /** Every decision on the issues and those above them, and each note there with a live link, newest first. */
  decisions: TracedEntry[];
  linkedEntries: LinkedEntry[];
  /** The ids of the issues that have a task and no decision of their own. */
  withoutRationale: string[];
  tasks: TracedTask[];
  pullRequests: PullRequest[];
  /** Each live link of the issues once, with the issue at its other end. */
  links: { link: IssueLink; other: Issue }[];
  /** What rests on the decision or the note the trace starts from; null for any other start. */
  affected: Affected | null;
};

/** The ids of the issues a change belongs to. */
function issuesOf(store: Store, { kind, id }: TraceStart): string[] {
  if (kind === "issue") return [id];
  if (kind === "task") return [store.getTask(id)!.issueId];
  if (kind === "decision" || kind === "note") return [String(store.mirror.rowOf("comment", id)!.issue_id)];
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

/** The decisions and the linked notes among `entries`, each with its status, and the entries elsewhere that a link joins to them or to the records `others`. */
function decisionsOf(store: Store, entries: readonly Comment[], others: readonly string[]): Pick<ChangeTrace, "decisions" | "linkedEntries"> {
  const here = new Set(entries.map(({ id }) => id));
  const scope = [...here, ...others];
  const linked = new Set(store.decisionLinks.touching(scope).flatMap(({ entryId, targetId }) => [entryId, targetId]));
  const counting = store.decisionLinks.counting(scope);
  const isOpen = (issueId: string): boolean => store.getIssue(issueId)!.state === OPEN;
  const decisions = entries
    .filter(({ id, kind }) => kind === "decision" || linked.has(id))
    .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1))
    .map((entry): TracedEntry => {
      const because = statusLinks(entry.id, counting, isOpen);
      return { entry, status: statusOf(because), because, appliesTo: counting.filter(({ kind, entryId }) => kind === "applies_to" && entryId === entry.id) };
    });
  const elsewhere = counting.flatMap((link) => {
    const otherId = !here.has(link.entryId) ? link.entryId : link.targetKind === "comment" && !here.has(link.targetId) ? link.targetId : null;
    return otherId === null ? [] : [{ link, otherId }];
  });
  const named = new Map(store.issues.commentsById(elsewhere.map(({ otherId }) => otherId)).map((entry) => [entry.id, entry]));
  const countingThere = store.decisionLinks.counting([...named.keys()]);
  return {
    decisions,
    linkedEntries: elsewhere.map(({ link, otherId }) => {
      const other = named.get(otherId)!;
      return { link, other, status: statusOf(statusLinks(otherId, countingThere, isOpen)), issue: other.issueId === null ? null : store.getIssue(other.issueId) };
    }),
  };
}

/** The change `start` is part of, with the issues above it followed at most `parentDepth` levels. `start` names a record that exists; `baseOfRepo` tells what merged into the base of work on no feature branch. */
export function changeTrace(store: Store, start: TraceStart, parentDepth: number, baseOfRepo: BaseOfRepo): ChangeTrace {
  const issueIds = issuesOf(store, start);
  const allTasks = store.listTasks();
  const tasks = allTasks.filter((task) => issueIds.includes(task.issueId));
  const taskIds = tasks.map(({ id }) => id);
  const featureIds = [...new Set(tasks.flatMap(({ featureId }) => (featureId === null ? [] : [featureId])))];
  const once = readOnce(store, allTasks, [...taskIds, ...featureIds]);
  const mergedIds = mergedTaskIds(once, tasks, baseOfRepo);
  const isIssueMerged = (issueId: string): boolean => {
    const worked = tasks.filter((task) => task.issueId === issueId && task.state !== ABANDONED);
    return worked.length > 0 && worked.every(({ id }) => mergedIds.has(id));
  };

  const issues = issueIds.map((id): TracedIssue => ({
    issue: store.getIssue(id)!,
    parents: store.parentsOf(id, parentDepth),
    milestone: store.milestoneOf(id),
    progress: issueProgress(once, id, isIssueMerged(id))!,
  }));
  const familyIds = [...new Set(issues.flatMap(({ issue, parents }) => [issue.id, ...parents.map(({ id }) => id)]))];

  const featureNames = store.sessionWork.featureNames(featureIds);
  const sessions = byTask(store.sessionWork.sessionsOfTasks(taskIds));
  const agents = byTask(store.sessionWork.agentsOfTasks(taskIds));
  const branchAgents = store.sessionWork.agentsOfBranches(featureIds);
  const pullRequestLinks = store.sessionWork.pullRequestsOfIssues(issueIds);
  const pullRequestsByTask = byTask(pullRequestLinks);
  const pullRequestIds = new Set([...(start.kind === "pull_request" ? [start.id] : []), ...pullRequestLinks.map(({ pullRequestId }) => pullRequestId)]);

  const entries = familyIds.flatMap((id) => store.listComments(id)).filter(({ kind }) => kind === "decision" || kind === "note");
  const { decisions, linkedEntries } = decisionsOf(store, entries, [...familyIds, ...taskIds, ...pullRequestIds]);

  const links = new Map(issues.flatMap(({ issue }) => issue.links.map((link) => [link.id, { link, otherId: link.issueId === issue.id ? link.targetId : link.issueId }])));
  return {
    issues,
    decisions,
    linkedEntries,
    withoutRationale: issueIds.filter((id) => tasks.some(({ issueId }) => issueId === id) && !entries.some(({ issueId, kind }) => kind === "decision" && issueId === id)),
    tasks: tasks.map((task) => ({
      task,
      featureBranch: task.featureId === null ? null : (featureNames.get(task.featureId) ?? null),
      merged: mergedIds.has(task.id),
      sessions: sessions.get(task.id) ?? [],
      agents: agents.get(task.id) ?? [],
      branchAgents: branchAgents.filter(({ featureId }) => featureId === task.featureId),
      pullRequestIds: (pullRequestsByTask.get(task.id) ?? []).map(({ pullRequestId }) => pullRequestId),
    })),
    pullRequests: [...pullRequestIds].sort().map((id) => store.getPullRequest(id)!),
    links: [...links.values()].map(({ link, otherId }) => ({ link, other: store.getIssue(otherId)! })),
    affected:
      start.kind === "decision" || start.kind === "note"
        ? affectedBy(store, entries.find(({ id }) => id === start.id)!, allTasks, baseOfRepo, (ids, features) => readOnce(store, allTasks, [...ids, ...features]))
        : null,
  };
}
