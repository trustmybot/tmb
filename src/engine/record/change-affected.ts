// What rests on a decision, for who is about to change it: open work, merged changes and follow-ups, each confirmed by a row of the record
// that is its reason; and apart from them, what only mentions the decision or its issue in text, found at the read and never stored.
import type { DecisionLink } from "./decision-links.ts";
import { mergedTaskIds } from "./issue-work.ts";
import { type Comment, type Issue, issueRefOf } from "./issues.ts";
import type { PullRequest } from "./pull-requests.ts";
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";
import { ABANDONED, type DecisionLinkKind, type IssueLinkKind, MERGED, OPEN } from "./values.ts";
import type { BaseOfRepo } from "./work-base.ts";

/** The row that confirms an entry: a live link and its two ends, or `own_issue`, a task of the decision's issue started after the decision. */
export type AffectedReason = { relation: DecisionLinkKind | IssueLinkKind | "own_issue"; from: string; to: string; reason?: string };
type Because = { because: AffectedReason[] };
type AffectedTask = { kind: "task"; task: Task; issue: Issue; pullRequests: PullRequest[] };
/** `pullRequests` only for a closed issue that stands for its own work, as it has no task. */
type AffectedIssue = { kind: "issue"; issue: Issue; pullRequests?: PullRequest[] };
/** A pull request the decision applies to that no task stands for: it has none, or only abandoned ones. */
type AffectedPullRequest = { kind: "pull_request"; pullRequest: PullRequest };
type LinkedComment = { kind: "entry"; entry: Comment; issue: Issue | null };
export type AffectedWork = (AffectedTask | AffectedIssue | AffectedPullRequest) & Because;
export type FollowUp = (AffectedIssue | LinkedComment) & Because;
/** What a text names, the decision or only its issue, and where: the field, the line of that field, and the words found. */
export type Mention = { names: "decision" | "issue"; field: string; line: number; mention: string };
/** A record written or changed after the decision whose text mentions it or its issue, which confirms nothing. */
export type PossibleConnection = (AffectedIssue | LinkedComment | Omit<AffectedTask, "pullRequests">) & { where: Mention };
/** Each list newest first, and in `possible` what names the decision before what names only its issue; a record stands in one of them, once. */
export type Affected = { openWork: AffectedWork[]; merged: AffectedWork[]; followUps: FollowUp[]; possible: PossibleConnection[] };

/** A text of a record, by the name of its field. */
type Field = { field: string; text: string };

const newestFirst = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number => (a < b ? 1 : a > b ? -1 : 0);

/** Records by id, each with every reason it is there for. */
class Reasons {
  readonly byId = new Map<string, AffectedReason[]>();

  add(id: string, reason: AffectedReason): void {
    const held = this.byId.get(id) ?? [];
    if (!held.some(({ relation, from, to, reason: text }) => relation === reason.relation && from === reason.from && to === reason.to && text === reason.reason)) held.push(reason);
    this.byId.set(id, held);
  }
}

const reasonOf = ({ kind, entryId, targetId, reason }: DecisionLink): AffectedReason => ({ relation: kind, from: entryId, to: targetId, reason });

/** The texts of a task's spec, each string of its JSON by its path; a spec that is no JSON is one text. */
function specFields(spec: string): Field[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(spec);
  } catch {
    return [{ field: "spec", text: spec }];
  }
  const fields: Field[] = [];
  const walk = (value: unknown, field: string): void => {
    if (typeof value === "string") fields.push({ field, text: value });
    else if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${field}[${index}]`));
    else if (value !== null && typeof value === "object") for (const [key, item] of Object.entries(value)) walk(item, `${field}.${key}`);
  };
  walk(parsed, "spec");
  return fields;
}

/** Finds a mention in some fields: the entry's id, else its issue's address or reference, a bare #N only in a text of the issue's own repo. */
function mentionFinder(entryId: string, issue: Issue): (fields: readonly Field[], repoId: string | null) => Mention | null {
  const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
  // Fixed words between two one-character looks, so a long text is read once.
  const pattern = (...words: string[]): RegExp => new RegExp(`(?:${words.join("|")})(?![A-Za-z0-9])`, "i");
  const firstOf = (names: Mention["names"], wanted: RegExp, fields: readonly Field[]): Mention | null => {
    for (const { field, text } of fields) {
      const found = wanted.exec(text);
      if (found !== null) return { names, field, line: text.slice(0, found.index).split("\n").length, mention: found[0] };
    }
    return null;
  };
  const byId = pattern(`(?<![A-Za-z0-9])${literal(entryId)}`);
  const ref = issueRefOf(issue.remoteUrl);
  if (ref === null) return (fields) => firstOf("decision", byId, fields);
  // No letter, digit or sign of a name before it, so it is no end of a longer name.
  const whole = "(?<![A-Za-z0-9_/&.-])";
  const everywhere = [`${whole}(?:https?://)?${literal(issue.remoteUrl!.replace(/^https?:\/\//, ""))}`, `${whole}${literal(ref)}`];
  const elsewhere = pattern(...everywhere);
  const sameRepo = pattern(...everywhere, `(?<![A-Za-z0-9/&.-])${literal(ref.slice(ref.indexOf("#")))}`);
  return (fields, repoId) => firstOf("decision", byId, fields) ?? firstOf("issue", repoId !== null && repoId === issue.repoId ? sameRepo : elsewhere, fields);
}

/** What rests on the decision or the note `entry`, which is on an issue; `tasks` are all of the record's. */
export function affectedBy(store: Store, entry: Comment, tasks: readonly Task[], baseOfRepo: BaseOfRepo, readTasksOnce: (taskIds: readonly string[], featureIds: readonly string[]) => Store): Affected {
  const ownIssueId = entry.issueId!;
  const [taskReasons, issueReasons, pullRequestReasons, entryReasons, blockedReasons] = [new Reasons(), new Reasons(), new Reasons(), new Reasons(), new Reasons()];
  const tasksOf = new Map<string, Task[]>();
  for (const task of tasks) if (task.state !== ABANDONED) tasksOf.set(task.issueId, [...(tasksOf.get(task.issueId) ?? []), task]);
  const taskById = new Map([...tasksOf.values()].flat().map((task) => [task.id, task]));
  const everyTask = new Map(tasks.map((task) => [task.id, task]));
  /** The tasks of an issue started after the entry was recorded. An id holds the time its record was made, which a later post of it does not move. */
  const addLaterTasks = (issueId: string, reason: AffectedReason): void => {
    for (const { id } of tasksOf.get(issueId) ?? []) if (id > entry.id) taskReasons.add(id, reason);
  };

  // What the entry applies to counts after it is replaced too: that is the work the change concerns.
  for (const link of store.decisionLinks.touching([entry.id])) {
    if (link.kind !== "applies_to") continue;
    const reason = reasonOf(link);
    if (link.targetKind === "task") taskReasons.add(link.targetId, reason);
    else if (link.targetKind === "issue") {
      issueReasons.add(link.targetId, reason);
      for (const { id } of tasksOf.get(link.targetId) ?? []) taskReasons.add(id, reason);
    } else {
      const delivered = store.sessionWork.tasksOfPullRequest(link.targetId).filter((id) => taskById.has(id));
      if (delivered.length === 0) pullRequestReasons.add(link.targetId, reason);
      for (const id of delivered) taskReasons.add(id, reason);
    }
  }
  addLaterTasks(ownIssueId, { relation: "own_issue", from: entry.id, to: ownIssueId });
  const recordedAt = Date.parse(entry.createdAt);
  const isWrittenLater = (id: string, writtenAt: string): boolean => {
    const later = Date.parse(writtenAt) - recordedAt;
    return later > 0 || (later === 0 && id > entry.id);
  };
  for (const { id, parentId, writtenAt } of store.issues.subIssuesOf(ownIssueId)) {
    const reason: AffectedReason = { relation: "parent", from: id, to: parentId };
    addLaterTasks(id, reason);
    if (isWrittenLater(id, writtenAt)) issueReasons.add(id, reason);
  }
  for (const link of store.decisionLinks.counting([entry.id, ownIssueId])) {
    if (link.targetKind === "comment") entryReasons.add(link.entryId === entry.id ? link.targetId : link.entryId, reasonOf(link));
    else if (link.kind === "waits_on" && link.targetId === ownIssueId && link.entryId !== entry.id) entryReasons.add(link.entryId, reasonOf(link));
  }

  // An abandoned task is among them only where the entry applies to that task itself.
  const listedTasks = [...taskReasons.byId].map(([id, because]) => ({ task: everyTask.get(id)!, because }));
  const workIssueIds = [...new Set([...listedTasks.map(({ task }) => task.issueId), ...issueReasons.byId.keys()])];
  const workIssues = store.issues.issuesById(workIssueIds);
  for (const { id, links } of workIssues) {
    for (const link of links) if (link.kind === "blocked_by" && link.targetId === id) blockedReasons.add(link.issueId, { relation: link.kind, from: link.issueId, to: id });
  }
  // An entry that waits on an issue of this work, or that waits and was written on one.
  const comments = store.issues.entryTexts();
  const isOnWork = (issueId: string | null): boolean => issueId !== null && workIssueIds.includes(issueId);
  const writtenOnWork = comments.flatMap(({ id, issueId }) => (isOnWork(issueId) ? [id] : []));
  const onWork = new Set(writtenOnWork);
  for (const link of store.decisionLinks.counting([...workIssueIds, ...writtenOnWork])) {
    if (link.kind === "waits_on" && link.entryId !== entry.id && (onWork.has(link.entryId) || isOnWork(link.targetId))) entryReasons.add(link.entryId, reasonOf(link));
  }
  const linkedEntries = store.issues.commentsById([...entryReasons.byId.keys()]);

  const mentionOf = mentionFinder(entry.id, store.getIssue(ownIssueId)!);
  const texts = store.issues.issueTexts();
  const repoOf = new Map(texts.map(({ id, repoId }) => [id, repoId]));
  const mentions = new Map<string, Mention>();
  /** The mentions in texts older than the decision, which count only where the text changed after it. */
  const older = new Set<string>();
  const look = (id: string, isLater: boolean, fields: readonly Field[], repoId: string | null): void => {
    const found = mentionOf(fields, repoId);
    if (found === null) return;
    mentions.set(id, found);
    if (!isLater) older.add(id);
  };
  for (const { id, title, body, repoId, writtenAt } of texts) {
    if (id !== ownIssueId && !workIssueIds.includes(id)) look(id, isWrittenLater(id, writtenAt), [{ field: "title", text: title }, { field: "body", text: body }], repoId);
  }
  for (const { id, issueId, spec } of taskById.values()) if (issueId !== ownIssueId && !taskReasons.byId.has(id)) look(id, id > entry.id, specFields(spec), repoOf.get(issueId) ?? null);
  for (const { id, body, issueId, repoId } of comments) {
    if (issueId !== ownIssueId && !entryReasons.byId.has(id)) look(id, id > entry.id, [{ field: "body", text: body }], issueId === null ? repoId : (repoOf.get(issueId) ?? null));
  }
  const rewritten = store.issues.rewrittenSince([...older], entry.id);
  for (const id of older) if (!rewritten.has(id)) mentions.delete(id);
  const mentioningEntries = store.issues.commentsById(comments.flatMap(({ id }) => (mentions.has(id) ? [id] : [])));

  const named = new Map(
    store.issues
      .issuesById([
        ...new Set([
          ...workIssueIds,
          ...blockedReasons.byId.keys(),
          ...[...linkedEntries, ...mentioningEntries].flatMap(({ issueId }) => (issueId === null ? [] : [issueId])),
          ...[...mentions.keys()].map((id) => taskById.get(id)?.issueId ?? id),
        ]),
      ])
      .map((issue) => [issue.id, issue]),
  );
  const issueOf = ({ issueId }: Comment): Issue | null => (issueId === null ? null : named.get(issueId)!);

  const appliesTo = (because: readonly AffectedReason[]): boolean => because.some(({ relation }) => relation === "applies_to");
  /** The closed issues the entry applies to that have no task to stand for them. */
  const closedAlone = [...issueReasons.byId].flatMap(([id, because]) => (named.get(id)!.state !== OPEN && appliesTo(because) && !tasksOf.has(id) ? [id] : []));
  const pullRequestIds = new Map<string, string[]>();
  const addPullRequests = (issueIds: readonly string[], byOf: (taskId: string | null) => string | null): void => {
    for (const { pullRequestId, taskId } of store.sessionWork.pullRequestsOfIssues(issueIds)) {
      const by = byOf(taskId);
      if (by !== null && !pullRequestIds.get(by)?.includes(pullRequestId)) pullRequestIds.set(by, [...(pullRequestIds.get(by) ?? []), pullRequestId]);
    }
  };
  addPullRequests([...new Set(listedTasks.map(({ task }) => task.issueId))], (taskId) => taskId);
  for (const id of closedAlone) addPullRequests([id], () => id);
  const pullRequestsOf = (id: string): PullRequest[] => (pullRequestIds.get(id) ?? []).map((each) => held.get(each)!);
  const held = new Map([...new Set([...[...pullRequestIds.values()].flat(), ...pullRequestReasons.byId.keys()])].map((id) => [id, store.getPullRequest(id)!]));
  const once = readTasksOnce(listedTasks.map(({ task }) => task.id), [...new Set(listedTasks.flatMap(({ task }) => (task.featureId === null ? [] : [task.featureId])))]);

  /** Whether an issue the pull request belongs to is open, one it is tied to only by an abandoned task included. */
  const hasOpenIssue = (pullRequestId: string): boolean => {
    const ofTasks = store.sessionWork.tasksOfPullRequest(pullRequestId).map((id) => everyTask.get(id)!.issueId);
    return store.issues.issuesById([...new Set([...ofTasks, ...store.sessionWork.issuesOfPullRequest(pullRequestId)])]).some(({ state }) => state === OPEN);
  };

  const mergedIds = mergedTaskIds(once, listedTasks.map(({ task }) => task), baseOfRepo);
  const openWork: [string, AffectedWork][] = [];
  const merged: [string, AffectedWork][] = [];
  for (const { task, because } of listedTasks) {
    const issue = named.get(task.issueId)!;
    const isOpenWork = task.state === ABANDONED ? issue.state === OPEN : !mergedIds.has(task.id);
    (isOpenWork ? openWork : merged).push([task.id, { kind: "task", task, issue, pullRequests: pullRequestsOf(task.id), because }]);
  }
  for (const [id, because] of issueReasons.byId) {
    const issue = named.get(id)!;
    if (issue.state === OPEN) openWork.push([id, { kind: "issue", issue, because: [...because, ...(blockedReasons.byId.get(id) ?? [])] }]);
  }
  for (const id of closedAlone) merged.push([id, { kind: "issue", issue: named.get(id)!, pullRequests: pullRequestsOf(id), because: issueReasons.byId.get(id)! }]);
  for (const [id, because] of pullRequestReasons.byId) {
    const pullRequest = held.get(id)!;
    const isOpenWork = pullRequest.state === OPEN || (pullRequest.state !== MERGED && hasOpenIssue(id));
    (isOpenWork ? openWork : merged).push([id, { kind: "pull_request", pullRequest, because }]);
  }
  const followUps = linkedEntries.map((linked): [string, FollowUp] => [linked.id, { kind: "entry", entry: linked, issue: issueOf(linked), because: entryReasons.byId.get(linked.id)! }]);
  for (const [id, because] of blockedReasons.byId) {
    const issue = named.get(id)!;
    if (issue.state !== OPEN || issueReasons.byId.has(id)) continue;
    followUps.push([id, { kind: "issue", issue, because }]);
    mentions.delete(id);
  }
  const mentioning = new Map(mentioningEntries.map((found) => [found.id, found]));
  const possible = [...mentions].map(([id, where]): [string, PossibleConnection] => {
    const task = taskById.get(id);
    if (task !== undefined) return [id, { kind: "task", task, issue: named.get(task.issueId)!, where }];
    const found = mentioning.get(id);
    return [id, found === undefined ? { kind: "issue", issue: named.get(id)!, where } : { kind: "entry", entry: found, issue: issueOf(found), where }];
  });
  const sorted = <T>(list: [string, T][]): T[] => list.sort(newestFirst).map(([, each]) => each);
  return { openWork: sorted(openWork), merged: sorted(merged), followUps: sorted(followUps), possible: sorted(possible).sort((a, b) => Number(b.where.names === "decision") - Number(a.where.names === "decision")) };
}
