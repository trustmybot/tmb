// One change followed through the record, as the Trace page shows what the engine's trace says of it.
import type { IssueLinkKind } from "./issues.ts";
import type { BoundPullRequest } from "./pull-requests.ts";
import type { NamedSession, TitledState } from "./work.ts";

/** A pull request by its name and its state. */
export type TracePullRequest = Pick<BoundPullRequest, "id" | "url" | "title" | "state" | "draft">;

/** What a trace starts from. */
export type TraceKind = "issue" | "task" | "pull_request" | "decision" | "note";

/** What the live links say of a decision or a note. */
export type DecisionStatus = "replaced" | "in conflict" | "waiting" | "due another look" | "narrowed" | "no later link recorded";

/** A decision or a note by the first lines of its Markdown; `is_assumption` is a note that waits on an issue, and `pull_request_id` is set for one on a pull request. */
export type TraceEntry = { kind: "decision" | "note"; id: string; opening: string; is_assumption: boolean; issue: TitledState | null; pull_request_id: string | null };

/** A record the page names and links to. */
export type TraceRecord =
  | ({ kind: "issue" } & TitledState)
  | ({ kind: "task"; issue: TitledState } & TitledState)
  | ({ kind: "pull_request" } & TracePullRequest)
  | TraceEntry;

/** A row of the record that joins two others, read `from` one `to` the other; `own_issue` is a task of the decision's issue started after it, and `reason` is a decision link's own. */
export type TraceLink = {
  relation: "replaces" | "narrows" | "conflicts_with" | "waits_on" | "applies_to" | "own_issue" | IssueLinkKind;
  from: TraceRecord;
  to: TraceRecord;
  reason: string | null;
};

/** `pull_requests` are empty for what has none of its own to show. */
type RestingWork = { record: TraceRecord; pull_requests: TracePullRequest[]; because: TraceLink[] };

/** What only mentions the decision, or its issue: the field and its line, and the words found. */
type PossibleConnection = { record: TraceRecord; where: { names: "decision" | "issue"; field: string; line: number; mention: string } };

export type TracedDecision = {
  entry: TraceEntry;
  text: string;
  at: string;
  decided_by: "user" | "planner" | "not recorded";
  status: DecisionStatus;
  /** The links that give the status, the one that matters most first; none when no later link is recorded. */
  because: { status: DecisionStatus; other: TraceRecord; reason: string }[];
  applies_to: { record: TraceRecord; reason: string }[];
};

/** `of_branch` marks one that ran on the task's feature branch for no task, such as a reviewer. */
export type TracedAgent = { role: string; host: string | null; maker: string | null; model: string | null; requested_model: string | null; ran_another_model: boolean; runs: number; of_branch: boolean };

/** The sessions of one conversation that worked on a task, an agent's own among those of the planner's that started it; one of no conversation stands alone. `role` is whose it is. */
export type TracedConversation = { id: string; role: string; session: NamedSession | null; ran_as: { role: string; host: string }[] };

export type TracedTask = {
  task: TraceRecord;
  merged: boolean;
  pull_requests: TracePullRequest[];
  agents: TracedAgent[];
  conversations: TracedConversation[];
};

/** GET /api/trace/:kind/:id. */
export type TraceDetail = {
  start: TraceRecord;
  /** Each issue of the change, with its parents, nearest first. `id` of its milestone is null for one gone from the remote. */
  goal: { issue: TraceRecord; parents: TraceRecord[]; milestone: { id: string | null; title: string } | null }[];
  /** What rests on the decision or the note it starts from; null for any other start. */
  affected: { open_work: RestingWork[]; merged: RestingWork[]; follow_ups: RestingWork[]; possible: PossibleConnection[] } | null;
  /** Newest first, as are the tasks. */
  decisions: TracedDecision[];
  /** The decisions and notes of other issues that a link joins to this change. */
  linked_entries: { entry: TraceEntry; status: DecisionStatus; link: TraceLink }[];
  /** The issues with work and no decision. */
  without_decision: TraceRecord[];
  tasks: TracedTask[];
  /** Those of the change that none of its tasks is linked to. */
  other_pull_requests: TracePullRequest[];
  waiting: { tasks: TraceRecord[]; issues: { issue: TraceRecord; outcomes: { status: string; evidence: string }[] }[] };
  linked_issues: TraceLink[];
};
