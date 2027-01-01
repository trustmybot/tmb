// change_trace: one change followed through the record, as src/engine/record/change-trace.ts reads it, without a
// stranger's words. What the record does not hold is said as such: who made an old decision, and whether one still applies.
import { ABANDONED, type Actor, type ChangeTrace, changeTrace, type Comment, DONE, type Issue, type IssueLinkKind, type IssueState, type PullRequest, type Store, type TaskAgent, type TracedTask, type TraceStart } from "../../record/index.ts";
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
/** Said with every trace, as no row of the record links a decision to the one that replaced it. */
export const DECISIONS_NOTE = "Whether a decision still applies is not recorded yet: read them together, and ask the user where two conflict.";

/** Who wrote a text on the remote when someone but the project's account did, and the mark where it is left out. */
type Marks = { remoteUrl?: string | null; remoteAuthor?: string | null; authorAssociation?: string | null; textWithheld?: string };
export type NamedIssue = { id: string; ref: string | null; title: string; state: IssueState } & Marks;
export type TracedDecision = { id: string; issueId: string; at: string; decidedBy: "user" | "planner" | typeof NOT_RECORDED; text: string } & Marks;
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
  decisionsNote: string;
  decisions: TracedDecision[];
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

function decisionView(held: Comment, withholder: TextWithholder): TracedDecision {
  const shown = withholder.comment(withRole(held));
  return {
    id: shown.id,
    issueId: shown.issueId!,
    at: shown.createdAt,
    decidedBy: deciderOf(shown),
    text: shown.body,
    ...(isRemoteText(shown) ? { remoteUrl: shown.url ?? null, remoteAuthor: shown.remoteAuthor, authorAssociation: shown.authorAssociation } : {}),
    ...(shown.textWithheld === undefined ? {} : { textWithheld: shown.textWithheld }),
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
  const { issues, decisions, pullRequests, links } = trace;
  const shownIssues = [...issues.flatMap(({ issue, parents }) => [issue, ...parents]), ...links.map(({ other }) => other)];
  const hasRemoteText = shownIssues.some(({ id }) => withholder.isOthersIssue(id)) || decisions.some(isRemoteText) || pullRequests.some(isRemotePullRequest);
  const sessions = new Map(trace.tasks.flatMap((each) => each.sessions.map(({ id, host, role }) => [id, { id, host, role }])));
  return {
    start: { ...start, issues: issues.map(({ issue }) => named(issue)) },
    ...(hasRemoteText ? { untrusted: UNTRUSTED_COMMENTS_NOTE } : {}),
    goal: issues.map(({ issue, parents, milestone }) => ({ issueId: issue.id, milestone: intentMilestone(milestone), parents: parents.map((parent) => parentView(parent, withholder)) })),
    decisionsNote: DECISIONS_NOTE,
    decisions: decisions.map((decision) => decisionView(decision, withholder)),
    noRecordedRationale: trace.withoutRationale,
    work: { tasks: trace.tasks.map(workView), sessions: [...sessions.values()], pullRequests: pullRequests.map((each) => pullRequestView(each, withholder)) },
    waiting: waitingOf(trace, withholder),
    linked: links.map(({ link, other }) => ({ kind: link.kind, issueId: link.issueId, targetId: link.targetId, other: named(other) })),
  };
}
