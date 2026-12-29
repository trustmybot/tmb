import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { keepPreviousData, notifyManager, type QueryClient, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ThemeSettingName, ThemeValues } from '../../../theme-settings.ts';
import { type Choice, type ChoiceFieldName, type FieldChoice, fieldsSetBy, isListField, type IssueFieldName, issueWrites, type ListChoice, sameValues, valuesOf, valuesToSend } from './issueWrites.ts';
import { readQueue } from './readQueue.ts';

export type Row = Record<string, unknown>;

/** Who made a record: the user, an agent named by its role and host, or tmb's own syncer or upgrade. */
export type Actor = { kind: 'human' } | { kind: 'agent'; role: string; host: string } | { kind: 'tmb'; source: string; remote?: string | null };

export interface Summary {
  issues: { open: number; closed: number };
  tasks_by_state: Array<{ state: string; count: number }>;
  /** The tasks bound to no pull request, the abandoned left out. */
  tasks_in_no_pull_request: number;
  open_runs: number;
  recent_runs: Row[];
}

/** What the work on a feature branch delivers or decides: the pull request its tasks are in, null while one is in none, then the issues of those, and how many tasks it is. */
export interface WorkDelivery {
  pull_request: BoundPullRequest | null;
  issues: Array<{ id: string; title: string }>;
  tasks: number;
}

/** An issue a pull request is linked to; one the record does not hold is known by its number and its page on the remote. */
export type IssueOfPullRequest = { id: string; title: string } | { id: null; number: number; url: string };

/** The work a Needs attention entry is on, which names the page it links to; `feature` is told by its delivery. */
export type AttentionWorkKind = 'task' | 'feature' | 'issue';

/** GET /api/needs-attention: the exceptions the engine's needs-attention derivation holds, in its order, then the open issues whose decision waits for the user, newest first. */
export type AttentionEntry = {
  work_id: string;
  work_name: string;
  cause: 'task_failed' | 'review_failed' | 'review_stale' | 'outcomes_unmet' | 'outcomes_missing' | 'close_missed' | 'text_edited' | 'ticks_unconfirmed' | 'decision_waits';
  /** The commit sha or event id the condition rests on; the label, for a decision that waits. */
  revision: string;
  /** What resolves it: a tool, or an edit of the work. */
  resolved_by: string;
  /** When the condition arose, or null when the record cannot say. */
  at: string | null;
  /** Null only for work on no feature branch. */
} & ({ work_kind: AttentionWorkKind; delivery: WorkDelivery } | { work_kind: Exclude<AttentionWorkKind, 'feature'>; delivery: null });

/** GET /api/live-activity: a run as /api/runs answers it, marked running while the record has no end for it. */
export type ActivityRun = Row & { running: boolean };

/** How a run or a planner's session was billed: `api` names the API, null for every other kind. */
export type Billed = { billed_as: 'subscription' | 'api' | 'local' | 'not_recorded'; api: string | null };
/** What a run ran on: its model's maker, `unknown` when the model's name tells none and null with no model recorded, and how it was billed. */
export type RanOn = { maker: string | null } & Billed;
/** What a run ran on, and whether its model is clearly not the one requested. */
export type RunRanOn = RanOn & { ran_another_model: boolean };

/** A planner's session behind a piece of work, named as it is now, with its host's own ids of the sessions that did the work: more than one when a clear came between. */
export type WorkPlanner = NamedSession & { host_session_ids: string[] };

/** GET /api/live: a run with no end; `stalled_at` is when the engine's stale rule would hold it if the record gains nothing more on it. */
export type LiveRun = RunRanOn & {
  id: string;
  session_id: string | null;
  role: string;
  host: string | null;
  model: string | null;
  requested_model: string | null;
  effort: string | null;
  task_id: string | null;
  task_title: string | null;
  issue_id: string | null;
  issue_title: string | null;
  started_at: string;
  stalled: boolean;
  stalled_at: string | null;
  last_event_at: string;
  /** The session of a planner's own run; null for any other role's. */
  author_session: NamedSession | null;
  /** What a review of a whole feature branch judges; any other run has none. */
  delivery?: WorkDelivery;
};
export type LiveSession = NamedSession & { ran_on: RanOn | null; id: string; role: string; repos: string[]; launch_folder: string | null; started_at: string; ended_at: string | null; last_event_at: string; live: boolean; live_by: 'connection' | 'recent_event' | null };
export type LiveTask = {
  id: string;
  title: string;
  state: string;
  issue_id: string;
  issue_title: string;
  pull_request: BoundPullRequest | null;
  repo: string | null;
  run_id: string | null;
  run_role: string | null;
  run_host: string | null;
  /** What the latest run ran on; null with no run. */
  run_ran_on: RanOn | null;
  /** The session of a latest run that is a planner's own. */
  run_session: NamedSession | null;
  run_outcome: string | null;
  run_ended_at: string | null;
};
export interface LiveWork {
  project: string;
  frozen: { reason: string; at: string } | null;
  /** The tasks bound to no pull request, the abandoned left out. */
  tasks_in_no_pull_request: number;
  sessions: LiveSession[];
  runs: LiveRun[];
  tasks: LiveTask[];
  last_run_at: string | null;
}

/** How one issue links to another: the other is its parent, blocks it, or is the issue it duplicates. */
export type IssueLinkKind = 'parent' | 'blocked_by' | 'duplicate_of';

/** The issue at the other end of a live link; `stage` is what a blocked_by link blocks, null when not recorded. */
export interface LinkedIssue {
  kind: IssueLinkKind;
  stage: string | null;
  id: string;
  title: string;
  state: string;
  updated_at: string;
}

/** A pull request of an issue; `checks` is the remote's own word for its checks, null when not recorded. */
export interface IssuePullRequest {
  id: string;
  url: string;
  title: string | null;
  state: string;
  draft: boolean;
  checks: string | null;
}

/** A field's value; an issue's state goes with its status, under the field `state`. */
export type PendingValue = string | string[] | { state?: string; status?: string | null } | null;

/** One edit of a text on GitHub: the login, null for an account GitHub no longer names, when, and whether it is the user's own. */
export interface TextEditor {
  login: string | null;
  at: string;
  yours: boolean;
}

/** An edit somebody else made on GitHub of a text of the user's: `open` waits for their answer, `kept` is answered and not on GitHub yet, and `checking`, only in a refused answer, waits until GitHub said who edited it. */
export interface ShownRemoteEdit {
  id: string;
  target: { kind: 'issue' | 'comment' | 'note' | 'decision'; id: string };
  field: 'title' | 'body';
  mine: string;
  theirs: string;
  /** Newest first; empty where GitHub does not say. */
  editors: readonly TextEditor[];
  /** Whether `editors` are all there were. */
  sure: boolean;
  /** Stands for `theirs` in an answer. */
  token: string;
  state: 'open' | 'kept' | 'checking';
  /** Why the user's text, once kept, stays in tmb alone; null where a sync puts it back on GitHub. */
  why: string | null;
  /** Said where the user's own edit is the newest. */
  note?: string;
}

/** One of GET /api/remote-edits: an edited issue title that waits for the user, with its issue. */
export interface EditedTitle {
  on: { id: string; url: string | null; repo: string | null };
  edit: ShownRemoteEdit;
}

export interface RemoteEditAnswer {
  id: string;
  token: string;
  keep: 'mine' | 'remote';
}

/** What came of one answer; a refused one has `why`, and the edit as it stands unless it is settled. */
export interface AnsweredRemoteEdit {
  id: string;
  result: 'taken' | 'kept' | 'refused';
  why?: string;
  edit?: ShownRemoteEdit;
}

/** An edit by somebody else that ticked required outcomes nobody confirmed; `tickedBy` is null where GitHub does not say. */
export interface ShownTicks {
  id: string;
  outcomes: { outcome: string; tickedBy: TextEditor | null }[];
}

export interface ConfirmedTicks {
  id: string;
  result: 'confirmed' | 'refused';
  why?: string;
}

/** One field's change that waits for GitHub, or, in `conflict`, for the user: the value asked for, why it waits, and GitHub's value when it is in conflict with one. */
export interface PendingChange {
  id: string;
  field: string;
  value: PendingValue;
  base?: PendingValue;
  state: 'waiting' | 'conflict';
  why?: string;
  askedAt: string;
  theirs?: PendingValue;
  theirsChangedAt?: string;
  theirsChangedBy?: string | null;
  /** Who edited `theirs`, newest first, where GitHub was asked; `theirsSure` says whether that is everyone. */
  theirsEditors?: readonly TextEditor[];
  theirsSure?: boolean;
  /** Replaces GitHub's value when sent back as `replace_remote`. */
  token?: string;
  /** The answer to a send of it never came, so GitHub may already hold it. */
  inDoubt?: true;
}

/** One field of a refused edit that would replace a value on GitHub the person was not shown; `token` replaces `theirs` when sent back as `replace_remote`. One with a value saved here, on a local issue or in the user's own waiting edit, has none: its `theirs` goes back as the `base` of `mine`. */
export interface FieldConflict {
  field: string;
  mine: PendingValue;
  theirs: PendingValue;
  changedAt?: string;
  changedBy?: string | null;
  token?: string;
  /** Who edited `theirs`, newest first, where GitHub was asked; `sure` says whether that is everyone. */
  editors?: readonly TextEditor[];
  sure?: boolean;
}

/** The top-level parent issue: why the issues below it are done. */
export interface Intent {
  id: string;
  title: string;
  state: string;
}

export interface IssueDetail {
  issue: Row;
  /** The repo's path in the project, `.` for the project folder; null when the issue names none. */
  repo: string | null;
  /** `links` are the issue's own; `linked` are those other issues hold to it, such as a sub-issue's parent link. */
  relationships: { links: LinkedIssue[]; linked: LinkedIssue[] };
  /** Null for an issue that has none or is itself one. */
  intent: Intent | null;
  pull_requests: IssuePullRequest[];
  comments: Row[];
  decision_in_force: string | null;
  /** Its tasks grouped by the pull request each is bound to, oldest pull request first; a last group, `pull_request` null, holds those bound to none. */
  task_groups: TaskGroup[];
  tasks_usage: TasksUsage;
  milestones: string[];
  /** The user's changes GitHub did not take yet; the issue shows GitHub's value until it does. */
  pending: PendingChange[];
  /** The edits somebody else made on GitHub of its texts, those left out that a change in `pending` waits on. */
  remote_edits: ShownRemoteEdit[];
  ticks_to_confirm: ShownTicks[];
  /** The sidebar's fields the engine refuses to change here, as the issue is mirrored; none for a local issue. */
  changed_on_remote: string[];
}

/** GET /api/pull-requests/:id: a pull request as the Pull Requests list reads it with its stored commit count, its failed checks, the issues it closes and its task or its feature branch's tasks. */
export interface PullRequestDetail {
  pull_request: Row;
  failed_checks: FailedRemoteCheck[];
  /** `issue` is null when the record holds no issue of that number. */
  issues: Array<{ number: number; url: string; issue: TitledState | null }>;
  /** The tasks bound to it: each task is bound to at most one pull request. */
  tasks: PullRequestTask[];
  tasks_usage: TasksUsage;
  /** One entry for each issue it closes that the record holds and each issue of its tasks. */
  issue_tasks: IssueTaskShare[];
  /** The edits somebody else made on GitHub of the user's comments on it. */
  remote_edits: ShownRemoteEdit[];
}

/** A pull request as the tasks bound to it name it; `number` is null when its url ends in none. */
export interface BoundPullRequest {
  id: string;
  number: number | null;
  title: string | null;
  state: string;
  url: string;
  draft: boolean;
  merged: boolean;
  opened_at: string;
  merged_at: string | null;
}

/** How an issue's tasks, the abandoned left out, are shared out: `here` in this pull request, the rest in `elsewhere`, oldest pull request first, or in none yet. */
export interface IssueTaskShare {
  issue: TitledState;
  here: number;
  total: number;
  elsewhere: Array<BoundPullRequest & { tasks: number }>;
  in_no_pull_request: number;
}

/** An issue's tasks bound to one pull request that cites it, oldest first; none when it only closes the issue. */
export interface TaskGroup {
  pull_request: BoundPullRequest | null;
  /** Whether that pull request closes the issue; one that does not only references it. */
  closes_issue: boolean;
  tasks: PullRequestTask[];
}

/** What the runs behind several tasks used together, each run counted once however many of the tasks it served. */
export type TasksUsage = Pick<PullRequestTask, 'tokens' | 'amount'>;

/** A task as a pull request's page draws it: its state, its agent facts and the issue it serves. A fact the record lacks is null. */
export interface PullRequestTask extends TitledState, RunRanOn {
  kind: string | null;
  intent: string | null;
  commit_sha: string | null;
  agent_runs: number;
  tokens: TaskTokenTotal;
  amount: TaskAmountTotal;
  closed_at: string | null;
  /** Its newest worker run's, as are its maker and API. */
  model: string | null;
  requested_model: string | null;
  /** How long its ended worker runs took together. */
  work_ms: number | null;
  /** Null when the record holds no issue for it. */
  issue: TitledState | null;
}

/** An issue or a task by its title and state. */
export interface TitledState {
  id: string;
  title: string;
  state: string;
}

/** GET /api/milestones: a milestone with its issues counted; `due_on` is a day as YYYY-MM-DD, `repo` is null for one of the project folder, and a mirrored one names its `remote`, such as github.com/owner/name. */
export interface Milestone {
  id: string;
  title: string;
  description: string;
  due_on: string | null;
  state: 'open' | 'closed';
  updated_at: string;
  repo: string | null;
  mirrored: boolean;
  remote: string | null;
  open_issues: number;
  closed_issues: number;
}

/** GET /api/milestones/:id: the milestone, and its issues as the Issues list reads them, open ones first. */
export interface MilestoneDetail {
  milestone: Milestone;
  issues: Row[];
}

/** One command of a check run, as the engine records it. */
export interface CheckCommand {
  command: string;
  status: 'passed' | 'failed' | 'not_run';
  exitCode: number | null;
  startedAt: string | null;
  endedAt: string | null;
  outputTail: string;
  reason?: string;
}

/** One thing a review found; a review fails on a blocking one. */
export interface ReviewFinding {
  text: string;
  blocking: boolean;
  /** Only in a panel reviewer's answer: what it says of another host's finding. */
  answers?: { review: string; note: string };
}

/** A review, or a panel reviewer's report or answer, whose `verdict` is `panel`, with the reviewer's run that wrote it; `shared_with` is how many tasks a branch review covered, null for a review of the task itself. */
export type TaskReview = Row & { findings: ReviewFinding[]; run: Row | null; shared_with: number | null };

/** A run's measured tokens: each kind its record holds, and their sum. */
export interface TokenUsage {
  total: number;
  kinds: Array<{ kind: string; tokens: number }>;
}

/** The tokens of a task's runs, the reviews of its feature branch included: null when none was measured, `notMeasured` of the `runs` left out. */
export interface TaskTokenTotal {
  total: number | null;
  runs: number;
  notMeasured: number;
}

/** What one currency's amounts add up to; `low` and `high` differ when more than one price may apply. */
export interface AmountTotal {
  currency: string;
  low: number;
  high: number;
}

/** Where a figure of tmb's own comes from, as the engine names it. */
export type AmountSource = 'computed' | 'estimate';

/** A run's stored amount: no `totals` and no `source` when nothing was priced, `partial` when only some of its tokens were. `billing` is null when not known, and `vendorReported` is the vendor's own figure, in no total. Days and reasons are in words, prices per million tokens. */
export interface ShownAmount {
  totals: AmountTotal[];
  partial: boolean;
  source: AmountSource | null;
  billing: 'subscription' | 'api' | 'local' | 'custom_endpoint' | null;
  vendorReported: { amount: number; currency: string } | null;
  prices: Array<{ model: string; kind: string; conditions: string; amount: number; currency: string; validFrom: string }>;
  gaps: Array<{ day: string | null; reason: string }>;
}

/** GET /api/run-totals: how many rows each list of Runs & Gates has before its limit cuts it. */
export interface RunTotals {
  runs: number;
  sessions: number;
  days: number;
  checks: number;
  failedChecks: number;
  gateDecisions: number;
}

/** The amount of a task's runs, the reviews of its feature branch included: `priced` of the `runs` have one, and `estimates` of those are estimates. */
export interface TaskAmountTotal {
  totals: AmountTotal[];
  partial: boolean;
  runs: number;
  priced: number;
  estimates: number;
}

/** What a usage figure's amount adds up to and covers: a total per currency, over the `priced` of its `runs` and the `pricedSessions` of its main `sessions`; what has no price is in no total. `partial` when something priced leaves tokens out. */
export interface UsageAmount extends TaskAmountTotal {
  sessions: number;
  pricedSessions: number;
  estimatedSessions: number;
}

/** A statistic of an amount, over the priced rows in one currency, null when they are in several, and what it covers. */
export type WithTally<S> = S & { tally: UsageAmount };

export interface LinkedTask {
  id: string;
  title: string;
  /** Left out by an answer older than the field. */
  state?: string;
}

/** An ending as the filters and the counts tell it apart: `gone` is that of a check that no longer runs on its base branch. */
export type ShownEnding = FailedRemoteCheck['ending'] | 'gone';

/** A failed attempt of a check on the remote, on a pull request, a merge queue or a base branch; `ending` is null while how it ended is not known. */
export interface FailedRemoteCheck {
  id: string;
  name: string;
  url: string | null;
  ran_on: 'pull_request' | 'merge_queue' | 'base_branch';
  /** The base branch it ran on, or that its merge queue merges into; null for one on a pull request. */
  branch: string | null;
  /** The pull request it ran on; both null for one on a base branch or a merge queue. */
  pull_request_id: string | null;
  pull_request_url: string | null;
  /** The pull request it ran on, or those tied to it, the last merged first. */
  pull_requests: Array<{ id: string; url: string; head_commit: string | null }>;
  /** The commit it ran on. */
  head_commit: string;
  /** That commit's page on the remote; null for one on a pull request. */
  commit_url: string | null;
  /** The remote's word for its result, such as `failure` or `timed_out`. */
  conclusion: string;
  ended_at: string | null;
  recorded_at: string;
  ending: 'fixed' | 'rerun' | 'merged_red' | 'closed' | 'open' | null;
  /** Our own review had passed the failing commit, or that of a pull request tied to it, before the check failed. */
  escaped_review: boolean;
  /** The pull requests whose commit such a review had passed, and when. */
  passed_reviews: Array<{ pull_request_id: string; at: string }>;
  /** The tasks it may come from: candidates, never the cause. */
  may_come_from: LinkedTask[];
  /** The tasks started or reopened to fix it. */
  fixed_by: LinkedTask[];
}

/**
 * A session as the pages name it: by the name its host shows, else by its address, else by its host alone.
 * `told_by` is what tells it from the project's other sessions: its name alone, or beside it its app, which is its host, its address, or both.
 * One with no address is told by `started_at` in its place, to the `second` when another with none started in the same minute. `billed_as` and `api` say how it is billed.
 */
export type NamedSession = { address: string | null; host: string; name: string | null; started_at: string; told_by: 'name' | 'app' | 'address' | 'app_and_address' | 'second' | 'app_and_second' } & Billed;
/** Who wrote a message or acted on it: a session, or the user, for whom all that names a session is null. */
export type MessageParty = (NamedSession & { is_user?: undefined }) | ({ is_user: true } & Record<keyof NamedSession, null>);
/** The issue or the pull request an outside change was made to. */
export type ChangedItem = { kind: 'issue' | 'pull_request'; id: string; title: string };
/**
 * What a claimed failed check that ran on no pull request of its own is about: the base branch, with the page of the check that failed there, null
 * for a pass or where the remote gives none; or the pull requests of the merge queue's commit, the first few, with how many `more` there are.
 */
export type CheckedBranch = { kind: 'base_branch'; title: string; url: string | null } | { kind: 'merge_queue'; pull_requests: ChangedItem[]; more: number };

export type MessageThread = {
  id: string;
  /** The first line of its first message, as Markdown, or the change it claims as a sentence. */
  title: string;
  kind: 'notice' | 'request';
  state: 'active' | 'lifted' | 'submitted' | 'working' | 'completed' | 'canceled' | 'failed' | 'rejected';
  holder: NamedSession | null;
  /** Whether it is claimed by a session that is no longer open. */
  holder_gone: boolean;
  sender: MessageParty;
  /** Null for every session. */
  to: NamedSession | null;
  /** Whether it is the claim of a change on the remote, which was sent to no session. */
  about_change: boolean;
  /** Every session that wrote in it or claimed it, the sender first; the user is none. */
  sessions: NamedSession[];
  issue: { id: string; title: string } | null;
  changed_at: string;
};

/** A message of the user's to every session: how many of the sessions it went to have read it. Once it has ended, it is held to have gone to its readers alone. */
export type UserThread = MessageThread & { readers: { read: number; of: number } };

/** What a session did to a message after it was sent; `taken_over` is a claim of what a session that is gone held. */
export type MessageEventKind = 'claimed' | 'taken_over' | 'handed_over' | 'withdrawn' | 'declined' | 'given_up' | 'done' | 'lifted';
/** `place` orders the thread's messages and events together, by when each was recorded. */
export type MessageEvent = { place: number; kind: MessageEventKind; at: string; by: MessageParty; to: NamedSession | null; why: string | null };

/** `hears_at` is how it will hear of the message: tmb wakes it, or its host tells it at its next turn, or only at its start or when it lists its messages. Null unless that is an active notice or a request nobody has claimed. */
export type UnreadSession = NamedSession & { hears_at: 'woken' | 'turn' | 'start' | null };

export type ReadSession = NamedSession & { read_at: string };

export type ThreadMessage = {
  id: string;
  place: number;
  /** With the model it used by then, where the record tells. */
  sender: MessageParty;
  at: string;
  /** Its Markdown; for a claimed change, who did what as plain text, which the title of what it was done to ends. */
  text: string;
  /** What a request that claims an outside change is about; null for a message with a text of its own, and for a change the record lacks. */
  changed: ChangedItem | CheckedBranch | null;
  /** The sessions it went to, but for its sender, who is told only of what others do with it. */
  read_by: ReadSession[];
  unread_by: UnreadSession[];
  events: MessageEvent[];
};

/** GET /api/messages/:id. */
export type MessageThreadDetail = {
  thread: MessageThread;
  messages: ThreadMessage[];
  /** Of a message of the user's, the newest active one the user sent after it. */
  newer_active: { id: string; text: string } | null;
};

/** How many threads the search leaves hold these values, for the menus to count; `sessions` has the value the session filter takes for each session in them. */
export type OfferedThreads = Pick<MessageThread, 'kind' | 'state'> & { sessions: string[]; count: number };

/**
 * GET /api/messages: `rows` and `matching` are the threads between sessions, a page at a time, and `total` counts these and the user's
 * messages before the search and the menus' filters. The first page alone has `from_user`, every message of the user's that the filters keep,
 * the active ones first, then the newest, and what the menus offer: `offered`, and in `sessions` each session it names. With an issue,
 * whose page has none of these, they are empty, and only the threads about it are read and counted.
 */
export type MessageThreads = { rows: MessageThread[]; from_user: UserThread[]; matching: number; total: number; offered: OfferedThreads[]; sessions: NamedSession[] };

/** GET /api/gate-decisions: one page of the gate's decisions, searched and sorted over the whole record; `matching` counts those the search keeps, over every page. */
export interface GateDecisionPage {
  rows: Row[];
  matching: number;
}

/** GET /api/run-list: one page of the agent runs, check runs and failed remote checks the filters keep, sorted over the whole record. */
export interface RunListPage {
  rows: Array<{ kind: 'run' | 'check'; row: Row } | { kind: 'remote_check'; row: FailedRemoteCheck }>;
  /** How many rows the filters keep, over every page. */
  matching: number;
  /** What the menus count: how many of the rows the search and the Model menu leave hold these values together. */
  offered: Array<{ kind: string; role: string | null; status: string; ending: string | null; host: string | null; billings: string[]; intents: Intent[]; count: number }>;
  /** Every intent of the record, for the filter to name. */
  intents: Intent[];
}

export interface TaskDetail {
  task: Row;
  check_runs: Array<Row & { commands: CheckCommand[] }>;
  runs: Row[];
  /** The reviews of the task, and those of its feature branch made after the task's first run started. */
  reviews: TaskReview[];
  /** The failed remote checks that may come from the task. */
  failed_checks: FailedRemoteCheck[];
  /** The failed remote checks it was started or reopened to fix. */
  fixes: FailedRemoteCheck[];
}

/** One value an Insights filter offers, null for runs that name none, and how many of the period's runs and main sessions hold it under the other filters. */
export interface InsightFilterOption {
  value: string | null;
  runs: number;
  sessions: number;
}

/**
 * GET /api/insights/filters: per filter, the values the period's runs and main sessions hold, most held first.
 * Family, model, model ID and effort hold only what the choices before them leave, so a chosen value missing from its own list is one they exclude.
 */
export interface InsightFilterOptions {
  role: InsightFilterOption[];
  vendor: InsightFilterOption[];
  family: InsightFilterOption[];
  model: InsightFilterOption[];
  model_id: InsightFilterOption[];
  effort: InsightFilterOption[];
  /** By kind: "Subscription", "API", "Local" or "Not recorded". */
  billing: InsightFilterOption[];
  /** By issue id, every intent of the repo's issues, those with no run included. */
  intent: InsightFilterOption[];
  /** Every intent of the record, for the filter to name. */
  intents: Intent[];
  /** What the period's charts over time draw a column for when none is chosen. */
  granularity: Granularity;
}

/** One histogram bucket: the values from `from` up to `to`, the last bucket including `to`. */
export interface HistogramBucket {
  from: number;
  to: number;
  count: number;
}

/** A measure's spread over the rows that have it, with nearest-rank p50 and p95, the p95 null on too few rows for one; notMeasured rows lack it and are in no bucket. */
export interface Spread {
  count: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
  buckets: HistogramBucket[];
  notMeasured: number;
}

/** What a chart over time draws one column for. */
export type Granularity = 'week' | 'day' | 'hour';

/** What one column covers, both ends inclusive: days as YYYY-MM-DD, or one hour of a day as YYYY-MM-DDTHH; `partial` marks a week the period's edge cut short. */
export interface TimeBucket {
  from: string;
  to: string;
  partial: boolean;
}

/** What each Insights read says of its figures: below `minSample` rows, a figure is one of few. */
export interface Sampled {
  minSample: number;
}

/** A read over time, with the granularity its buckets have. */
export interface Timed extends Sampled {
  granularity: Granularity;
}

/** What a value rests on, in words: for one, for many, and for too few of them. */
export interface BasisWords {
  one: string;
  many: string;
  few: string;
}

/** One model's tokens. */
export interface ModelTokens {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** What token figures rest on: the runs measured and not, and the main sessions measured and not. */
export interface TokenCounts {
  runs: number;
  notMeasured: number;
  sessions: number;
  sessionsNotMeasured: number;
}

/** Why token figures leave main sessions out: a repo, an effort or an intent is chosen, and a session has none of them. */
export type SessionsLeftOut = 'repo' | 'effort' | 'intent';

/** What a read with token figures says of main sessions; empty when they are counted. */
export interface WithSessions {
  sessionsLeftOut: SessionsLeftOut[];
}

/** One role's output tokens and their part of every role's, null of nothing, over its measured runs and main sessions; its slot is its place among every role the record holds. */
export interface RoleTokens {
  role: string;
  slot: number;
  runs: number;
  sessions: number;
  outputTokens: number;
  share: number | null;
  amount: UsageAmount;
  amountShare: number | null;
}

/** GET /api/insights/tokens: each day or week of the period, oldest first, with its tokens per model over the measured runs that used it, and per role and model over the measured main sessions that did; the others are only counted; `roles` are each role's output tokens, most first, in a bucket and over the whole period. A series' slot is its place among every series the record holds. */
export interface InsightTokens extends Timed, WithSessions, TokenCounts {
  amount: UsageAmount;
  buckets: Array<TimeBucket & TokenCounts & { amount: UsageAmount; models: Array<ModelTokens & { runs: number; slot: number; amount: UsageAmount }>; mainModels: Array<ModelTokens & { role: string; sessions: number; slot: number; amount: UsageAmount }>; roles: RoleTokens[]; toolUses: ToolUses }>;
  roles: RoleTokens[];
}

/** The tool calls of a bucket's runs, over those whose calls were counted; a main session's are never recorded. */
export interface ToolUses {
  calls: number;
  runs: number;
  notMeasured: number;
}

/** A token measure's spread over runs and main sessions together; `sessions` of its `count` and `sessionsNotMeasured` of its `notMeasured` are sessions. */
export interface TokenSpread extends Spread {
  sessions: number;
  sessionsNotMeasured: number;
}

/** One ended run above the far fence, to name and link to. */
export interface TimedRun {
  runId: string;
  taskId: string | null;
  taskTitle: string | null;
  startedAt: string;
  durationMs: number;
}

/** A role's run durations: the median and p90 over every ended run, the p90 null on too few for one, the buckets over those up to `fence`, the upper far fence, and the runs above it, the longest named. */
export interface DurationSpread {
  count: number;
  p50: number | null;
  p90: number | null;
  fence: number | null;
  buckets: HistogramBucket[];
  outliers: TimedRun[];
  outlierCount: number;
  notMeasured: number;
}

/** GET /api/insights/time: per role, the spread of each measure, only the token measures counting main sessions; notMeasured counts runs lacking any of them. */
export interface InsightTime extends Sampled, WithSessions {
  amount: UsageAmount;
  roles: Array<{ role: string; runs: number; sessions: number; durationMs: DurationSpread; toolCalls: Spread; outputTokens: TokenSpread; amount: WithTally<TokenSpread>; cacheHitShare: TokenSpread }>;
  notMeasured: number;
}

/** A pull request or task the period's reviews judged: reviews until its first pass, all of them when none passed. `url` is a pull request's. */
export interface ReviewedThing {
  kind: 'pull_request' | 'task';
  id: string;
  name: string;
  url: string | null;
  attempts: number;
  passed: boolean;
}

/** The first rows of a ranked list, and how many are past it. */
export interface Listed<T> {
  rows: T[];
  more: number;
}

/** One stopped run, to name and link to; its duration is null with no end, its cause when none was recorded. */
export interface StoppedRun {
  runId: string;
  taskId: string | null;
  taskTitle: string | null;
  role: string;
  model: string | null;
  /** The model its start asked for; all that is known until `model` is reported. */
  requestedModel: string | null;
  /** Whether `model` is clearly not the one requested. */
  ranAnotherModel: boolean;
  startedAt: string;
  durationMs: number | null;
  stopCause: string | null;
}

/** One refused gate decision, with its reason's first line and the task of the run it stopped, null when it names none. */
export interface GateRefusal {
  id: string;
  gate: string;
  reason: string;
  by: string | null;
  /** The app of the agent it stopped, and the session when that was a planner. */
  by_host: string | null;
  by_session: NamedSession | null;
  /** What the stopped agent ran on, when it is no planner. */
  by_ran_on: RanOn | null;
  task: LinkedTask | null;
  at: string;
}

/** A pull request our own review had passed when a remote check failed on it, named by its title, with those checks. */
export interface EscapedPullRequest {
  id: string;
  url: string;
  name: string;
  verdict: 'pass';
  reviewedAt: string;
  checks: Array<{ id: string; name: string; url: string | null }>;
}

export interface ExpensiveTask {
  id: string;
  title: string;
  outputTokens: number;
  runs: number;
  notMeasured: number;
  amount: UsageAmount;
}

/** GET /api/insights/quality. A rate is null when there was nothing to rate. */
export interface InsightQuality extends Sampled {
  /** The period's tasks by how their first check run ended. */
  firstChecks: { tasks: number; passed: number; failedWork: number; failedSetup: number; notMeasured: number };
  /** Check commands, most failures first, `failRate` of each one's runs failed; `notRun` were skipped or could not start. */
  failingChecks: { commands: Listed<{ command: string; runs: number; failed: number; failRate: number }>; runs: number; failed: number; notRun: number };
  /** Tasks by the output tokens of their measured runs, and by the amount of their priced ones, most first; `notMeasured` and `withoutTask` count runs. */
  expensiveTasks: { amount: UsageAmount; tasks: Listed<ExpensiveTask>; byAmount: Listed<ExpensiveTask>; measuredTasks: number; notMeasured: number; withoutTask: number };
  /** Stopped runs, newest first, of the `ended` ones. */
  stoppedRuns: { runs: Listed<StoppedRun>; stopped: number; ended: number; notMeasured: number };
  /** Refusals, newest first; `withoutRepo` are left out of a read of one repo. */
  gateRefusals: { refusals: Listed<GateRefusal>; refused: number; decisions: number; notMeasured: number; withoutRepo: number };
  firstPassRate: number | null;
  reviewed: number;
  passedFirst: number;
  checkPassRate: number | null;
  checkRuns: number;
  checksPassed: number;
  verdicts: { pass: number; fail: number };
  attempts: ReviewedThing[];
  /** The period's reviews of work in no pull request yet, in none of the figures by pull request. */
  notInPullRequest: number;
  notMeasured: number;
  /** The 95% intervals of the rates above, null where there was nothing to rate. */
  intervals: { firstChecks: Interval | null; firstPass: Interval | null; checkPass: Interval | null; reviewsPassed: Interval | null };
  /** How the period's tasks and pull requests held up over their whole life, a pull request being reopened when a task of it went back to work, and why tasks went back to work in the period, `tasksReopened` of them. */
  rework: { tasks: ReworkRates; pullRequests: ReworkRates; notInPullRequest: number; causes: Array<{ cause: string; count: number }>; tasksReopened: number };
  /** The remote checks that failed in the period, `passedReview` of them after our own review had passed the commit, by how they ended, most first. How many checks ran is not recorded. `pullRequestReviews.failed` are, of the reviews of `pullRequests` pull requests that passed in the period, those with a failed remote check on the commit they reviewed, on `pullRequestsFailed` of them; `failedAfter` and `pullRequestsFailedAfter` count only a check that failed after our review had passed, and `notInPullRequest` passed reviews of work in no pull request yet are in none of these. `tasks.failedAfter` are, of the tasks covered by a review that passed in the period, those that then had a failed remote check that may come from them or were reopened for one; `reviewedAlone` of its total passed a review of their own and `reviewedTogether` only one of the whole change they are part of. `tasks.withoutReview` finished in the period with no passing review that covers them and are in none of these. */
  remoteFailures: { pullRequestReviews: { failed: RecordedRate; pullRequests: number; pullRequestsFailed: number; failedAfter: RecordedRate; pullRequestsFailedAfter: number; notInPullRequest: number }; passedReview: ReworkRate; escapes: EscapedPullRequest[]; endings: Array<{ ending: ShownEnding; failed: number; passedReview: number }>; tasks: { failedAfter: RecordedRate; reviewedAlone: number; reviewedTogether: number; withoutReview: number } };
  /** Each task's runs in the period and their output tokens, most first; `notMeasured` tasks have a run whose tokens were not measured. */
  taskRuns: { amount: UsageAmount; tasks: TaskRunsRow[]; notMeasured: number };
  /** Tasks with more than one worker run in the period, most runs first: `rerun` of the `withRuns` tasks with any. */
  rerunTasks: { tasks: Listed<{ id: string; title: string; runs: number }>; rerun: number; withRuns: number };
  /** Blocking findings of the failed reviews of a pull request, `failed` of `reviews`, by the area labels of the issues of its tasks, most first, null for none; one in several areas counts under each. `notInPullRequest` reviews of work in no pull request yet are in no other count. */
  reviewFailures: { notInPullRequest: number; reviews: number; failed: number; findings: number; areas: Array<{ area: string | null; findings: number; reviews: number }>; severalAreas: number; withoutBlocking: number };
}

/** The ends of a 95% confidence interval. */
export interface Interval {
  low: number;
  high: number;
}

/** `count` of `total` tasks, pull requests, reviews or failed checks. */
export interface ReworkRate {
  count: number;
  total: number;
  interval: Interval | null;
}

/** A rate whose `count` is null when the record holds nothing of the kind it counts, so none was measured. */
export type RecordedRate = Omit<ReworkRate, 'count'> & { count: number | null };

/** Which passed the first time, and were reopened later. */
export type ReworkRates = { passedFirst: ReworkRate; reopened: RecordedRate };

export type TaskOutcome = 'passed_first' | 'reworked' | 'not_checked';

export interface TaskRunsRow {
  id: string;
  title: string;
  runs: number;
  outputTokens: number;
  outcome: TaskOutcome;
  amount: UsageAmount;
}

/** One thing that waits on the user. `atLeast` when the record learned of the wait after it began. */
export interface WaitingItem {
  kind: 'work' | 'task' | 'issue' | 'pull_request';
  id: string;
  name: string;
  since: string;
  waitedMs: number;
  atLeast: boolean;
}

/** What waits of one kind, oldest first, and how many in all. */
export type WaitingGroup<T = WaitingItem> = Listed<T> & { count: number };

/** An open pull request; `reviewed` when its head commit passed review, which its wait then counts from. */
export type WaitingPullRequest = WaitingItem & { url: string; reviewed: boolean };

/** Work that passed review and is in no pull request yet, by the issues its tasks serve. */
export type WaitingWork = WaitingItem & Pick<WorkDelivery, 'issues'>;

/** A median time with its 95% interval, null where too little tells one, and how many it rests on. */
export interface MedianTime {
  medianMs: number | null;
  measured: number;
  interval: Interval | null;
}

/** GET /api/insights/flow. A time or count is null where the record does not hold it. */
export interface InsightFlow extends Timed {
  /** The period's pull requests, longest from first task to opening first; `mergeNotRecorded` were merged at a time the record does not hold, and `notInPullRequest` tasks started in the period are in none yet. */
  leadTime: {
    notInPullRequest: number;
    pullRequests: Listed<{ id: string; name: string; url: string; leadMs: number | null; mergeMs: number | null; merged: boolean }>;
    count: number;
    lead: MedianTime;
    merge: MedianTime;
    notMeasured: number;
    mergeNotRecorded: number;
  };
  /** What waits now, whatever the period and the filters. */
  waiting: { pullRequests: WaitingGroup<WaitingPullRequest>; tasks: WaitingGroup; work: WaitingGroup<WaitingWork>; issues: WaitingGroup; notMeasured: number };
  /** Issues opened and closed, and open at each bucket's end; null in a bucket before the record held issues. `issues` were opened or closed at least once in the period. `milestones` hold the same counts by the milestone each issue holds today, in a fixed order, the issues of none last with no title. */
  backlog: { buckets: Array<TimeBucket & { opened: number | null; closed: number | null; open: number | null }>; milestones: Array<{ id: string | null; title: string | null; repo: string | null; slot: number; opened: Array<number | null>; closed: Array<number | null>; open: Array<number | null>; issues: number; notMeasured: number }>; issues: number; notMeasured: number };
  /** Output tokens per issue closed in the period, and the amount per issue: `notMeasured` issues have runs and none measured, or none priced, `withoutRuns` have none. Each bucket holds both measures of its issues' runs. */
  issueTokens: Omit<Spread, 'buckets'> & {
    buckets: Array<HistogramBucket & { amount: UsageAmount }>;
    withoutRuns: number;
    runsNotMeasured: number;
    amount: WithTally<Omit<Spread, 'buckets'> & { buckets: Array<HistogramBucket & { outputTokens: number; amount: UsageAmount }>; runsNotPriced: number }>;
  };
  /** The open issues now by status, null for none, each at its slot in the order work moves; where the record holds no statuses, every issue as open or closed. */
  statusToday: { held: true; statuses: Array<{ status: string | null; slot: number; count: number }> } | { held: false; open: number; closed: number };
  /** The scope and closed issues at each bucket's end of the chosen milestone, over the issues it holds today, null before the record held issues; and every milestone to choose from. `notMeasured` issues were recorded as closed already. */
  burnUp: {
    milestones: Array<{ id: string; title: string; repo: string | null; state: string; open: number; closed: number }>;
    chosen: string | null;
    buckets: Array<TimeBucket & { total: number | null; closed: number | null }>;
    notMeasured: number;
  };
  /** Issues closed on each day of the period, null before the record held issues; `steps` holds the most each strength stands for. */
  closes: { steps: number[]; days: Array<{ day: string; closed: number | null; step: number | null }> };
  /** Runs by the weekday, Monday 0, and the block of `block` hours they started in. */
  hours: { block: number; steps: number[]; cells: Array<{ weekday: number; block: number; runs: number; step: number | null }> };
}

/** One headline measure: its value for the period, over time, and against Period 1; `series` is null for one known only as of now, `baseline` and `change` when no Period 1 was asked for; `later` is its value in Periods 3 and on, each with its change from Period 1. */
export interface SummaryValue {
  key: 'firstCheckRate' | 'reopenRate' | 'closedTasks' | 'medianLeadMs' | 'tokensPerClosedIssue' | 'outputTokensPerRun' | 'waitingOnHuman';
  name: string;
  unit: MeasureUnit;
  better: 'higher' | 'lower' | 'none';
  basis: BasisWords;
  period: IntervalValue;
  series: Array<TimeBucket & { value: number | null; basis: number }> | null;
  notMeasured: number;
  baseline: IntervalValue | null;
  change: MeasureChange | null;
  later: Array<IntervalValue & { change: MeasureChange }>;
  /** What a token measure is called, and rests on, as an amount. */
  inAmount?: { name: string; basis: BasisWords };
  /** The same measure as an amount, null for one that is not of tokens. */
  amount: SummaryAmount | null;
}

/** A token measure as an amount, as SummaryValue gives the tokens; `notMeasured` rows have no price. */
export interface SummaryAmount {
  period: WithTally<IntervalValue>;
  series: Array<WithTally<TimeBucket & { value: number | null; basis: number }>>;
  notMeasured: number;
  baseline: WithTally<IntervalValue> | null;
  change: MeasureChange | null;
  later: Array<WithTally<IntervalValue> & { change: MeasureChange }>;
}

/** GET /api/insights/summary: the headline measures, and the days of Period 1 and of Periods 3 and on when they were asked for. */
export interface InsightSummary extends Timed {
  measures: SummaryValue[];
  baseline: { from: string; to: string } | null;
  later: Array<{ from: string; to: string }>;
}

/** A task that ended in a period: when, and over its runs the filters keep, the tokens of each kind and the tool calls; `tokens` is null when none of them was measured, `toolCalls` when none was counted. */
export interface TaskTokens {
  id: string;
  title: string;
  endedAt: string;
  runs: number;
  notMeasured: number;
  tokens: Omit<ModelTokens, 'model'> | null;
  toolCalls: number | null;
}

/** GET /api/insights/task-tokens: the tasks that ended in the period, or in each period compared, Period 1 first, oldest first, the last `limit` of each period's `ended`; `notMeasured` done tasks have no event that tells when they ended. */
export interface InsightTaskTokens extends Sampled {
  limit: number;
  periods: Array<{ from: string; to: string; ended: number; tasks: TaskTokens[] }>;
  notMeasured: number;
}

/** GET /api/insights/throughput: tasks closed in each day or week of the period, oldest first, 0 in one with none. */
export interface InsightThroughput extends Timed {
  buckets: Array<TimeBucket & { closed: number }>;
  notMeasured: number;
}

/** GET /api/insights/tools: the most called tools, most first, then the rest summed as one row, over the `runs` with tool counts. */
export interface InsightTools extends Sampled {
  runs: number;
  tools: Array<{ tool: string; calls: number }>;
  other: { tools: number; calls: number };
  notMeasured: number;
}

/** Why a stopped run stopped, as the record names it. */
export type StopCause = 'failed' | 'max_turns' | 'canceled' | 'escalated' | 'stuck' | 'not_started' | 'max_budget' | 'input_required';

/** GET /api/insights/outcomes: runs per day or week by outcome, the stopped ones by cause. */
export interface InsightOutcomes extends Timed {
  causes: Array<{ cause: StopCause; slot: number }>;
  buckets: Array<TimeBucket & { finished: number; stopped: number; stopCauses: Record<StopCause, number> }>;
  /** Runs with neither outcome: still running, or an older outcome. */
  notMeasured: number;
  /** Stopped runs that name no cause. */
  stopCauseNotMeasured: number;
}

/** What a group of runs adds up to: tokens over its measured runs, null when it has none, run time over its ended ones, its part of every run's output tokens, its amount over its priced ones, and that amount's part of every run's. */
export interface WorkTally {
  runs: number;
  notMeasured: number;
  issues: number;
  outputTokens: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  notEnded: number;
  share: number | null;
  amount: UsageAmount;
  amountShare: number | null;
}

/** One label or type, null for the issues that have none, at its slot among the names the record holds. */
export interface WorkName {
  name: string | null;
  slot: number;
}

/** Output tokens per measured issue, or the amount per issue with a priced run, all but the count null on too few runs. */
export interface PerIssue {
  issues: number;
  median: number | null;
  q1: number | null;
  q3: number | null;
  mean: number | null;
}

export type WorkIssue = WorkTally & { id: string; title: string; type: string | null; labels: string[] };

/** GET /api/insights/work-mix: where the run tokens and time went, by one label group, by issue type, by area and type, and by issue. Reviews of a whole pull request, and runs with no issue, are in none of these but counted apart. */
export interface InsightWorkMix extends Sampled {
  /** Every run's amount: of tasks, with no issue, and of pull request reviews. */
  amount: UsageAmount;
  labelGroup: string;
  /** Every label group the record holds. */
  labelGroups: string[];
  taskRuns: WorkTally;
  withoutIssue: WorkTally;
  /** `notInPullRequest` of them judged work in no pull request yet. */
  pullRequestReviews: WorkTally & { notInPullRequest: number };
  /** The task runs whose issue has a label of the group, an area, and a type. */
  coverage: { labelled: number; withArea: number; typed: number };
  /** The issues counted under each of their several labels of the group, and of their several areas. */
  counted: { severalLabels: number; severalAreas: number };
  labels: Array<WorkName & WorkTally>;
  types: Array<WorkName & WorkTally & { perIssue: PerIssue; perIssueAmount: PerIssue }>;
  /** `steps` are the upper bounds of the cells' steps of strength; a cell's `step` is from 1, null with no tokens to show; `amountSteps` and `amountStep` are the same by amount. */
  areaByType: { areas: WorkName[]; types: WorkName[]; cells: Array<WorkTally & { area: string | null; type: string | null; step: number | null; amountStep: number | null }>; steps: number[]; amountSteps: number[] };
  /** Every issue with a run, most output tokens first, those not measured last. */
  issues: WorkIssue[];
  /** The first issues' part of every run's output tokens. */
  topIssues: { count: number; share: number | null };
  /** The same of the issues with the largest amount, by their part of every run's amount. */
  topIssuesByAmount: { count: number; share: number | null };
}

/** What a measure's values come to: the quartiles are null on fewer than `minSample` of them, when `values` holds each one instead, and the 10th and 90th percentiles on too few for one. */
export interface MeasureSummary {
  count: number;
  notMeasured: number;
  median: number | null;
  mean: number | null;
  q1: number | null;
  q3: number | null;
  p10: number | null;
  p90: number | null;
  values: number[] | null;
}

export interface ModelMeasures {
  outputTokens: MeasureSummary;
  totalTokens: MeasureSummary;
  durationMs: MeasureSummary;
  amount: WithTally<MeasureSummary>;
}

/** The runs of one role on one host by one model ID, model, family or vendor, null for runs that name no model or no vendor; `withoutTask` of them have no task. */
export interface ModelGroup {
  host: string | null;
  role: string;
  name: string | null;
  slot: number;
  runs: number;
  few: boolean;
  perRun: ModelMeasures;
  tasks: number;
  withoutTask: number;
  perTask: ModelMeasures;
}

/** A vendor's, a family's or a model's part of one role's runs, and of their output tokens, null when none was measured, with the hosts they ran on; the name is null for runs whose vendor, or model, is not recorded. */
export interface RunShare {
  name: string | null;
  slot: number;
  runs: number;
  share: number;
  outputTokens: number | null;
  tokenShare: number | null;
  hosts: Array<string | null>;
}

/** The main sessions of one role on one host that used a model. */
export interface SessionGroup {
  host: string;
  role: string;
  name: string;
  slot: number;
  sessions: number;
  outputTokens: MeasureSummary;
  totalTokens: MeasureSummary;
  amount: WithTally<MeasureSummary>;
}

/** A value with its interval, null where too little tells one. */
export interface IntervalValue extends ComparedValue {
  interval: Interval | null;
}

export type PromptMeasure = 'firstPassRate' | 'outputTokens' | 'amount' | 'durationMs' | 'reviews';

/** One measure of a tmb version, and its change from the version before it, null where none is before it. */
export interface PromptValue extends IntervalValue {
  change: MeasureChange | null;
}

/** One role's runs on one tmb version, null for runs that recorded none. */
export interface PromptVersion extends Record<Exclude<PromptMeasure, 'amount'>, PromptValue> {
  amount: WithTally<PromptValue>;
  version: string | null;
  /** False for a name that is no semantic version, listed last. */
  ordered: boolean;
  runs: number;
  hosts: Array<string | null>;
  models: Array<string | null>;
}

/** GET /api/insights/prompts: each role's runs by tmb version, in version order; `historyFrom` is the day of the first run the record holds. */
export interface InsightPrompts extends Sampled {
  /** The period's reviews of work in no pull request yet, in no version's reviews. */
  notInPullRequest: number;
  amount: UsageAmount;
  runs: number;
  historyFrom: string | null;
  hosts: number;
  models: number;
  roles: Array<{ role: string; runs: number; versions: PromptVersion[] }>;
}

/** A model's median output tokens per run in the baseline and in a later period, and the change between them; `amount` is the same of its amount per run. */
export interface ModelChange {
  amount: { before: WithTally<IntervalValue>; after: WithTally<IntervalValue>; change: MeasureChange };
  host: string | null;
  role: string;
  name: string | null;
  slot: number;
  before: IntervalValue;
  after: IntervalValue;
  change: MeasureChange;
}

/** A compared period's days and what its runs' amounts add up to. */
export interface PeriodAmount {
  from: string;
  to: string;
  amount: UsageAmount;
}

/** GET /api/insights/models: the runs by model ID, by model, by family and by the vendor that served them, each role and host apart, and the main sessions apart from them; `baseline`, and `compared` for Period 2 and on with each model's change from it, only when asked for, every period's changes in one order of models. */
export interface InsightModels extends Sampled, WithSessions {
  /** Every run's amount. */
  amount: UsageAmount;
  runs: number;
  notMeasured: number;
  notEnded: number;
  shares: Array<{ role: string; runs: number; measured: number; outputTokens: number | null; vendors: RunShare[]; families: RunShare[]; models: RunShare[] }>;
  modelIds: ModelGroup[];
  models: ModelGroup[];
  families: ModelGroup[];
  vendors: ModelGroup[];
  sessions: SessionGroup[];
  sessionsMeasured: number;
  sessionsNotMeasured: number;
  baseline: PeriodAmount | null;
  compared: Array<PeriodAmount & { changes: ModelChange[] }>;
}

/** One host's runs of one role, null for runs that name no host. */
export interface HostGroup {
  host: string | null;
  slot: number;
  runs: number;
  share: number;
  outputTokens: MeasureSummary;
  durationMs: MeasureSummary;
  amount: WithTally<MeasureSummary>;
}

/** GET /api/insights/hosts: the runs by host, each role apart, and how many of the tasks each host's workers built passed their first check run; `notChecked` tasks have one with no result, and `withoutWorker` ones no worker run before it. */
export interface InsightHosts extends Sampled {
  /** Every run's amount. */
  amount: UsageAmount;
  runs: number;
  notMeasured: number;
  notEnded: number;
  roles: Array<{ role: string; runs: number; hosts: HostGroup[] }>;
  firstChecks: Array<{ host: string | null; slot: number; passed: number; tasks: number; interval: Interval | null }>;
  notChecked: number;
  withoutWorker: number;
}

/** What a million tokens of one model cost over its wholly priced runs, null with none or in several currencies; `partly` priced runs are left out. */
export interface ModelCost {
  model: string | null;
  perMillion: number | null;
  pricedTokens: number;
  amount: UsageAmount;
  partly: number;
}

export type TaskCostGrouping = 'type' | 'area' | 'model';

/** The amounts of a group's tasks, `notMeasured` of them with a run not wholly priced; `name` is null for tasks with no such type, label or model. */
export interface TaskCostGroup {
  name: string | null;
  tokens: MeasureSummary;
  amount: WithTally<MeasureSummary>;
}

/** The runs of tasks before or after their first rework, and their part of the amount of both. */
export interface CostShare {
  amount: UsageAmount;
  share: number | null;
  totalTokens: number | null;
}

/** One role's amount, main sessions counting as the planner's; `mainSessions` is their part of it, null with none. */
export interface RoleCost {
  role: string;
  outputTokens: number;
  amount: UsageAmount;
  share: number | null;
  mainSessions: UsageAmount | null;
}

/** GET /api/insights/cost: what the period's work cost over its priced runs. `tasks` are drawn only when every own run, whenever it ran, has a price for all its tokens, and so are `pullRequests`, by the tasks each carried. */
export interface InsightCost extends Sampled, WithSessions {
  /** How many tokens a model's cost is given for. */
  perTokens: number;
  /** Every run of the period. */
  amount: UsageAmount;
  models: ModelCost[];
  tasks: {
    amount: UsageAmount;
    tasks: Array<{ id: string; title: string; runs: number; totalTokens: number; amount: UsageAmount }>;
    notPriced: number;
    groups: Record<TaskCostGrouping, TaskCostGroup[]>;
    several: Record<TaskCostGrouping, number>;
  };
  pullRequests: {
    amount: WithTally<MeasureSummary>;
    pullRequests: Array<{ id: string; url: string; name: string; mergedOn: string; tasks: number; amount: UsageAmount }>;
    withoutRuns: number;
    notInPullRequest: number;
  };
  rework: { amount: UsageAmount; firstAttempt: CostShare; rework: CostShare; withoutTask: number };
  roles: { amount: UsageAmount; roles: RoleCost[] };
}

export type PivotMeasure = 'outputTokens' | 'totalTokens' | 'cacheReadTokens' | 'durationMs' | 'toolCalls' | 'amount' | 'runs';
export type PivotAggregate = 'sum' | 'average' | 'median' | 'p90' | 'max' | 'count';
export type PivotDimension = 'role' | 'vendor' | 'family' | 'model' | 'model_id' | 'effort' | 'host' | 'repo' | 'pull_request' | 'type' | 'area' | 'intent' | 'work' | 'week';

/** What Explore's pivot aggregates, how, and the one or two dimensions it groups by. */
export interface Pivot {
  measure: PivotMeasure;
  aggregate: PivotAggregate;
  group: PivotDimension;
  split: PivotDimension | null;
}

/** One group of runs in the period at place `period`: its value over the `measured` of its `runs`, null when none was measured or too few for the percentile. */
export interface PivotCell {
  period: number;
  group: string | null;
  split: string | null;
  value: number | null;
  measured: number;
  runs: number;
}

/** GET /api/insights/explore: the pivot over the agent runs of each period. `bars` are what the chart draws, by period when there are several, else by the `splits` named and `other` for the rest; `groups` are in the chart's order. */
export interface InsightExplore extends Sampled {
  pivot: Pivot;
  periods: Array<{ from: string; to: string }>;
  amount: UsageAmount;
  severalAreas: number;
  /** The intents the runs are grouped by; none when no dimension is the intent. */
  intents: Intent[];
  /** The pull requests the runs are grouped by, a title being null until it is read; none when no dimension is the pull request. */
  pullRequests: Array<{ id: string; title: string | null; url: string }>;
  groups: Array<string | null>;
  splits: Array<string | null>;
  cells: PivotCell[];
  bars: Array<PivotCell & { other: boolean }>;
}

/** GET /api/insights/change-impact: the measure's median before each tmb version's first run in the period and from it on, oldest version first; no ratio on too few runs or from a median of zero. */
export interface InsightChangeImpact extends Sampled {
  measure: PivotMeasure;
  runs: number;
  amount: UsageAmount;
  versions: Array<{ version: string; firstRunAt: string; before: { median: number | null; runs: number }; after: { median: number | null; runs: number }; ratio: number | null }>;
}

/** GET /api/insights/checks: per check command, slowest median first; its p90 is null on too few runs for one. */
export interface InsightChecks extends Sampled {
  commands: Array<{ command: string; runs: number; p50Ms: number; p90Ms: number | null }>;
  notMeasured: number;
}

/** What a compared measure counts: a count, tokens, an amount of money, a duration in milliseconds, or a rate as a share from 0 to 1. */
export type MeasureUnit = 'count' | 'tokens' | 'amount' | 'duration' | 'rate';

/** A measure's change from Period 1 to a later period, in percent of Period 1, or in percentage points for a rate; too_few names what each period rests on, and no_clear_difference says their intervals overlap or one has none, and currencies_differ that two amounts cannot be compared. */
export type MeasureChange =
  | { kind: 'no_baseline' }
  | { kind: 'no_data' }
  | { kind: 'too_few'; before: number; after: number }
  | { kind: 'no_clear_difference' }
  | { kind: 'currencies_differ' }
  | { kind: 'change'; amount: number; scale: 'percent' | 'points'; direction: 'up' | 'down' | 'flat'; word: 'better' | 'worse' | 'about the same' | 'more' | 'fewer' | 'less' | 'up' | 'down' };

/** A measure's value in one period, null when nothing was there to measure, the rows it rests on, for a token measure how many of those are main sessions, for a duration, its p90, null on too few rows for one, and, for an amount, what it covers. */
export interface ComparedValue {
  value: number | null;
  basis: number;
  sessions?: number;
  p90?: number | null;
  tally?: UsageAmount;
}

/** One measure of GET /api/insights/compare: its value in each period, in order, and the change from Period 1, null for Period 1 itself. */
export interface ComparedMeasure {
  key: string;
  name: string;
  unit: MeasureUnit;
  better: 'higher' | 'lower' | 'none';
  basis: BasisWords;
  periods: Array<ComparedValue & { change: MeasureChange | null }>;
}

/** One period of a comparison: its days, whether anything fell on them, its runs and main sessions with usage measured and not, and its output tokens over time, null where none was measured. */
export interface ComparedPeriod extends TokenCounts {
  from: string;
  to: string;
  hasData: boolean;
  /** Its reviews of work in no pull request yet, left out of the first-pass review rate. */
  notInPullRequest: number;
  amount: UsageAmount;
  buckets: Array<TimeBucket & TokenCounts & { outputTokens: number | null; amount: UsageAmount }>;
}

/** GET /api/insights/compare: the periods in order, Period 1 the baseline, measure by measure, and the days each two of them share, by their numbers. */
export interface InsightCompare extends Timed, WithSessions {
  periods: ComparedPeriod[];
  overlaps: Array<{ periods: [number, number]; from: string; to: string }>;
  thresholds: { percent: number; points: number };
  measures: ComparedMeasure[];
}

export const query = (params: Record<string, string>) => new URLSearchParams(params).toString();

const POLL_MS = 2000;

/** A failed read keeps the server's answer: its `error` code and its message in words, as a change's failure does. */
async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`/api/${path}`);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as Row;
    throw new ApiError(res.status, typeof body['message'] === 'string' ? body : { ...body, message: `${path}: HTTP ${res.status}` });
  }
  return (await res.json()) as T;
}

/** How many times a read that failed is tried again; a refusal (4xx) is the server's answer, never tried again. */
const READ_RETRIES = 3;

export const retryRead = (failures: number, error: Error) => !(error instanceof ApiError && error.status < 500) && failures < READ_RETRIES;

const readOptions = <T>(path: string) => ({ queryKey: [path], queryFn: () => getJson<T>(path), retry: retryRead });

export function useApi<T>(path: string, opts: { keepPrevious?: boolean; enabled?: boolean } = {}) {
  return useQuery({
    ...readOptions<T>(path),
    enabled: opts.enabled ?? true,
    ...(opts.keepPrevious ? { placeholderData: keepPreviousData } : {}),
  });
}

/** How many of the reads that one press can start by the dozen run at once. */
const QUEUED_READS = 3;
const queuedRead = readQueue(QUEUED_READS);

/** A read that waits its turn among the others of its kind, and is never sent when what asked for it is gone by then. */
export function useQueuedApi<T>(path: string) {
  return useQuery({ queryKey: [path], queryFn: ({ signal }) => queuedRead(signal, () => getJson<T>(path)), retry: retryRead });
}

/** Several reads at once, as many as `paths`, each as `useApi` reads it. */
export const useApis = <T>(paths: readonly string[]) => useQueries({ queries: paths.map((path) => readOptions<T>(path)) });

/** A list the server cuts into pages, each read from the row after those shown until every matching row is; the last answer stays while another list's first page loads. */
export function useApiPages<T extends { rows: unknown[]; matching: number }>(path: string, opts: { enabled: boolean }) {
  return useInfiniteQuery({
    queryKey: [path, 'pages'],
    queryFn: ({ pageParam }) => getJson<T>(`${path}${path.includes('?') ? '&' : '?'}offset=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (last: T, pages: T[]) => {
      const shown = pages.reduce((sum, page) => sum + page.rows.length, 0);
      return last.rows.length > 0 && shown < last.matching ? shown : undefined;
    },
    retry: retryRead,
    enabled: opts.enabled,
    placeholderData: keepPreviousData,
  });
}

/** The graph's status poll, which says when the graph reads are to be fetched again. */
const GRAPH_STATUS = 'graph/status';

/** A read of the code graph: it follows the graph's commit, never the record's version. */
const isGraphRead = (key: readonly unknown[]) => typeof key[0] === 'string' && key[0].startsWith('graph/');

/** The workspace's repos the Code page lists: kept in the record's settings, so a change to the record refetches them. */
const GRAPH_REPOS = 'graph/repos';

/** The queries a data_version change refetches: everything but the poll itself, the token and the graph reads, except the repo list. */
export const liveRefreshes = (key: readonly unknown[]) => key[0] !== '__version' && key[0] !== 'token' && (!isGraphRead(key) || key[0] === GRAPH_REPOS);

/** The queries a move of the graph refetches: every graph read but the status poll itself. */
export const graphRefreshes = (key: readonly unknown[]) => isGraphRead(key) && !String(key[0]).startsWith(GRAPH_STATUS);

/**
 * What GET /api/graph/status answers: the commit the graph is at, whether a build of it runs, to
 * `target`, since when (`since`, null when none runs), and whether the next read asks for one (`due`).
 */
export type GraphStatus = { commit: string | null; rebuilding: boolean; since: string | null; target: string | null; due: boolean };

/**
 * Whether the graph moved between two status answers: it reached another commit, or the base
 * branch moved, so the next read brings it forward, or a rebuild that was due is done, as after a
 * change of resolution strategy, checker or packages at the same commit.
 */
export const graphMoved = (seen: GraphStatus | null, now: GraphStatus) =>
  seen !== null && (seen.commit !== now.commit || seen.target !== now.target || (seen.due && !now.due));

/** Refetches what a change to the record changes. */
export const refetchRecordReads = (client: QueryClient) => client.invalidateQueries({ predicate: (q) => liveRefreshes(q.queryKey) });

/** Refetches the graph reads. */
export const refetchGraphReads = (client: QueryClient) => client.invalidateQueries({ predicate: (q) => graphRefreshes(q.queryKey) });

export function useLiveRefresh(): void {
  const client = useQueryClient();
  const seen = useRef<number | null>(null);
  const { data } = useQuery({
    queryKey: ['__version'],
    queryFn: () => getJson<{ data_version: number }>('version'),
    refetchInterval: POLL_MS,
  });
  useEffect(() => {
    if (!data) return;
    if (seen.current !== null && seen.current !== data.data_version) void refetchRecordReads(client);
    seen.current = data.data_version;
  }, [data, client]);
}

/**
 * Polls the graph's status, with `query` naming the repo, and refetches the graph reads when the
 * graph moves; the answer, so the page can say a build is running.
 */
export function useGraphStatus(query: string): GraphStatus | undefined {
  const client = useQueryClient();
  const seen = useRef<GraphStatus | null>(null);
  const path = `${GRAPH_STATUS}?${query}`;
  const { data } = useQuery({ queryKey: [path], queryFn: () => getJson<GraphStatus>(path), refetchInterval: POLL_MS });
  useEffect(() => {
    if (!data) return;
    if (graphMoved(seen.current, data)) void refetchGraphReads(client);
    seen.current = data;
  }, [data, client]);
  return data;
}

/** What GET /api/graph/builds answers for one repo: its last build here, whoever asked for it, `idle` when none; `repo` null in a project of one repo. */
export type GraphBuild =
  | { repo: string | null; state: 'idle' }
  | { repo: string | null; state: 'queued'; since: string; rebuild: boolean }
  | { repo: string | null; state: 'running'; since: string; rebuild: boolean; target: string | null }
  | { repo: string | null; state: 'succeeded'; endedAt: string }
  | { repo: string | null; state: 'failed'; endedAt: string; reason: string };

const GRAPH_BUILDS = 'graph/builds';

/** A build under way: queued behind another, or running. */
export type ActiveBuild = Extract<GraphBuild, { state: 'queued' | 'running' }>;
export const buildActive = (build: GraphBuild | undefined): build is ActiveBuild => build?.state === 'queued' || build?.state === 'running';

const endOf = (build: GraphBuild | undefined) => (build?.state === 'succeeded' || build?.state === 'failed' ? build.endedAt : null);

/** The repos with a build that ended between `seen` and `now`, one that began and ended between them included. */
export const endedBuilds = (seen: readonly GraphBuild[] | null, now: readonly GraphBuild[]) =>
  seen === null
    ? []
    : now
        .filter((b) => {
          const before = seen.find((s) => s.repo === b.repo);
          return !buildActive(b) && (buildActive(before) || (endOf(b) !== null && endOf(b) !== endOf(before)));
        })
        .map((b) => b.repo);

/**
 * Polls the builds and refetches the graph reads, the cards among them, when
 * one ends, so the page shows the graph or the failure without a reload; each repo's build by name.
 */
export function useGraphBuilds(): GraphBuild[] | undefined {
  const client = useQueryClient();
  const seen = useRef<GraphBuild[] | null>(null);
  const { data } = useQuery({ queryKey: [GRAPH_BUILDS], queryFn: () => getJson<{ builds: GraphBuild[] }>(GRAPH_BUILDS), refetchInterval: POLL_MS });
  useEffect(() => {
    if (!data) return;
    if (endedBuilds(seen.current, data.builds).length > 0) void client.invalidateQueries({ predicate: (q) => isGraphRead(q.queryKey) });
    seen.current = data.builds;
  }, [data, client]);
  return data?.builds;
}

/** Starts a code graph build: of one repo, none named in a project of one repo, or of every repo; `rebuild` reparses every file. */
export function useGraphBuild() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { repo?: string; all?: boolean; rebuild?: boolean }) => postJson('graph/build', body),
    onSettled: () => client.invalidateQueries({ predicate: (q) => isGraphRead(q.queryKey) }),
  });
}

type OutdatedEntry = { name: string; reason: string; files: string[] };

/** How an update ended, as `tmb index` tells it. An update compares no commits, so `outdatedBefore` counts every entry the graph marks; `reason` says why it failed. */
export type UpdateOutcome = {
  state: 'done' | 'failed' | 'stopped';
  compared: { from: string | null; to: string } | null;
  areas: OutdatedEntry[];
  concepts: OutdatedEntry[];
  inOtherAreas: number;
  outdatedBefore: number;
  newFiles: string[];
  newFilesInOtherAreas: number;
  reason: string | null;
};

/** What GET /api/graph/updates answers for one repo: its last update here, `idle` when none; `repo` null in a project of one repo. */
export type GraphUpdate =
  | { repo: string | null; state: 'idle' }
  | { repo: string | null; state: 'running'; since: string; stopping: boolean }
  | { repo: string | null; state: 'ended'; endedAt: string; outcome: UpdateOutcome };

const GRAPH_UPDATES = 'graph/updates';

/** When the update of `repo` last ended; null while it runs or when none was. */
const updateEnd = (updates: readonly GraphUpdate[], repo: string | null) => {
  const update = updates.find((u) => u.repo === repo);
  return update?.state === 'ended' ? update.endedAt : null;
};

/** Polls the updates and refetches the graph reads when one ends; each repo's update by name. */
export function useGraphUpdates(): GraphUpdate[] | undefined {
  const client = useQueryClient();
  const seen = useRef<GraphUpdate[] | null>(null);
  const { data } = useQuery({ queryKey: [GRAPH_UPDATES], queryFn: () => getJson<{ updates: GraphUpdate[] }>(GRAPH_UPDATES), refetchInterval: POLL_MS });
  useEffect(() => {
    if (!data) return;
    const before = seen.current;
    seen.current = data.updates;
    if (before !== null && data.updates.some((u) => u.state === 'ended' && u.endedAt !== updateEnd(before, u.repo))) void refetchGraphReads(client);
  }, [data, client]);
  return data?.updates;
}

function useUpdateWrite(path: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (repo: string | null) => postJson(path, repo === null ? {} : { repo }),
    onSettled: () => client.invalidateQueries({ queryKey: [GRAPH_UPDATES] }),
  });
}

/** Starts the update of a repo's code graph, null in a project of one repo. */
export const useGraphUpdateStart = () => useUpdateWrite('graph/update');
/** Stops the running update of a repo. */
export const useGraphUpdateStop = () => useUpdateWrite('graph/update/stop');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: Row,
  ) {
    super(typeof body['message'] === 'string' ? body['message'] : String(body['error'] ?? `HTTP ${status}`));
  }
}

let token: Promise<string> | null = null;

/** The token a change must carry; the server hands it only to a page on its own address. */
function writeToken(): Promise<string> {
  token ??= getJson<{ token: string }>('token').then((t) => t.token, (error: unknown) => {
    token = null;
    throw error;
  });
  return token;
}

async function postWith(used: string, path: string, body: Row): Promise<Row> {
  const res = await fetch(`/api/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tmb-token': used },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Row;
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** Whether a change was refused because what it changes moved on since the page read it. */
export const isStale = (error: unknown) => error instanceof ApiError && error.body['error'] === 'stale';

const listIn = <T>(error: unknown, key: string): T[] => (error instanceof ApiError && Array.isArray(error.body[key]) ? (error.body[key] as T[]) : []);

/** Whether an answer was not sent because the kept change it answers is no longer the one shown. */
export const isEditChanged = (error: unknown) => error instanceof ApiError && error.body['error'] === 'edit_changed';

/** The fields of a refused edit whose value on GitHub the person has to be asked about; none for any other error. */
export const conflictsIn = (error: unknown) => listIn<FieldConflict>(error, 'conflicts');

/** The changes a refused edit left waiting for GitHub or for the person; none when it was not kept. */
export const keptIn = (error: unknown) => listIn<PendingChange>(error, 'pending');

/** Whether a write was refused for what it holds: not because the issue changed elsewhere, and not kept as a waiting change. */
export const isRefusal = (error: unknown) => !isStale(error) && keptIn(error).length === 0;

const tokenRefused = (error: unknown) => error instanceof ApiError && error.status === 403 && error.body['error'] === 'forbidden';

/** Sends a change. The server makes a new token at each start, so a refused token is read again and the change sent once more. */
async function postJson(path: string, body: Row): Promise<Row> {
  const held = writeToken();
  try {
    return await postWith(await held, path, body);
  } catch (error) {
    if (!tokenRefused(error)) throw error;
    // Another change may have replaced the refused token already.
    if (token === held) token = null;
    return postWith(await writeToken(), path, body);
  }
}

/** GET /api/broadcasts: the most characters a message of the user's may have. */
export type NoticeLimits = { text_max: number };

const NOTICES = 'broadcasts';

export const useNoticeLimits = () => useApi<NoticeLimits>(NOTICES);

/** Sends a message of the user's to every session; with `replaces`, the active one it takes the place of ends in the same write. */
export function useNoticeSend() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (message: { text: string; replaces?: string }) => postJson(NOTICES, message),
    onSettled: () => void refetchRecordReads(client),
  });
}

/** Ends an active message of the user's. */
export function useNoticeEnd() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => postJson(`${NOTICES}/${id}/end`, {}),
    onSettled: () => void refetchRecordReads(client),
  });
}

/** One field of an issue form, as the engine's issue_form_list gives it. */
export interface IssueFormField {
  id: string;
  type: string;
  label: string;
  description: string | null;
  required: boolean;
  /** A dropdown's options as text; a checkboxes field's boxes. */
  options: (string | { label: string; required: boolean })[];
  render: string | null;
  multiple: boolean;
}

/** An issue form of the repo, or one that does not parse, with the reason and no fields. */
export interface IssueForm {
  file: string;
  error?: string;
  name: string | null;
  description: string | null;
  title: string | null;
  labels: string[];
  type: string | null;
  fields: IssueFormField[];
}

/** GET /api/issues/new: what an issue in the repo can name. */
export interface IssueOptions {
  forms: IssueForm[];
  /** Why the repo's forms could not be read, or null. */
  forms_problem: string | null;
  /** `on_remote` marks those the repo's remote has, the only ones a mirrored issue takes. */
  milestones: { title: string; state: string; on_remote: boolean }[];
  types: string[];
  /** The names the repo's issues are assigned to, and the project's `account`. */
  assignees: string[];
  label_groups: { name: string; at_most: number | null; labels: { name: string; description: string }[] }[];
  /** The group that holds the engine's triage mark, or null when the project's labels have none. */
  triage_group: string | null;
}

/** Records a new issue as the user; a refusal comes back as the mutation's error. */
export function useIssueCreate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Row) => postJson('issues/new', body),
    onSuccess: () => void refetchRecordReads(client),
  });
}

export type IssueAction = 'edit' | 'comment' | 'close' | 'reopen';

const issueRead = (id: string) => `issues/${id}`;

/** The issue as its page last read it; undefined when it never did. */
const issueLastRead = (client: QueryClient, id: string): IssueRead | undefined => client.getQueryData<IssueDetail>([issueRead(id)]);

/** An issue with the user's edits of it that wait. */
type IssueRead = Pick<IssueDetail, 'issue' | 'pending'>;

/** One change of an issue as its page asks for it. */
export interface IssueWrite {
  /** The issue as the person was shown it when they made the change; left out for a comment, which replaces nothing. */
  over?: Row;
  /** `over` with the person's own waiting edits in place, where a form showed them those as its values. */
  opened?: Row;
  /** What the route takes, without the issue's `updated_at`. A field that `base` names is merged by the engine with what changed since. */
  change: Row;
  /** The kept changes this one answers or replaces, as the person was shown them. */
  answers?: readonly Pick<PendingChange, 'id' | 'field'>[];
}

/** Fields as a message names them: an issue's state goes under the sidebar's word for it and its status. */
const fieldWords = (fields: readonly string[]) => fields.map((field) => (field === 'state' ? 'status' : field)).join(', ');

/** Reads the issue now, for its page too. */
async function readIssue(client: QueryClient, id: string): Promise<IssueDetail> {
  const detail = await getJson<IssueDetail>(issueRead(id));
  client.setQueryData([issueRead(id)], detail);
  return detail;
}

/** What a write of issue `id` ends with: the reads that show what it changed. */
type ReadAgain = (client: QueryClient, id: string) => Promise<unknown>;

/** Ends once the record is read again after a write. Once the person left the issue's page nothing shows its read, and a choice still waiting is made over it. */
const readAfterWrite = (client: QueryClient, ...ids: string[]) => Promise.all([refetchRecordReads(client), ...ids.map((id) => client.refetchQueries({ queryKey: [issueRead(id)], type: 'inactive' }))]);

/** After one write of many: an open page of the issue reads it again, and a kept read of a closed page is dropped, so no later write is made over it. The lists wait for the last write. */
const rereadIssue: ReadAgain = (client, id) => {
  client.removeQueries({ queryKey: [issueRead(id)], exact: true, type: 'inactive' });
  return client.refetchQueries({ queryKey: [issueRead(id)], exact: true, type: 'active' });
};

/** Refuses an answer to a kept change that is no longer the one the person was shown, by a read made right before the answer is sent. */
async function refuseUnseenEdits(client: QueryClient, id: string, answers: NonNullable<IssueWrite['answers']>): Promise<void> {
  if (answers.length === 0) return;
  const detail = await readIssue(client, id);
  const gone = answers.filter((shown) => !detail.pending.some((change) => change.id === shown.id));
  if (gone.length > 0) throw new ApiError(409, { error: 'edit_changed', message: `Your edit changed elsewhere (${fieldWords(gone.map(({ field }) => field))}), so nothing was sent. This page now shows what waits.` });
}

/**
 * Those of `fields` whose value is no longer what the person was shown: changed elsewhere than on this page, or by another waiting edit of
 * theirs. In a form that opened on a waiting edit, that edit landing changes nothing.
 */
export function changedSinceShown(fields: readonly IssueFieldName[], { over = {}, opened }: Pick<IssueWrite, 'over' | 'opened'>, { issue, pending }: IssueRead): IssueFieldName[] {
  const changed = issueWrites(String(issue['id'])).changedElsewhere(fields, over, issue);
  if (opened === undefined) return changed;
  const isAsOpened = (field: IssueFieldName, values: Row) => sameValues(valuesOf(values, field), valuesOf(opened, field));
  return fields.filter((field) => (changed.includes(field) && !isAsOpened(field, issue)) || pending.some((kept) => kept.field === field && !isAsOpened(field, { [field]: kept.value })));
}

/** Refuses an edit that would take the place of the person's own waiting one, where that is neither the value theirs was made from nor the one they save. */
function refuseUnseenWaiting(change: Row, { pending }: IssueRead): void {
  const conflicts = Object.entries((change['base'] ?? {}) as Row).flatMap(([field, base]): FieldConflict[] => {
    const waiting = pending.find((kept) => kept.field === field);
    const mine = change[field] as PendingValue;
    if (waiting === undefined || [base, mine].some((known) => sameValues(valuesOf({ [field]: known }, field as IssueFieldName), valuesOf({ [field]: waiting.value }, field as IssueFieldName)))) return [];
    return [{ field, mine, theirs: waiting.value, changedAt: waiting.askedAt }];
  });
  if (conflicts.length > 0) throw new ApiError(409, { error: 'conflict', message: `Another edit of yours waits (${fieldWords(conflicts.map(({ field }) => field))}), so nothing was sent.`, conflicts });
}

const MOST_SENDS = 3;

/**
 * Sends an edit that `changeOver` makes over a read of its own, so an issue that moved on in between is read and the edit made and sent again.
 * Nothing is sent, and the answer is empty, where it makes none.
 */
async function sendOverOwnRead(client: QueryClient, id: string, changeOver: (read: IssueDetail) => Row | null): Promise<Row> {
  for (let sends = 1; ; sends += 1) {
    const read = await readIssue(client, id);
    const change = changeOver(read);
    if (change === null) return {};
    try {
      const answer = await postJson(`${issueRead(id)}/edit`, { updated_at: read.issue['updated_at'], ...change });
      if (answer['issue']) issueWrites(id).landed(read.issue, change, answer['issue'] as Row);
      return answer;
    } catch (error) {
      if (!isStale(error) || sends === MOST_SENDS) throw error;
    }
  }
}

/**
 * Sends one change of an issue, unless what it replaces is no longer what the person was shown: a value of the issue, or a kept change.
 * A value on GitHub they chose to replace goes by its token, which the server checks, and one that names its base is merged there.
 * Ends once the record is read again.
 */
async function sendIssueChange(client: QueryClient, id: string, action: IssueAction, write: IssueWrite, readAgain: ReadAgain = readAfterWrite): Promise<Row> {
  const { over, change, answers = [] } = write;
  const writes = issueWrites(id);
  const path = `${issueRead(id)}/${action}`;
  try {
    if (over === undefined) return await postJson(path, change);
    await refuseUnseenEdits(client, id, answers);
    const sets = action === 'edit' ? change : { state: action };
    const settledThere = [change['replace_remote'], change['base']].flatMap((named) => Object.keys((named as Row | undefined) ?? {}));
    const replaced = fieldsSetBy(sets).filter((field) => !settledThere.includes(field));
    const refuseUnseenValues = (now: IssueRead) => {
      const changed = changedSinceShown(replaced, write, now);
      if (changed.length > 0) throw new ApiError(409, { error: 'stale', message: `Changed elsewhere since you were shown it (${fieldWords(changed)}), so nothing was sent.` });
    };
    if (change['base'] !== undefined) {
      return await sendOverOwnRead(client, id, (read) => {
        refuseUnseenValues(read);
        refuseUnseenWaiting(change, read);
        return change;
      });
    }
    const read = replaced.length > 0 || answers.length > 0 ? issueLastRead(client, id) : undefined;
    const now = read ?? { issue: { ...over, updated_at: writes.current(String(over['updated_at'])) }, pending: [] };
    refuseUnseenValues(now);
    const answer = await postJson(path, { updated_at: now.issue['updated_at'], ...change });
    if (answer['issue']) writes.landed(now.issue, sets, answer['issue'] as Row);
    return answer;
  } finally {
    await readAgain(client, id);
  }
}

/**
 * Sends what the person added to and removed from a list, over the list the record holds now: another change to it stands beside theirs.
 * Nothing is sent where the record holds the choice already, unless a kept change of the list still asks for another one.
 */
async function sendListChoice(client: QueryClient, id: string, field: ChoiceFieldName, choice: ListChoice, readAgain: ReadAgain = readAfterWrite): Promise<void> {
  try {
    await sendOverOwnRead(client, id, ({ issue, pending }) => {
      const held = valuesOf(issue, field);
      const values = valuesToSend(choice, held);
      return sameValues(values, held) && !pending.some((kept) => kept.field === field) ? null : { [field]: values };
    });
  } finally {
    await readAgain(client, id);
  }
}

/** A single value a change sets on one of several issues, by the fields the edit takes. */
export type SetValue = { state: string; status: string } | { type: string } | { priority: string } | { milestone: string };

/** Sets a value on `issue`, a list's row as the person was shown it, in the line of its page: over a read made right before, as no page keeps the row's own up to date. Nothing is sent where the record holds the value already, unless a kept change still asks for another one. */
export const sendRowValue = (client: QueryClient, issue: Row, change: SetValue): Promise<unknown> => {
  const id = String(issue['id']);
  return issueWrites(id).run(async () => {
    const now = await readIssue(client, id);
    const isHeld = (field: IssueFieldName) => sameValues(valuesOf(change, field), valuesOf(now.issue, field)) && !now.pending.some((kept) => kept.field === field);
    if (fieldsSetBy(change).every(isHeld)) return rereadIssue(client, id);
    return sendIssueChange(client, id, 'edit', { over: issue, change }, rereadIssue);
  });
};

/** Sends what the person added to and removed from a list of the issue `id`, a list's row, in the line of its page. */
export const sendRowList = (client: QueryClient, id: string, field: ChoiceFieldName, choice: ListChoice): Promise<unknown> => issueWrites(id).run(() => sendListChoice(client, id, field, choice, rereadIssue));

/** Changes an issue, once the writes of its page asked for before have ended. `onRefused` is told of each refused change, with what was asked, once the page has read the record again, also when a later change was sent meanwhile. */
export function useIssueWrite(id: string, action: IssueAction, onRefused?: (error: Error, write: IssueWrite) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (write: IssueWrite) => issueWrites(id).run(() => sendIssueChange(client, id, action, write)),
    onError: (error, write) => onRefused?.(error, write),
  });
}

/** Sends `body` in the line of writes `line`, a page's issue or pull request, and ends once the page, and the reads kept of `issueIds`, read the record again. */
async function postInLine<T>(client: QueryClient, line: string, path: string, body: Row, result: string, issueIds: readonly string[] = [line]): Promise<T> {
  return issueWrites(line).run(async () => {
    try {
      return (await postJson(path, body))[result] as T;
    } finally {
      await readAfterWrite(client, ...issueIds);
    }
  });
}

/** Answers edits somebody else made on GitHub, each by itself, in the line of the page of `id`. */
export function useRemoteEditAnswers(id: string) {
  const client = useQueryClient();
  return useMutation({ mutationFn: (answers: readonly RemoteEditAnswer[]) => postInLine<AnsweredRemoteEdit[]>(client, id, 'remote-edits/answer', { answers }, 'answers') });
}

/** Answers edited titles of several issues in one call. */
export function useEditedTitleAnswers() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (answered: readonly { issueId: string; answer: RemoteEditAnswer }[]) =>
      postInLine<AnsweredRemoteEdit[]>(client, 'edited-titles', 'remote-edits/answer', { answers: answered.map(({ answer }) => answer) }, 'answers', answered.map(({ issueId }) => issueId)),
  });
}

/** Confirms the outcomes somebody else ticked on issue `id`, by the ids of its `ticks_to_confirm`. */
export function useTicksConfirm(id: string) {
  const client = useQueryClient();
  return useMutation({ mutationFn: (ids: readonly string[]) => postInLine<ConfirmedTicks[]>(client, id, 'ticks/confirm', { ids }, 'confirmed') });
}

export interface IssueChoices {
  of: (field: ChoiceFieldName) => FieldChoice;
  /** What the field's menu shows as chosen. */
  chosen: (field: ChoiceFieldName) => string[];
  /** Takes the values chosen for a field; `isList` for one that holds several. */
  choose: (field: ChoiceFieldName, values: string[], isList: boolean) => void;
}

/** The choices made in an issue's sidebar: each is taken at once and saved in its turn, a list's over what the record holds by then. `onRefused` is as for `useIssueWrite`. */
export function useIssueChoices(issue: Row, onRefused?: (error: Error) => void): IssueChoices {
  const client = useQueryClient();
  const id = String(issue['id']);
  const writes = issueWrites(id);
  // The query client tells the page of a new read a moment after it holds it: a choice's end told before that would show the old value again.
  const subscribe = useCallback((listener: () => void) => writes.subscribe(notifyManager.batchCalls(listener)), [writes]);
  useSyncExternalStore(subscribe, writes.snapshot, writes.snapshot);
  useEffect(() => () => writes.forgetOutcomes(), [writes]);

  const send = async (field: ChoiceFieldName, choice: Choice) => {
    try {
      if (isListField(field)) await sendListChoice(client, id, field, choice);
      else await sendIssueChange(client, id, 'edit', { over: choice.over, change: { [field]: choice.values[0] ?? '' } });
    } catch (error) {
      onRefused?.(error as Error);
      throw error;
    }
  };
  return {
    of: (field) => writes.choice(field),
    chosen: (field) => writes.chosen(field, issue),
    choose: (field, values, isList) => writes.choose(field, { values, over: issue, isList, staysInMenu: isRefusal, send: (choice) => send(field, choice) }),
  };
}

/** Records a new milestone as the user; a refusal comes back as the mutation's error. */
export function useMilestoneCreate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Row) => postJson('milestones/new', body),
    onSuccess: () => refetchRecordReads(client),
  });
}

/** One change to a milestone, from the `updated_at` the page read; `fields` are those an edit sends. */
export interface MilestoneChange {
  id: string;
  updated_at: string;
  action: 'edit' | 'close' | 'reopen';
  fields?: Partial<Pick<Milestone, 'title' | 'description'>> & { due_on?: string };
}

/** Changes a milestone; a refused change also reads the record again, so a stale page shows what it missed. */
export function useMilestoneWrite() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, updated_at, action, fields }: MilestoneChange) => postJson(`milestones/${id}/${action}`, { updated_at, ...fields }),
    onSettled: () => refetchRecordReads(client),
  });
}

/** What a link names besides the issue that holds it. */
export interface IssueLinkChange {
  kind: IssueLinkKind;
  target: string;
  stage?: string;
}

/** Adds or removes a link on `holder`, the issue at the link's own end, as the page read it, in the line of the page of issue `id`. */
export function useIssueLinkWrite(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ holder, ...change }: { holder: Row | LinkedIssue; link: IssueLinkChange[] } | { holder: Row | LinkedIssue; unlink: IssueLinkChange[] }) =>
      issueWrites(id).run(() => sendIssueChange(client, String(holder.id), 'edit', { over: { ...holder }, change })),
  });
}

/** A dashboard list the user can pin rows on. */
export type PinList = 'issues' | 'tasks' | 'runs';

/** What a pin names: the kind of row, such as a run or a check run on Runs & Gates, and its id. */
export interface PinRef {
  kind: string;
  id: string;
}

/** GET /api/pins/:list: the list's pinned rows, newest pin first, each with the row as the list reads it. */
export interface ListPins {
  cap: number;
  pins: Array<PinRef & { repo: string | null; at: string; row: Row }>;
}

const sendPin = (list: PinList, pin: boolean, ref: PinRef) => postJson(`pins/${list}/${pin ? 'pin' : 'unpin'}`, { kind: ref.kind, id: ref.id });

/** Pins or unpins the issue `id`, a list's row, in the line of its page. */
export const sendRowPin = (id: string, pin: boolean): Promise<unknown> => issueWrites(id).run(() => sendPin('issues', pin, { kind: 'issue', id }));

/** Pins or unpins a row of `list`; a refusal, such as a pin past the cap, comes back as the mutation's error. */
export function usePinWrite(list: PinList) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ pin, ref }: { pin: boolean; ref: PinRef }) => sendPin(list, pin, ref),
    onSettled: () => refetchRecordReads(client),
  });
}

/** The project's label list as the `labels` setting holds it: each label, `<group>/<value>`, with its description. */
export interface LabelList {
  groups: Record<string, { at_most?: number; labels: Record<string, string> }>;
  /** The project's own labels in no group, each name with its description. */
  other?: Record<string, string>;
  mapping?: Record<string, string>;
}

/** How many issues are open and how many closed. */
export interface IssueCount {
  open: number;
  closed: number;
}

/** Whose list a page shows, for the labels and the types alike. */
export interface ListSource {
  /** Set where the list follows the issue remote, which the page shows read only; `unread` while nothing was read, `each` where each repo follows its own. */
  remote?: 'read' | 'unread' | 'each';
  /** The chosen repo, where the list is that repo's own and read only. */
  of_repo?: string;
  /** With the project's list, the repos of a workspace that name their own. */
  own_repos?: string[];
}

/** GET /api/types: the issue types in force, each with what it means, and what the page says beside them. */
export interface ProjectTypes extends ListSource {
  list: Record<string, string>;
  /** Whether there is no list, so an issue takes any type. */
  unset: boolean;
  /** How many open issues have each type, over every repo, as a save touches them all; one none has is left out. */
  open_issues: Record<string, number>;
  /** The chosen repo's issues that have each type, or every repo's with none chosen; one none has is left out. */
  issues: Record<string, IssueCount>;
  /** Every type an issue of any repo has: the project's own list starts from them. */
  in_use: string[];
}

/** GET /api/labels: the label list in force, and what the page says beside it. */
export interface ProjectLabels extends ListSource {
  list: LabelList;
  /** Whether the list is tmb's default, as the project sets none, or sets one that breaks the rules. */
  default: boolean;
  /** The rule the project's own list breaks, or null. */
  problem: string | null;
  /** The code graph's areas as labels, in force while the list names no area label; `repos` is empty in a project of one repo. */
  graph_areas: { name: string; description: string; repos: string[] }[];
  /** How many open issues carry each label, over every repo, as a save touches them all; one none carries is left out. */
  open_issues: Record<string, number>;
  /** The chosen repo's issues that carry each label, or every repo's with none chosen; one none carries is left out. */
  issues: Record<string, IssueCount>;
}

/** Saves the whole label list, or with a null `list` removes the project's own; `read` is the list the page read, so a list changed since is refused, never overwritten. */
export function useLabelsSave() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { list: LabelList | null; read: LabelList }) => postJson('labels', body),
    onSuccess: () => refetchRecordReads(client),
  });
}

/** Saves the whole list of types, or with a null `list` removes the project's own; `read` is the list the page read, as for the labels. */
export function useTypesSave() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { list: ProjectTypes['list'] | null; read: ProjectTypes['list'] }) => postJson('types', body),
    onSuccess: () => refetchRecordReads(client),
  });
}

/** A kind of what tmb sends to GitHub, as the `sync.issues.push` setting names it. */
export type SyncPush = 'fields' | 'issues' | 'notes' | 'decisions';

/** What a `sync` setting sends, and whether sync, or its issues, is off, which holds it back. */
interface SyncSends {
  push: SyncPush[];
  sync_off: boolean;
  issues_off: boolean;
}

/** A repo whose own `sync` setting changes what it sends. */
export interface RepoSync extends SyncSends {
  repo: string;
  /** Whether the project's list is the one in force there, so that only what is on or off differs. */
  follows_project: boolean;
}

/** A local issue, note or decision queued for GitHub. */
export interface QueuedPost {
  kind: Exclude<SyncPush, 'fields'>;
  state: 'refused' | 'waiting' | 'sending';
  why: string | null;
  asked_at: string;
  issue_id: string;
  issue_title: string;
  /** Whether the project's choice decides for its repo, so that turning its kind off drops it. */
  follows_project: boolean;
  /** Whether the settings in force for its repo no longer send its kind, so that the next sync or save drops it unless it is being sent. */
  left: boolean;
  /** What is off in its repo and keeps it waiting; null when nothing is, or when its kind has left. */
  held_by: 'sync' | 'issues' | null;
}

/** GET /api/sync: what the project sends to GitHub, each repo whose own settings change that, and what is queued, the refused first. */
export interface ProjectSync extends SyncSends {
  /** Every kind there is to choose, in the engine's order. */
  kinds: SyncPush[];
  own_repos: RepoSync[];
  posts: QueuedPost[];
}

/** Saves the whole list of what tmb sends; `read` is the list the page read, as for the labels. */
export function useSyncSave() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { push: SyncPush[]; read: SyncPush[] }) => postJson('sync', body),
    onSuccess: () => refetchRecordReads(client),
  });
}

/** GET /api/theme: the project's Theme settings, each its own value or its default. */
export const readTheme = () => getJson<ThemeValues>('theme');

/** Saves one Theme setting to the project; a refusal comes back in the server's words, and no answer in the page's own. */
export async function saveTheme(key: ThemeSettingName, value: string): Promise<void> {
  try {
    await postJson('theme', { key, value });
  } catch (error) {
    throw error instanceof ApiError ? error : new Error('the dashboard server did not answer');
  }
}

/** GET /api/identity: the choice of account in force, which is the selected login, one of the project's `account` setting, or `all` for every account, where `account` is null as it is when none is set; every login to choose from; and the name of the machine the dashboard runs on. */
export type Identity = { account: string | null; all: boolean; logins: string[]; machine: string };
