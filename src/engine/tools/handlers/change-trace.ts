// change_trace: one change followed through the record, as src/engine/record/change-trace.ts reads it, without a
// stranger's words. What the record does not hold is said as such: who made an old decision, and that no later link says one is replaced.
import { ABANDONED, type Actor, type ChangeTrace, changeTrace, type Comment, type DecisionLinkKind, type DecisionLinkTarget, type DecisionStatus, DONE, type Issue, type IssueLinkKind, type IssueState, type LinkedEntry, type PullRequest, type Store, type TaskAgent, type TracedEntry, type TracedTask, type TraceStart } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, ISSUE_REF, validateInput } from "../input.ts";
import { INTENT_PARENT_DEPTH, type IssueIntent, intentMilestone, isRemotePullRequest, isRemoteText, parentView, pullRequestWithRole, REFERENCE, resolveReadTarget, UNTRUSTED_COMMENTS_NOTE, withRole } from "./operations.ts";
import { TextWithholder } from "./withhold.ts";

export const changeTraceSchema: InputSchema = {
  type: "object",
  properties: { id: { type: "string", description: "An issue's, task's, pull request's or decision's id, or owner/repo#N.", pattern: ISSUE_REF } },
  required: ["id"],
  additionalProperties: false,
};

const NOT_RECORDED = "not recorded";

/** Who wrote a text on the remote when someone but the project's account did, and the mark where it is left out. */
type Marks = { remoteUrl?: string | null; remoteAuthor?: string | null; authorAssociation?: string | null; textWithheld?: string };
export type NamedIssue = { id: string; ref: string | null; title: string; state: IssueState } & Marks;
/** `status` is the first of `because`: what each live link says of it, with the other entry, or the issue it waits on, in `otherId`. */
export type TracedDecision = {
  id: string;
  kind: "decision" | "note";
  issueId: string;
  at: string;
  decidedBy: "user" | "planner" | typeof NOT_RECORDED;
  status: DecisionStatus;
  because?: { status: DecisionStatus; otherId: string; reason: string }[];
  appliesTo?: { kind: DecisionLinkTarget; id: string; reason: string }[];
  text: string;
} & Marks;
/** An entry outside the trace; `link.entryId` is the one the link is on. */
export type TracedLinkedEntry = { id: string; kind: "decision" | "note"; issue: NamedIssue | null; pullRequestId?: string; link: { kind: DecisionLinkKind; entryId: string; targetId: string; reason: string } };
export type TracedPullRequest = { id: string; url: string; state: string; title?: string } & Marks;
export type TracedWork = {
  id: string;
  issueId: string;
  title: string;
  state: string;
  /** Whether the record shows its work on the base branch. */
  merged: boolean;
  featureBranch: string | null;
  replaces?: string;
  /** The ids of the sessions, as `sessions` lists them, that ran it or wrote an event of it. */
  sessions: string[];
  agents: Omit<TaskAgent, "taskId">[];
  /** The ids of its pull requests, as `pullRequests` lists them. */
  pullRequests: string[];
};
export type ChangeTraceAnswer = {
  start: TraceStart & { issues: NamedIssue[] };
  untrusted?: string;
  goal: ({ issueId: string } & IssueIntentAbove)[];
  /** The decisions, and the notes with a link, newest first. */
  decisions: TracedDecision[];
  linkedEntries: TracedLinkedEntry[];
  /** The ids of the issues with a task and no decision. */
  noRecordedRationale: string[];
  work: { tasks: TracedWork[]; sessions: { id: string; host: string; role: string }[]; pullRequests: TracedPullRequest[] };
  waiting: { openTasks: string[]; issues: { issueId: string; merged: boolean; acceptance: string; outcomes: { status: string; evidence: string }[] }[] };
  /** `issueId` is the one the link is on: it is blocked by, a sub-issue of, or a duplicate of `targetId`. */
  linked: { kind: IssueLinkKind; issueId: string; targetId: string; other: NamedIssue }[];
};
type IssueIntentAbove = { milestone: IssueIntent["milestone"]; parents: ReturnType<typeof parentView>[] };

/** The record `named` names: a task or a decision by its id, else what issue_get reads. */
function resolveTraceStart(store: Store, named: string): TraceStart {
  if (!REFERENCE.test(named)) {
    const id = named.toUpperCase();
    if (store.getTask(id) !== null) return { kind: "task", id };
    const comment = store.mirror.rowOf("comment", id);
    if (comment !== null) {
      if (comment.kind === "decision" && comment.issue_id !== null) return { kind: "decision", id };
      throw new HandlerError("invalid_input", `${id} is a comment or a note, not a decision: give the id of the issue or the pull request it is on, ${String(comment.issue_id ?? comment.pull_request_id)}.`);
    }
  }
  const target = resolveReadTarget(store, named);
  return "issue" in target ? { kind: "issue", id: target.issue } : { kind: "pull_request", id: target.pullRequest };
}

/** Who decided, from the author a comment names; a decision from before the record kept one names none. */
function deciderOf({ author }: Pick<Comment, "author">): TracedDecision["decidedBy"] {
  if (author === undefined) return NOT_RECORDED;
  return author === "human" ? "user" : "planner";
}

function decisionView({ entry, status, because, appliesTo }: TracedEntry, withholder: TextWithholder): TracedDecision {
  const shown = withholder.comment(withRole(entry));
  return {
    id: shown.id,
    kind: shown.kind as TracedDecision["kind"],
    issueId: shown.issueId!,
    at: shown.createdAt,
    decidedBy: deciderOf(shown),
    status,
    ...(because.length === 0 ? {} : { because: because.map(({ status, otherId, link }) => ({ status, otherId, reason: link.reason })) }),
    ...(appliesTo.length === 0 ? {} : { appliesTo: appliesTo.map(({ targetKind, targetId, reason }) => ({ kind: targetKind, id: targetId, reason })) }),
    text: shown.body,
    ...(isRemoteText(shown) ? { remoteUrl: shown.url ?? null, remoteAuthor: shown.remoteAuthor, authorAssociation: shown.authorAssociation } : {}),
    ...(shown.textWithheld === undefined ? {} : { textWithheld: shown.textWithheld }),
  };
}

function linkedEntryView({ link: { kind, entryId, targetId, reason }, other, issue }: LinkedEntry, named: (issue: Issue) => NamedIssue): TracedLinkedEntry {
  return {
    id: other.id,
    kind: other.kind as TracedLinkedEntry["kind"],
    issue: issue === null ? null : named(issue),
    ...(other.pullRequestId === null ? {} : { pullRequestId: other.pullRequestId }),
    link: { kind, entryId, targetId, reason },
  };
}

function pullRequestView(held: PullRequest, withholder: TextWithholder): TracedPullRequest {
  const { id, url, state, title, remoteAuthor, authorAssociation, textWithheld } = withholder.pullRequest(pullRequestWithRole(held));
  return {
    id,
    url,
    state,
    ...(title === undefined ? {} : { title }),
    ...(isRemotePullRequest(held) ? { remoteAuthor, authorAssociation } : {}),
    ...(textWithheld === undefined ? {} : { textWithheld }),
  };
}

function workView({ task, featureBranch, merged, sessions, agents, pullRequestIds }: TracedTask): TracedWork {
  return {
    id: task.id,
    issueId: task.issueId,
    title: task.title,
    state: task.state,
    merged,
    featureBranch,
    ...(task.replaces === null ? {} : { replaces: task.replaces }),
    sessions: sessions.map(({ id }) => id),
    agents: agents.map(({ taskId: _, ...agent }) => agent),
    pullRequests: pullRequestIds,
  };
}

/** What still waits: the tasks nobody finished or abandoned, and each issue's outcomes that are not ticked. */
function waitingOf({ issues, tasks }: ChangeTrace, withholder: TextWithholder): ChangeTraceAnswer["waiting"] {
  return {
    openTasks: tasks.filter(({ task }) => task.state !== DONE && task.state !== ABANDONED).map(({ task }) => task.id),
    issues: issues.map(({ issue, progress }) => {
      const { delivery, acceptance, outcomes } = withholder.progress(issue.id, progress);
      return { issueId: issue.id, merged: delivery.merged, acceptance, outcomes: (outcomes ?? []).filter(({ status }) => status === "unmet" || status === "blocked") };
    }),
  };
}

export function changeTraceRead(store: Store, _actor: Actor, input: unknown): ChangeTraceAnswer {
  const start = resolveTraceStart(store, validateInput<{ id: string }>("change_trace", changeTraceSchema, input).id);
  const trace = changeTrace(store, start, INTENT_PARENT_DEPTH);
  const withholder = new TextWithholder(store);
  const named = (issue: Issue): NamedIssue => {
    const { body: _body, author: _author, ...facts } = parentView(issue, withholder);
    return facts;
  };
  const { issues, decisions, linkedEntries, pullRequests, links } = trace;
  const shownIssues = [...issues.flatMap(({ issue, parents }) => [issue, ...parents]), ...links.map(({ other }) => other), ...linkedEntries.flatMap(({ issue }) => (issue === null ? [] : [issue]))];
  const hasRemoteText = shownIssues.some(({ id }) => withholder.isOthersIssue(id)) || decisions.some(({ entry }) => isRemoteText(entry)) || pullRequests.some(isRemotePullRequest);
  const sessions = new Map(trace.tasks.flatMap((each) => each.sessions.map(({ id, host, role }) => [id, { id, host, role }])));
  return {
    start: { ...start, issues: issues.map(({ issue }) => named(issue)) },
    ...(hasRemoteText ? { untrusted: UNTRUSTED_COMMENTS_NOTE } : {}),
    goal: issues.map(({ issue, parents, milestone }) => ({ issueId: issue.id, milestone: intentMilestone(milestone), parents: parents.map((parent) => parentView(parent, withholder)) })),
    decisions: decisions.map((decision) => decisionView(decision, withholder)),
    linkedEntries: linkedEntries.map((entry) => linkedEntryView(entry, named)),
    noRecordedRationale: trace.withoutRationale,
    work: { tasks: trace.tasks.map(workView), sessions: [...sessions.values()], pullRequests: pullRequests.map((each) => pullRequestView(each, withholder)) },
    waiting: waitingOf(trace, withholder),
    linked: links.map(({ link, other }) => ({ kind: link.kind, issueId: link.issueId, targetId: link.targetId, other: named(other) })),
  };
}
