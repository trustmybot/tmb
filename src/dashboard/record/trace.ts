// One change as the Trace page shows it: what the engine's trace answers, with every record it names read once for its title and its link.
import { type AffectedReason, changeTrace, type Comment, deciderOf, type DecisionLink, INTENT_PARENT_DEPTH, isAssumption, PLANNER_ROLE, type PullRequest, type Store, type TraceStart, waitingOf } from "../../engine/index.ts";
import type { TitledState, TraceDetail, TracedAgent, TracedConversation, TraceEntry, TraceKind, TraceLink, TracePullRequest, TraceRecord } from "../answers/index.ts";
import { runRanOn } from "./ran-on.ts";
import type { RecordReader } from "./record-reader.ts";

/** Enough lines of a Markdown text for its first one that shows something. */
const OPENING_LINES = 5;
const openingOf = (body: string): string => body.split("\n").filter((line) => line.trim() !== "").slice(0, OPENING_LINES).join("\n");

const pullRequestOf = ({ id, url, title, state, draft }: PullRequest): TracePullRequest => ({ id, url, title: title ?? null, state, draft });
/** `lines` with each that says the same as one before it left out: a replaces and a narrows link of one pair both read as a conflict. */
const withoutRepeats = <T>(lines: readonly T[]): T[] => [...new Map(lines.map((line) => [JSON.stringify(line), line])).values()];
const titled = ({ id, title, state }: TitledState): TitledState => ({ id, title, state });

/** The record the address names, or null when the record holds none of that kind; a decision on a pull request belongs to no issue, so nothing traces it. */
function startOf(store: Store, kind: string, id: string): TraceStart | null {
  const held: Readonly<Record<TraceKind, () => boolean>> = {
    issue: () => store.getIssue(id) !== null,
    task: () => store.getTask(id) !== null,
    pull_request: () => store.getPullRequest(id) !== null,
    decision: () => isEntry(),
    note: () => isEntry(),
  };
  const isEntry = (): boolean => store.issues.commentsById([id]).some((entry) => entry.kind === kind && entry.issueId !== null);
  return Object.hasOwn(held, kind) && held[kind as TraceKind]() ? { kind: kind as TraceKind, id } : null;
}

/** The records of these ids as the page names them. */
function recordNamer(store: Store, ids: readonly string[]): { record: (id: string) => TraceRecord; entry: (id: string) => TraceEntry } {
  const wanted = [...new Set(ids)];
  const entries = store.issues.commentsById(wanted);
  const tasks = wanted.flatMap((id) => store.getTask(id) ?? []);
  const issueIds = [...wanted, ...tasks.map(({ issueId }) => issueId), ...entries.flatMap(({ issueId }) => issueId ?? [])];
  const issues = new Map(store.issues.issuesById([...new Set(issueIds)]).map((issue) => [issue.id, titled(issue)]));
  const counting = store.decisionLinks.counting(entries.map(({ id }) => id));
  const entryOf = (entry: Comment): TraceEntry => ({
    kind: entry.kind as TraceEntry["kind"],
    id: entry.id,
    opening: openingOf(entry.body),
    is_assumption: isAssumption(entry, counting),
    issue: entry.issueId === null ? null : issues.get(entry.issueId)!,
    pull_request_id: entry.pullRequestId,
  });
  const entriesById = new Map(entries.map((entry) => [entry.id, entryOf(entry)]));
  const tasksById = new Map(tasks.map((task): [string, TraceRecord] => [task.id, { kind: "task", ...titled(task), issue: issues.get(task.issueId)! }]));
  return {
    entry: (id) => entriesById.get(id)!,
    record: (id) => {
      const issue = issues.get(id);
      return issue !== undefined ? { kind: "issue", ...issue } : (entriesById.get(id) ?? tasksById.get(id) ?? { kind: "pull_request", ...pullRequestOf(store.getPullRequest(id)!) });
    },
  };
}

/** GET /api/trace/:kind/:id; null when the record holds no such start. */
export function traceDetail(reader: RecordReader, kind: string, id: string): TraceDetail | null {
  const { store } = reader;
  const start = startOf(store, kind, id);
  if (start === null) return null;
  const trace = changeTrace(store, start, INTENT_PARENT_DEPTH, reader.baseOfRepo());
  const { affected } = trace;
  const waiting = waitingOf(trace);

  const resting = affected === null ? [] : [...affected.openWork, ...affected.merged, ...affected.followUps];
  const idOf = (found: (typeof resting)[number] | NonNullable<typeof affected>["possible"][number]): string =>
    found.kind === "task" ? found.task.id : found.kind === "issue" ? found.issue.id : found.kind === "pull_request" ? found.pullRequest.id : found.entry.id;
  const { record, entry } = recordNamer(store, [
    id,
    ...trace.issues.flatMap(({ issue, parents }) => [issue.id, ...parents.map((parent) => parent.id)]),
    ...trace.decisions.flatMap(({ entry, because, appliesTo }) => [entry.id, ...because.map(({ otherId }) => otherId), ...appliesTo.map(({ targetId }) => targetId)]),
    ...trace.linkedEntries.flatMap(({ link }) => [link.entryId, link.targetId]),
    ...trace.tasks.map(({ task }) => task.id),
    ...trace.links.flatMap(({ link }) => [link.issueId, link.targetId]),
    ...[...resting, ...(affected?.possible ?? [])].map(idOf),
    ...resting.flatMap(({ because }) => because.flatMap(({ from, to }) => [from, to])),
  ]);

  const linkOf = ({ relation, from, to, reason }: AffectedReason): TraceLink => ({ relation, from: record(from), to: record(to), reason: reason ?? null });
  const decisionLink = ({ kind, entryId, targetId, reason }: DecisionLink): TraceLink => linkOf({ relation: kind, from: entryId, to: targetId, reason });
  const restingView = (list: typeof resting) =>
    list.map((found) => ({ record: record(idOf(found)), pull_requests: ("pullRequests" in found ? (found.pullRequests ?? []) : []).map(pullRequestOf), because: found.because.map(linkOf) }));

  const milestoneId = (issueId: string) => reader.all("SELECT m.id FROM milestones m JOIN issues i ON i.milestone_id = m.id WHERE i.id = ? AND m.remote_gone_at IS NULL", issueId)[0]?.id as string | undefined;
  const pullRequests = new Map(trace.pullRequests.map((held) => [held.id, pullRequestOf(held)]));
  const ofTasks = new Set(trace.tasks.flatMap(({ pullRequestIds }) => pullRequestIds));
  const names = reader.namedSessions();
  type Ran = Pick<(typeof trace.tasks)[number]["agents"][number], "host" | "role" | "model" | "requestedModel" | "runs">;
  const agentOf = (ofBranch: boolean) => ({ host, role, model, requestedModel, runs }: Ran): TracedAgent => {
    const { maker, ran_another_model } = runRanOn({ billing: null, provider: null, model, requested_model: requestedModel });
    return { role, host, maker, model, requested_model: requestedModel, ran_another_model, runs, of_branch: ofBranch };
  };
  const currentIds = new Map<string, string>();
  const currentOf = (sessionId: string): string => {
    const current = currentIds.get(sessionId) ?? store.sessions.newestOf(sessionId);
    currentIds.set(sessionId, current);
    return current;
  };
  const conversationsOf = (sessions: (typeof trace.tasks)[number]["sessions"]): TracedConversation[] => {
    const held = new Map<string, TracedConversation>();
    for (const { id, host, role } of sessions) {
      const planner = names.plannerOver(id);
      const current = currentOf(planner ?? id);
      const found = held.get(current) ?? { id: current, role: planner === null ? role : PLANNER_ROLE, session: names.find(current), ran_as: [] };
      if (!found.ran_as.some((ran) => ran.role === role && ran.host === host)) found.ran_as.push({ role, host });
      held.set(current, found);
    }
    return [...held.values()];
  };
  return {
    start: record(id),
    goal: trace.issues.map(({ issue, parents, milestone }) => ({
      issue: record(issue.id),
      parents: parents.map((parent) => record(parent.id)),
      milestone: milestone && { id: milestoneId(issue.id) ?? null, title: milestone.title },
    })),
    affected: affected && {
      open_work: restingView(affected.openWork),
      merged: restingView(affected.merged),
      follow_ups: restingView(affected.followUps),
      possible: affected.possible.map((found) => ({ record: record(idOf(found)), where: found.where })),
    },
    decisions: trace.decisions.map((held) => ({
      entry: entry(held.entry.id),
      text: held.entry.body,
      at: held.entry.createdAt,
      decided_by: deciderOf(held.entry),
      status: held.status,
      because: withoutRepeats(held.because.map(({ status, otherId, link }) => ({ status, other: record(otherId), reason: link.reason }))),
      applies_to: held.appliesTo.map(({ targetId, reason }) => ({ record: record(targetId), reason })),
    })),
    linked_entries: withoutRepeats(trace.linkedEntries.map(({ link, other, status }) => ({ entry: entry(other.id), status, link: decisionLink(link) }))),
    without_decision: trace.withoutRationale.map(record),
    tasks: trace.tasks.toReversed().map(({ task, merged, pullRequestIds, agents, branchAgents, sessions }) => ({
      task: record(task.id),
      merged,
      pull_requests: pullRequestIds.map((each) => pullRequests.get(each)!),
      agents: [...agents.map(agentOf(false)), ...branchAgents.map(agentOf(true))],
      conversations: conversationsOf(sessions),
    })),
    other_pull_requests: [...pullRequests.values()].filter((held) => !ofTasks.has(held.id)),
    waiting: {
      tasks: waiting.openTasks.map(record),
      issues: waiting.issues.filter(({ outcomes }) => outcomes.length > 0).map(({ issueId, outcomes }) => ({ issue: record(issueId), outcomes })),
    },
    linked_issues: trace.links.map(({ link }) => linkOf({ relation: link.kind, from: link.issueId, to: link.targetId })),
  };
}
