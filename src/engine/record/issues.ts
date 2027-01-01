// Issues, their comments and pull requests' comments, and the word search over them and their tasks.
import { type Attribution, attributionColumns, attributionOf, authorName } from "./attribution.ts";
import type { Actor } from "./actor.ts";
import { type EventLog, actorOf } from "./event-log.ts";
import { flagOf, type Given, given, jsonOf } from "./remote-fields.ts";
import { PROJECT_FOLDER_PATH, repoIdOfPath } from "./repos.ts";
import { CATEGORY_OF_STATUS, CLOSED_ISSUE_STATUSES, type DocState, ISSUE_LINK_KINDS, ISSUE_LINK_STAGES, ISSUE_STATES, ISSUE_STATUSES, type IssueStatus, type PullRequestState, ISSUE_PRIORITIES, OPEN, STARTED, type IssueLinkKind, type IssueLinkStage, UNCERTAIN_STAGE, ValueError, assertOneOf } from "./values.ts";

export const SNIPPET_MAX = 200;
export const SEARCH_LIMIT_MAX = 50;
/** bm25's weight for a match in the title, against 1 in the body. */
const TITLE_WEIGHT = 10;
/** How many hits a search returns when it names no limit. */
export const SEARCH_LIMIT_DEFAULT = 10;
/** How many issues one page of a list holds when it names no limit, and the most it may hold. */
export const ISSUE_PAGE_DEFAULT = 50;
export const ISSUE_PAGE_MAX = 200;

export type IssueState = "open" | "closed";
/** A note and a decision are local; a comment is mirrored from the remote. */
export type CommentKind = "note" | "decision" | "comment";

/**
 * A live link between two issues (trustmybot/tmb#402): `issueId` is the issue it is on, `targetId` the one it points at.
 * `stage` is what a blocked_by link blocks, or uncertain when none is set (IP-13); null on every other kind.
 */
export type IssueLink = { id: string; issueId: string; kind: IssueLinkKind; targetId: string; stage: IssueLinkStage | typeof UNCERTAIN_STAGE | null; createdBy: Actor; createdAt: string };

/** What the record reads of an issue beyond its title and state (trustmybot/tmb#402). */
type IssueFacts = {
  /** urgent, high, medium or low; a value the syncer mirrored from the remote is kept as it is. */
  priority: string | null;
  /** The kind of work, such as bug or feature. */
  type: string | null;
  /** Its status in GitHub's words; a name the syncer mirrored that is off the list is kept as it is. Null on a mirrored issue not read since version 43. */
  status: string | null;
  /** The category GitHub puts its status in, such as started; one off tmb's list is kept as it is. Null with no status, and on a mirrored issue not read since version 49. */
  statusCategory: string | null;
  /** True while it is open and its status is in the category started, whatever the status's name. */
  active: boolean;
  labels: string[];
  /** Remote accounts it is assigned to. */
  assignees: string[];
  /** Its live links, both those on it and those pointing at it. */
  links: IssueLink[];
  /** True while one of its live blocked_by links points at an open issue. */
  blocked: boolean;
};

/** What the remote says of a mirrored issue beyond the record's own fields; each is left out when the remote gave none. */
type IssueOnRemote = Given<{
  /** The remote account that opened it, and that account's role there, as a comment's. */
  remoteAuthor: string | null;
  authorAssociation: string | null;
  remoteClosedAt: string | null;
  locked: boolean | null;
  lockReason: string | null;
  pinned: boolean | null;
  /** Whether a comment is pinned on it. */
  pinnedComment: boolean | null;
  linkedBranches: string[] | null;
  /** The count of each reaction by its name on the remote. */
  reactions: Record<string, number> | null;
  /** The remote's own count, sub-issues the record does not hold included. */
  subIssues: { total: number; completed: number } | null;
}>;

export type Issue = IssueFacts & IssueOnRemote & {
  id: string;
  title: string;
  body: string;
  state: IssueState;
  milestone: string | null;
  /** The repo it belongs to, by its `repos` row. */
  repoId: string;
  /** Where the issue lives on the remote; null while it is local. */
  remoteUrl: string | null;
  /** Its reference as a person reads it, owner/repo#N; null while it is local. */
  ref: string | null;
  /** When the syncer found the issue deleted or out of reach on the remote. */
  remoteGoneAt: string | null;
  /** As a comment's `author`. */
  author?: string;
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};

/** A milestone as an issue names it: its title and its description, "" when it has none. */
export type IssueMilestone = { title: string; description: string };
/** An issue as a list shows it: the body cut to a snippet. */
export type IssueSummary = IssueFacts & { id: string; ref: string | null; title: string; state: IssueState; milestone: string | null; snippet: string };
/** How a list of issues is ordered: by id, or by priority, urgent first, a value off the list after low, none last. */
export type IssueOrder = "id" | "priority";
/** One page of a list of issues, newest first, and how many issues the whole list holds. */
export type IssuePage = { issues: IssueSummary[]; total: number };

/** What the remote says of a mirrored comment beside its text; each is left out when the remote gave none, and those from `path` on are a review comment's. */
type CommentOnRemote = Given<{
  url: string | null;
  reactions: Record<string, number> | null;
  pinned: boolean | null;
  /** Whether it is hidden on the remote, and why. */
  minimized: boolean | null;
  minimizedReason: string | null;
  path: string | null;
  /** The line it is on; on several, the last, with the first in `startLine`. */
  line: number | null;
  startLine: number | null;
  side: string | null;
  startSide: string | null;
  /** Whether it is on a line or on the whole file. */
  subjectType: string | null;
  /** The number that ends the `url` of the comment it replies to, and of the review it belongs to. */
  replyTo: string | null;
  reviewId: string | null;
  /** The commit it is on now, and the one it was written on. */
  commit: string | null;
  originalCommit: string | null;
  threadResolved: boolean | null;
  threadResolvedBy: string | null;
  threadOutdated: boolean | null;
}>;

/** A comment on an issue, or on a pull request in its place (trustmybot/tmb#411): exactly one of the two is set. */
export type Comment = CommentOnRemote & {
  id: string;
  /** The issue it is on; null for a pull request's. */
  issueId: string | null;
  /** The pull request it is on; null for an issue's. */
  pullRequestId: string | null;
  kind: CommentKind;
  body: string;
  /** The remote account that wrote a mirrored comment. */
  remoteAuthor: string | null;
  /** That author's role on the remote, in the remote's words (OWNER, MEMBER, COLLABORATOR, NONE, ...); null when unknown, as on a comment mirrored before the role was kept. */
  authorAssociation: string | null;
  /** Whose decision it carries, such as `human` or `planner (Claude)`; left out when the record does not say. */
  author?: string;
  createdBy: Actor;
  createdAt: string;
};

/** A hit names its issue: the issue itself, a comment on it, or a task of it, by title or spec (trustmybot/tmb#406). */
export type IssueSearchHit = {
  kind: "issue" | "comment" | "task";
  id: string;
  issueId: string;
  /** The issue's reference, owner/repo#N; null while it is local. */
  ref: string | null;
  title: string;
  state: IssueState;
  snippet: string;
  /** How many more entries of this issue matched. */
  more: number;
};
/** A design document found by its title, purpose or body (trustmybot/tmb#302): it names no issue, and its title and state are its own. */
export type DocSearchHit = {
  kind: "doc";
  id: string;
  issueId: null;
  title: string;
  state: DocState;
  snippet: string;
  /** Always 0: an entry with no issue is its own hit. */
  more: number;
};
/**
 * A comment on a pull request (trustmybot/tmb#411): it names no issue, and reads its pull
 * request's address as its title and its pull request's state.
 */
export type PullRequestCommentHit = {
  kind: "comment";
  id: string;
  issueId: null;
  pullRequestId: string;
  title: string;
  state: PullRequestState;
  snippet: string;
  /** Always 0: an entry with no issue is its own hit. */
  more: number;
};
/**
 * A review of a pull request, found by its body. It names its pull request, and the issue that pull request
 * is on, the oldest when it is on several; with none, `issueId` is null and it reads its pull request's
 * address as its title and its pull request's state, as a pull request's comment does.
 */
export type PullRequestReviewHit = {
  kind: "pull_request_review";
  id: string;
  pullRequestId: string;
  /** The remote account that wrote it, and that account's role there; null when the remote names none. */
  remoteAuthor: string | null;
  authorAssociation: string | null;
  snippet: string;
  more: number;
} & ({ issueId: string; ref: string | null; title: string; state: IssueState } | { issueId: null; title: string; state: PullRequestState });
export type SearchHit = IssueSearchHit | DocSearchHit | PullRequestCommentHit | PullRequestReviewHit;

/** `id` is for a record copied from elsewhere, such as a migration, that keeps an id made for it beforehand. */
/** The facts the record sets on an issue as well as the remote (trustmybot/tmb#402); null clears one. */
export type IssueFields = { priority?: string | null; type?: string | null; labels?: string[]; assignees?: string[]; repoId?: string };
/**
 * `milestone` names a milestone by its title: the record sets `milestone_id` to the `milestones` row of
 * the issue's repo with that title, made with no remote when there is none; null clears it.
 */
export type NewIssue = IssueFields & { id?: string; title: string; body?: string; milestone?: string | null; attribution?: Attribution | null };
/**
 * `state` and `status` always agree (state_reason with them): `status` alone sets the state by its group and the reason;
 * `state` alone sets the status, done or backlog; the two together must agree.
 */
export type IssueChanges = IssueFields & { title?: string; body?: string; state?: IssueState; status?: IssueStatus; milestone?: string | null; attribution?: Attribution };
/** A note or a decision on an issue, or on a pull request in its place: exactly one of `issueId` and `pullRequestId` (trustmybot/tmb#411). */
export type NewComment = { id?: string; issueId?: string; pullRequestId?: string; kind: Exclude<CommentKind, "comment">; body: string; attribution?: Attribution | null };

export type AttributionRow = { decided_by: string | null; agent_family: string | null };

type IssueRow = AttributionRow & {
  id: string;
  title: string;
  body: string;
  state: IssueState;
  milestone: string | null;
  priority: string | null;
  type: string | null;
  status: string | null;
  status_category: string | null;
  labels: string;
  assignees: string;
  repo_id: string;
  remote_url: string | null;
  remote_gone_at: string | null;
  remote_author: string | null;
  author_association: string | null;
  remote_closed_at: string | null;
  locked: number | null;
  lock_reason: string | null;
  pinned: number | null;
  pinned_comment: number | null;
  linked_branches: string | null;
  reactions: string | null;
  sub_issues: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};
type SummaryRow = Pick<IssueRow, "id" | "title" | "state" | "milestone" | "body" | "priority" | "type" | "status" | "status_category" | "labels" | "assignees" | "remote_url">;
type LinkRow = { id: string; issue_id: string; kind: IssueLinkKind; target_id: string; stage: IssueLinkStage | null; created_by: string; created_at: string };
type CommentRow = AttributionRow & { id: string; issue_id: string | null; pull_request_id: string | null; kind: CommentKind; body: string; remote_author: string | null; author_association: string | null; created_by: string; created_at: string } & {
  url: string | null;
  reactions: string | null;
  pinned: number | null;
  minimized: number | null;
  minimized_reason: string | null;
  path: string | null;
  line: number | null;
  start_line: number | null;
  side: string | null;
  start_side: string | null;
  subject_type: string | null;
  reply_to: string | null;
  remote_review_id: string | null;
  commit_sha: string | null;
  original_commit_sha: string | null;
  thread_resolved: number | null;
  thread_resolved_by: string | null;
  thread_outdated: number | null;
};

/** An issue's milestone by name: the title of the `milestones` row its `milestone_id` points at. */
const ISSUE_COLUMNS =
  "issues.id, issues.title, issues.body, issues.state, milestones.title AS milestone, issues.priority, issues.type, issues.status, issues.status_category, issues.labels, issues.assignees, issues.repo_id, issues.remote_url, issues.remote_gone_at, issues.remote_author, issues.author_association, issues.remote_closed_at, issues.locked, issues.lock_reason, issues.pinned, issues.pinned_comment, issues.linked_branches, issues.reactions, issues.sub_issues, issues.created_by, issues.created_at, issues.updated_at, issues.decided_by, issues.agent_family";
const SUMMARY_COLUMNS =
  "issues.id, issues.title, issues.state, milestones.title AS milestone, issues.body, issues.priority, issues.type, issues.status, issues.status_category, issues.labels, issues.assignees, issues.remote_url";
const ISSUES_FROM = "issues LEFT JOIN milestones ON milestones.id = issues.milestone_id";
/** Priority order: the list's values in order, then a value off it, then none. */
const PRIORITY_RANK = `CASE ${ISSUE_PRIORITIES.map((priority, rank) => `WHEN issues.priority = '${priority}' THEN ${rank}`).join(" ")} WHEN issues.priority IS NOT NULL THEN ${ISSUE_PRIORITIES.length} ELSE ${ISSUE_PRIORITIES.length + 1} END`;

/**
 * When an issue was opened: on its remote for a mirrored one, else in the record. A first import
 * writes rows in the order the remote sent them, so `id` alone does not say which came first.
 */
const ISSUE_OPENED = "COALESCE(issues.remote_created_at, issues.created_at)";
/** When an issue was first written: on its remote for one read from there, in the record for one posted later. */
const ISSUE_WRITTEN = "min(COALESCE(issues.remote_created_at, issues.created_at), issues.created_at)";
/** When a comment was written: on its remote for a mirrored one, else in the record. */
const COMMENT_OPENED = "COALESCE(remote_created_at, created_at)";

/** The ORDER BY of a list: by when each issue was opened, in the direction given, or priority first and then that. `id` breaks ties. */
function orderBy(order: IssueOrder, direction: "ASC" | "DESC"): string {
  const opened = `${ISSUE_OPENED} ${direction}, issues.id ${direction}`;
  return order === "priority" ? `${PRIORITY_RANK}, ${opened}` : opened;
}

/** Refuses a list that is not of texts; `what` names the field for the message. */
function assertTexts(what: string, value: unknown): void {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new ValueError(`an issue's ${what} must be a list of non-blank texts, got ${JSON.stringify(value)}`);
  }
}

/** The event data of the facts given, checked; a field left out is not in it. */
function factsData(fields: IssueFields): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (fields.priority !== undefined) data.priority = fields.priority;
  if (fields.type !== undefined) {
    if (fields.type !== null && (typeof fields.type !== "string" || fields.type.trim() === "")) throw new ValueError(`an issue's type must be a non-blank text or null, got ${JSON.stringify(fields.type)}`);
    data.type = fields.type;
  }
  if (fields.labels !== undefined) {
    assertTexts("labels", fields.labels);
    data.labels = fields.labels;
  }
  if (fields.assignees !== undefined) {
    assertTexts("assignees", fields.assignees);
    data.assignees = fields.assignees;
  }
  if (fields.repoId !== undefined) data.repo_id = fields.repoId;
  return data;
}

/**
 * The common table expressions that end in `review_issues`: each pull request a review in `matched` is on, with the
 * issue the review leads to, the oldest of the issues `pullRequestsOfIssue` gives that pull request for; one on no
 * issue has no row. Read when the search runs, since a pull request may be linked to its work after its review is
 * written, and read once for all the matches: `numbered` holds each mirrored issue by the number that ends its
 * address, so a closed number finds its issue by equality instead of comparing every address.
 */
const REVIEW_ISSUES = `reviewed AS MATERIALIZED (
           SELECT DISTINCT r.pull_request_id FROM matched CROSS JOIN pull_request_reviews r ON r.id = matched.record_id
            WHERE matched.record_kind = 'pull_request_review'
         ), numbered AS MATERIALIZED (
           SELECT id, remote, substr(remote_url, length(rtrim(remote_url, '0123456789')) + 1) AS number FROM issues
            WHERE rtrim(remote_url, '0123456789') LIKE '%/issues/' AND EXISTS (SELECT 1 FROM reviewed)
         ), closed AS MATERIALIZED (
           SELECT p.id AS pull_request_id, p.remote, CAST(c.value AS TEXT) AS number
             FROM reviewed CROSS JOIN pull_requests p ON p.id = reviewed.pull_request_id CROSS JOIN json_each(p.closes) c
         ), review_issues AS MATERIALIZED (
           SELECT pull_request_id, min(issue_id) AS issue_id FROM (
             SELECT reviewed.pull_request_id, t.issue_id
               FROM reviewed CROSS JOIN pull_requests p ON p.id = reviewed.pull_request_id CROSS JOIN tasks t ON t.id = p.task_id
             UNION ALL
             SELECT reviewed.pull_request_id, t.issue_id
               FROM reviewed CROSS JOIN pull_requests p ON p.id = reviewed.pull_request_id CROSS JOIN tasks t ON t.feature_id = p.feature_id
             UNION ALL
             SELECT closed.pull_request_id, numbered.id FROM closed JOIN numbered ON numbered.number = closed.number AND numbered.remote = closed.remote
           ) GROUP BY pull_request_id
         )`;

/** A GitHub-style issue address: https://host/owner/repo/issues/N. */
const ISSUE_ADDRESS = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/issues\/(\d+)$/;

/** The reference a person reads for an issue at this remote address, owner/repo#N; null for a local issue or an address of another shape. */
export function issueRefOf(remoteUrl: string | null): string | null {
  const found = remoteUrl === null ? null : ISSUE_ADDRESS.exec(remoteUrl);
  return found ? `${found[1]}/${found[2]}#${found[3]}` : null;
}

/**
 * The assignees of an issue that is someone else's, or null when it is the user's: it is someone
 * else's when the project's account is set, it has an assignee, and none of its assignees is one of
 * `logins`, the account's in lower case. Logins compare case-insensitively, as GitHub's do (trustmybot/tmb#411).
 */
export function othersAssignees(assignees: readonly string[], logins: ReadonlySet<string> | null): string[] | null {
  if (logins === null || assignees.length === 0) return null;
  return assignees.some((login) => logins.has(login.toLowerCase())) ? null : [...assignees];
}

/** Flattens whitespace and cuts text to at most SNIPPET_MAX characters, marking a cut with an ellipsis. */
export function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length <= SNIPPET_MAX ? flat : `${chars.slice(0, SNIPPET_MAX - 1).join("")}…`;
}

/**
 * Quotes each word so user text can never be read as FTS5 query syntax; a row matches any of them.
 * A word repeated across the phrasings, whatever its case or punctuation, is kept once, so bm25
 * counts it once.
 */
function toMatchQuery(queries: readonly string[]): string | null {
  const words = new Map<string, string>();
  for (const word of queries.join(" ").split(/\s+/)) {
    const tokens = word.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)?.join(" ");
    if (tokens !== undefined && /[\p{L}\p{N}]/u.test(word)) words.set(tokens, `"${word.replace(/"/g, '""')}"`);
  }
  return words.size > 0 ? [...words.values()].join(" OR ") : null;
}

function toLink(row: LinkRow): IssueLink {
  const stage = row.kind === "blocked_by" ? (row.stage ?? UNCERTAIN_STAGE) : null;
  return { id: row.id, issueId: row.issue_id, kind: row.kind, targetId: row.target_id, stage, createdBy: actorOf(row.created_by), createdAt: row.created_at };
}

/** An issue's links and whether it is blocked, by its id. */
type Linked = { links: Map<string, IssueLink[]>; blocked: Set<string> };

const isActive = (row: Pick<IssueRow, "state" | "status_category">): boolean => row.state === OPEN && row.status_category === STARTED;

/** The columns of an entry that says whose decision it carries; none for one that does not. */
const decidedBy = (attribution: Attribution | null | undefined) => (attribution == null ? {} : attributionColumns(attribution));

/** The `author` field of a row that says whose decision it carries; nothing for one that does not. */
export function authorField(row: AttributionRow): { author?: string } {
  const read = attributionOf(row);
  return read === null ? {} : { author: authorName(read) };
}

function toIssue(row: IssueRow, linked: Linked): Issue {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    state: row.state,
    milestone: row.milestone,
    repoId: row.repo_id,
    priority: row.priority,
    type: row.type,
    status: row.status,
    statusCategory: row.status_category,
    active: isActive(row),
    labels: JSON.parse(row.labels) as string[],
    assignees: JSON.parse(row.assignees) as string[],
    links: linked.links.get(row.id) ?? [],
    blocked: linked.blocked.has(row.id),
    remoteUrl: row.remote_url,
    ref: issueRefOf(row.remote_url),
    remoteGoneAt: row.remote_gone_at,
    ...given({
      remoteAuthor: row.remote_author,
      authorAssociation: row.author_association,
      remoteClosedAt: row.remote_closed_at,
      locked: flagOf(row.locked),
      lockReason: row.lock_reason,
      pinned: flagOf(row.pinned),
      pinnedComment: flagOf(row.pinned_comment),
      linkedBranches: jsonOf<string[]>(row.linked_branches),
      reactions: jsonOf<Record<string, number>>(row.reactions),
      subIssues: jsonOf<{ total: number; completed: number }>(row.sub_issues),
    }),
    ...authorField(row),
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSummary({ body, labels, assignees, remote_url, status_category, ...row }: SummaryRow, linked: Linked): IssueSummary {
  return {
    ...row,
    statusCategory: status_category,
    active: isActive({ state: row.state, status_category }),
    ref: issueRefOf(remote_url),
    snippet: clip(body),
    labels: JSON.parse(labels) as string[],
    assignees: JSON.parse(assignees) as string[],
    links: linked.links.get(row.id) ?? [],
    blocked: linked.blocked.has(row.id),
  };
}

/**
 * Refuses a comment's data unless it names exactly one of an issue and a pull request, and a
 * pull request it names is in the record (trustmybot/tmb#411). An issue it names is checked by its link.
 */
export function assertCommentParent(log: EventLog, data: Record<string, unknown>): void {
  const issueId = data.issue_id ?? null;
  const pullRequestId = data.pull_request_id ?? null;
  if ((issueId === null) === (pullRequestId === null)) {
    const got = issueId === null ? "neither" : `both issue ${JSON.stringify(issueId)} and pull request ${JSON.stringify(pullRequestId)}`;
    throw new ValueError(`a comment is on an issue or on a pull request, exactly one of the two, got ${got}`);
  }
  if (pullRequestId !== null && (typeof pullRequestId !== "string" || log.db.query("SELECT 1 FROM pull_requests WHERE id = ?").get(pullRequestId) === null)) {
    throw new ValueError(`no pull request ${JSON.stringify(pullRequestId)} in the record`);
  }
}

function toComment(row: CommentRow): Comment {
  return {
    id: row.id,
    issueId: row.issue_id,
    pullRequestId: row.pull_request_id,
    kind: row.kind,
    body: row.body,
    remoteAuthor: row.remote_author,
    authorAssociation: row.author_association,
    ...given({
      url: row.url,
      reactions: jsonOf<Record<string, number>>(row.reactions),
      pinned: flagOf(row.pinned),
      minimized: flagOf(row.minimized),
      minimizedReason: row.minimized_reason,
      path: row.path,
      line: row.line,
      startLine: row.start_line,
      side: row.side,
      startSide: row.start_side,
      subjectType: row.subject_type,
      replyTo: row.reply_to,
      reviewId: row.remote_review_id,
      commit: row.commit_sha,
      originalCommit: row.original_commit_sha,
      threadResolved: flagOf(row.thread_resolved),
      threadResolvedBy: row.thread_resolved_by,
      threadOutdated: flagOf(row.thread_outdated),
    }),
    ...authorField(row),
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
  };
}

export class IssueRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Makes an issue; a priority the record sets is on the list, and a repo it names exists. Every issue
   * names a repo: one given no repo names the record's only repo, else, in a record that holds no repo
   * yet, the project folder's, made on first use; a record of several repos refuses it (trustmybot/tmb#466).
   */
  createIssue(actor: Actor, issue: NewIssue): string {
    this.assertRepo(issue.repoId);
    return this.log.transaction(() => {
      const repoId = issue.repoId ?? this.defaultRepo(actor);
      const facts = factsData({ ...issue, repoId });
      const milestone = issue.milestone == null ? {} : { milestone_id: this.milestoneIdOf(actor, repoId, issue.milestone) };
      return this.log.create(actor, "issue", { title: issue.title, body: issue.body ?? "", status: "backlog", status_category: CATEGORY_OF_STATUS.backlog, ...milestone, ...facts, ...decidedBy(issue.attribution) }, issue.id);
    });
  }

  updateIssue(actor: Actor, id: string, changes: IssueChanges): void {
    const { priority, type, labels, assignees, repoId, milestone, state, status, attribution, ...rest } = changes;
    const facts = factsData({ priority, type, labels, assignees, repoId });
    this.assertRepo(facts.repo_id);
    this.log.transaction(() => {
      const data: Record<string, unknown> = { ...rest, ...facts, ...this.stateAndStatus(id, state, status), ...decidedBy(attribution) };
      if (milestone === null) data.milestone_id = null;
      else if (milestone === undefined && repoId !== undefined) {
        // An issue given a repo takes that repo's milestone of its milestone's title, made if none.
        const held = this.milestoneOf(id);
        if (held !== null) data.milestone_id = this.milestoneIdOf(actor, repoId, held.title);
      } else if (milestone !== undefined) {
        const held = this.log.db.query("SELECT repo_id FROM issues WHERE id = ?").get(id) as { repo_id: string } | null;
        if (held === null) throw new ValueError(`no issue ${id} in the record`);
        data.milestone_id = this.milestoneIdOf(actor, repoId === undefined ? held.repo_id : repoId, milestone);
      }
      // A state or status the issue holds already is no change; an update that names nothing else is a no-op, not a refusal.
      if (Object.keys(data).length === 0 && (state !== undefined || status !== undefined)) return;
      this.log.update(actor, "issue", id, data);
    });
  }

  /**
   * The state, state_reason and status an update sets, so the three agree after it, leaving out what the issue holds
   * already; a status it sets always brings its status_category. An issue the record does not hold yields nothing, and the write refuses it.
   */
  private stateAndStatus(id: string, state: IssueState | undefined, status: IssueStatus | undefined): Record<string, unknown> {
    if (state === undefined && status === undefined) return {};
    if (state !== undefined) assertOneOf("an issue's state", ISSUE_STATES, state);
    if (status !== undefined) assertOneOf("an issue's status", ISSUE_STATUSES, status);
    const held = this.log.db.query("SELECT state, state_reason, status, status_category FROM issues WHERE id = ?").get(id) as { state: IssueState; state_reason: string | null; status: string | null; status_category: string | null } | null;
    if (held === null) return state === undefined ? {} : { state };
    const closes = (word: IssueStatus): boolean => (CLOSED_ISSUE_STATUSES as readonly string[]).includes(word);
    let after: { state: IssueState; state_reason: string | null; status: IssueStatus };
    if (status !== undefined) {
      const inferred = closes(status) ? "closed" : "open";
      if (state !== undefined && state !== inferred) throw new ValueError(`an issue's state ${state} and status ${status} disagree: status ${status} is ${inferred}`);
      after = { state: inferred, state_reason: closes(status) ? (status === "done" ? "completed" : status) : null, status };
    } else if (state === held.state) {
      return {};
    } else {
      after = state === "closed" ? { state, state_reason: "completed", status: "done" } : { state: "open", state_reason: null, status: "backlog" };
    }
    const changes: Record<string, unknown> = {};
    for (const column of ["state", "state_reason", "status"] as const) if (after[column] !== held[column]) changes[column] = after[column];
    if (changes.status !== undefined || held.status_category !== CATEGORY_OF_STATUS[after.status]) changes.status_category = CATEGORY_OF_STATUS[after.status];
    return changes;
  }

  getIssue(id: string): Issue | null {
    const row = this.log.db.query(`SELECT ${ISSUE_COLUMNS} FROM ${ISSUES_FROM} WHERE issues.id = ?`).get(id) as IssueRow | null;
    return row ? toIssue(row, this.linked([row.id])) : null;
  }

  /** The issues of these ids that the record holds, oldest first. */
  issuesById(ids: readonly string[]): Issue[] {
    const rows = this.log.db.query(`SELECT ${ISSUE_COLUMNS} FROM ${ISSUES_FROM} WHERE issues.id IN (SELECT value FROM json_each(?)) ORDER BY issues.id`).all(JSON.stringify(ids)) as IssueRow[];
    const linked = this.linked(rows.map(({ id }) => id));
    return rows.map((row) => toIssue(row, linked));
  }

  /** The issues below one by live parent links, at any depth, each with the issue right above it and when it was first written; never the issue itself. */
  subIssuesOf(issueId: string): { id: string; parentId: string; writtenAt: string }[] {
    return this.log.db
      .query(
        `WITH RECURSIVE below(id, parentId) AS (
           SELECT issue_id, target_id FROM issue_links WHERE kind = 'parent' AND removed_at IS NULL AND target_id = ?1
           UNION SELECT issue_id, target_id FROM issue_links JOIN below ON target_id = below.id WHERE kind = 'parent' AND removed_at IS NULL
         ) SELECT below.id, parentId, ${ISSUE_WRITTEN} AS writtenAt FROM below JOIN issues ON issues.id = below.id WHERE below.id <> ?1 ORDER BY below.id, parentId`,
      )
      .all(issueId) as { id: string; parentId: string; writtenAt: string }[];
  }

  /** The title and the body of every issue, with its repo and when it was first written. */
  issueTexts(): { id: string; repoId: string | null; title: string; body: string; writtenAt: string }[] {
    return this.log.db.query(`SELECT id, repo_id AS repoId, title, body, ${ISSUE_WRITTEN} AS writtenAt FROM issues`).all() as { id: string; repoId: string | null; title: string; body: string; writtenAt: string }[];
  }

  /** Those of these issues, comments and tasks whose text, a task's being its spec, the record saw change after the record `since` was made. */
  rewrittenSince(ids: readonly string[], since: string): Set<string> {
    const rows = this.log.db
      .query(
        `SELECT DISTINCT record_id AS id FROM events WHERE type = 'updated' AND id > ?2 AND record_id IN (SELECT value FROM json_each(?1))
           AND (json_type(data, '$.spec') IS NOT NULL OR json_type(data, '$.body') IS NOT NULL OR (record_kind = 'issue' AND json_type(data, '$.title') IS NOT NULL))`,
      )
      .all(JSON.stringify(ids), since) as { id: string }[];
    return new Set(rows.map(({ id }) => id));
  }

  /** The text of every decision and note; `repoId` is the repo of the pull request it is on, null for one on an issue. */
  entryTexts(): { id: string; issueId: string | null; repoId: string | null; body: string }[] {
    return this.log.db
      .query("SELECT comments.id, issue_id AS issueId, pull_requests.repo_id AS repoId, comments.body FROM comments LEFT JOIN pull_requests ON pull_requests.id = comments.pull_request_id WHERE kind IN ('decision', 'note')")
      .all() as { id: string; issueId: string | null; repoId: string | null; body: string }[];
  }

  /** The issues above one by its live parent links, nearest first: each issue once, at most `depth` levels; empty when it has none. */
  parentsOf(issueId: string, depth: number): Issue[] {
    const parents: Issue[] = [];
    const seen = new Set([issueId]);
    let current = this.getIssue(issueId);
    while (current !== null && parents.length < depth) {
      const childId = current.id;
      const link = current.links.find((live) => live.issueId === childId && live.kind === "parent");
      current = link === undefined || seen.has(link.targetId) ? null : this.getIssue(link.targetId);
      if (current === null) break;
      seen.add(current.id);
      parents.push(current);
    }
    return parents;
  }

  /** The milestone an issue names, with its description, or null when it names none or does not exist. */
  milestoneOf(issueId: string): IssueMilestone | null {
    return this.log.db
      .query("SELECT milestones.title AS title, milestones.description AS description FROM issues JOIN milestones ON milestones.id = issues.milestone_id WHERE issues.id = ?")
      .get(issueId) as IssueMilestone | null;
  }

  /** The issues in the state given, or all, oldest first, or by priority when `order` says so. */
  listIssues(filter: { state?: IssueState; order?: IssueOrder } = {}): IssueSummary[] {
    const where = filter.state === undefined ? "" : "WHERE issues.state = ?";
    const parameters = filter.state === undefined ? [] : [filter.state];
    const rows = this.log.db.query(`SELECT ${SUMMARY_COLUMNS} FROM ${ISSUES_FROM} ${where} ORDER BY ${orderBy(filter.order ?? "id", "ASC")}`).all(...parameters) as SummaryRow[];
    return this.summaries(rows);
  }

  /**
   * One page of the issues in the state given, or all, newest first, or by priority and then newest
   * first when `order` says so. `repo` keeps only the issues of the repo it names as tools name it (its
   * workspace name, null for the project folder);
   * `milestone` keeps only those whose milestone has that title, of that repo when `repo` is given.
   */
  pageIssues(filter: { state?: IssueState; status?: IssueStatus; limit: number; offset: number; order?: IssueOrder; repo?: string | null; milestone?: string }): IssuePage {
    const conditions: string[] = [];
    const parameters: string[] = [];
    if (filter.state !== undefined) {
      conditions.push("issues.state = ?");
      parameters.push(filter.state);
    }
    if (filter.status !== undefined) {
      conditions.push("issues.status = ?");
      parameters.push(filter.status);
    }
    if (filter.milestone !== undefined) {
      conditions.push("milestones.title = ?");
      parameters.push(filter.milestone);
    }
    const whereOf = (extra: string[], extraParameters: string[]) => {
      const all = [...conditions, ...extra];
      return { where: all.length === 0 ? "" : `WHERE ${all.join(" AND ")}`, parameters: [...parameters, ...extraParameters] };
    };
    const scoped =
      filter.repo === undefined
        ? whereOf([], [])
        : whereOf(
            [
              "issues.repo_id IN (SELECT id FROM repos WHERE path = ?)",
              ...(filter.milestone === undefined ? [] : ["milestones.repo_id = issues.repo_id"]),
            ],
            [filter.repo ?? PROJECT_FOLDER_PATH],
          );
    const { n } = this.log.db.query(`SELECT count(*) AS n FROM ${ISSUES_FROM} ${scoped.where}`).get(...scoped.parameters) as { n: number };
    const rows = this.log.db
      .query(`SELECT ${SUMMARY_COLUMNS} FROM ${ISSUES_FROM} ${scoped.where} ORDER BY ${orderBy(filter.order ?? "id", "DESC")} LIMIT ? OFFSET ?`)
      .all(...scoped.parameters, filter.limit, filter.offset) as SummaryRow[];
    return { issues: this.summaries(rows), total: n };
  }

  /**
   * Links `issueId` to `targetId` (trustmybot/tmb#402). A link that is live already is kept as it is,
   * but takes `stage` when one is given, and one removed before is brought back with `stage`, or none.
   * Refused for a link to itself, an issue the record does not hold, a blocked_by whose target is
   * blocked by this issue already, and a stage on a link that is not blocked_by (IP-13).
   */
  linkIssues(issueId: string, kind: IssueLinkKind, targetId: string, actor: Actor, stage?: IssueLinkStage): string {
    assertOneOf("an issue link's kind", ISSUE_LINK_KINDS, kind);
    if (stage !== undefined) {
      assertOneOf("a blocked_by link's stage", ISSUE_LINK_STAGES, stage);
      if (kind !== "blocked_by") throw new ValueError(`a stage is set on a blocked_by link only, got stage ${stage} on a ${kind} link from ${issueId} to ${targetId}`);
    }
    return this.log.transaction(() => {
      if (issueId === targetId) throw new ValueError(`an issue cannot link to itself: ${issueId}`);
      for (const id of [issueId, targetId]) {
        if (this.log.db.query("SELECT 1 FROM issues WHERE id = ?").get(id) === null) throw new ValueError(`no issue ${id} in the record`);
      }
      if (kind === "blocked_by" && this.liveLink(targetId, "blocked_by", issueId) !== null) {
        throw new ValueError(`issue ${targetId} is blocked by issue ${issueId} already, so ${issueId} cannot be blocked by it: two issues never block each other`);
      }
      const row = this.log.db.query("SELECT id, removed_at, stage FROM issue_links WHERE issue_id = ? AND kind = ? AND target_id = ?").get(issueId, kind, targetId) as
        | { id: string; removed_at: string | null; stage: IssueLinkStage | null }
        | null;
      if (row === null) return this.log.create(actor, "issue_link", { issue_id: issueId, kind, target_id: targetId, ...(stage === undefined ? {} : { stage }) });
      if (row.removed_at !== null) this.log.update(actor, "issue_link", row.id, { removed_at: null, stage: stage ?? null });
      else if (stage !== undefined && stage !== row.stage) this.log.update(actor, "issue_link", row.id, { stage });
      return row.id;
    });
  }

  /** Removes the live link; its row stays, with the time it was removed. Refused when there is no such live link. */
  unlinkIssues(issueId: string, kind: IssueLinkKind, targetId: string, actor: Actor): void {
    assertOneOf("an issue link's kind", ISSUE_LINK_KINDS, kind);
    this.log.transaction(() => {
      const id = this.liveLink(issueId, kind, targetId);
      if (id === null) throw new ValueError(`issue ${issueId} has no live ${kind} link to issue ${targetId}`);
      this.log.update(actor, "issue_link", id, { removed_at: this.log.now() });
    });
  }

  private liveLink(issueId: string, kind: IssueLinkKind, targetId: string): string | null {
    const row = this.log.db.query("SELECT id FROM issue_links WHERE issue_id = ? AND kind = ? AND target_id = ? AND removed_at IS NULL").get(issueId, kind, targetId) as { id: string } | null;
    return row?.id ?? null;
  }

  /**
   * The `milestones` row of the repo `repoId` names titled `title`, mirrored or not; one is made with
   * no remote when the repo has none by that title.
   */
  private milestoneIdOf(actor: Actor, repoId: string, title: string): string {
    if (title.trim() === "") throw new ValueError(`a milestone's title must be non-blank, got ${JSON.stringify(title)}`);
    const held = this.log.db.query("SELECT id FROM milestones WHERE repo_id = ? AND title = ?").get(repoId, title) as { id: string } | null;
    return held?.id ?? this.log.create(actor, "milestone", { title, state: "open", repo_id: repoId });
  }

  /**
   * The repo of an issue given none: the record's only repo; in a record with no repo yet, the project
   * folder's, made here. A record of several repos cannot say which, so that is refused, naming them.
   */
  private defaultRepo(actor: Actor): string {
    const rows = this.log.db.query("SELECT id, path FROM repos ORDER BY path").all() as { id: string; path: string }[];
    if (rows.length === 1) return rows[0]!.id;
    if (rows.length === 0) return repoIdOfPath(this.log, actor, PROJECT_FOLDER_PATH);
    throw new ValueError(`the record holds ${rows.length} repos (${rows.map((row) => row.path).join(", ")}); name the one this issue is of with repo`);
  }

  private assertRepo(repoId: unknown): void {
    if (repoId === undefined) return;
    if (typeof repoId !== "string" || this.log.db.query("SELECT 1 FROM repos WHERE id = ?").get(repoId) === null) {
      throw new ValueError(`an issue's repo must be a repos row the record holds, got ${JSON.stringify(repoId)}`);
    }
  }

  private summaries(rows: SummaryRow[]): IssueSummary[] {
    const linked = this.linked(rows.map((row) => row.id));
    return rows.map((row) => toSummary(row, linked));
  }

  /** The live links on or to each of these issues, oldest first, and which of them a live blocked_by to an open issue blocks. */
  private linked(ids: string[]): Linked {
    const links = new Map<string, IssueLink[]>();
    const blocked = new Set<string>();
    if (ids.length === 0) return { links, blocked };
    const list = JSON.stringify(ids);
    const rows = this.log.db
      .query(
        `SELECT id, issue_id, kind, target_id, stage, created_by, created_at FROM issue_links
          WHERE removed_at IS NULL AND (issue_id IN (SELECT value FROM json_each(?1)) OR target_id IN (SELECT value FROM json_each(?1))) ORDER BY id`,
      )
      .all(list) as LinkRow[];
    const wanted = new Set(ids);
    for (const row of rows) {
      const link = toLink(row);
      for (const id of new Set([row.issue_id, row.target_id])) {
        if (wanted.has(id)) links.set(id, [...(links.get(id) ?? []), link]);
      }
    }
    const blockedRows = this.log.db
      .query(
        `SELECT DISTINCT issue_links.issue_id AS id FROM issue_links JOIN issues AS target ON target.id = issue_links.target_id
          WHERE issue_links.kind = 'blocked_by' AND issue_links.removed_at IS NULL AND target.state = 'open'
            AND issue_links.issue_id IN (SELECT value FROM json_each(?))`,
      )
      .all(list) as { id: string }[];
    for (const row of blockedRows) blocked.add(row.id);
    return { links, blocked };
  }

  /** A note or a decision on an issue or a pull request, exactly one; a comment comes only from the remote, through the syncer. */
  appendComment(actor: Actor, comment: NewComment): string {
    if (comment.kind !== "note" && comment.kind !== "decision") throw new ValueError(`a comment appended in the record is a note or a decision, got ${JSON.stringify(comment.kind)}`);
    const parent = comment.pullRequestId === undefined ? {} : { pull_request_id: comment.pullRequestId };
    const data = { ...(comment.issueId === undefined ? {} : { issue_id: comment.issueId }), ...parent, kind: comment.kind, body: comment.body, ...decidedBy(comment.attribution) };
    assertCommentParent(this.log, data);
    return this.log.create(actor, "comment", data, comment.id);
  }

  /** The pull request's comments, oldest first (trustmybot/tmb#411). */
  listPullRequestComments(pullRequestId: string): Comment[] {
    const rows = this.log.db.query(`SELECT * FROM comments WHERE pull_request_id = ? ORDER BY ${COMMENT_OPENED}, id`).all(pullRequestId) as CommentRow[];
    return rows.map(toComment);
  }

  /** The issue's comments, oldest first. */
  listComments(issueId: string): Comment[] {
    const rows = this.log.db.query(`SELECT * FROM comments WHERE issue_id = ? ORDER BY ${COMMENT_OPENED}, id`).all(issueId) as CommentRow[];
    return rows.map(toComment);
  }

  /** The comments, notes and decisions of these ids that the record holds, oldest first. */
  commentsById(ids: readonly string[]): Comment[] {
    const rows = this.log.db.query("SELECT * FROM comments WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id").all(JSON.stringify(ids)) as CommentRow[];
    return rows.map(toComment);
  }

  /** The newest decision on an issue, or null when it has none. */
  newestDecision(issueId: string): Comment | null {
    // Id order is right here: decisions are local, and a note an older tmb published has no `remote_created_at`.
    const row = this.log.db
      .query("SELECT * FROM comments WHERE issue_id = ? AND kind = 'decision' ORDER BY id DESC LIMIT 1")
      .get(issueId) as CommentRow | null;
    return row ? toComment(row) : null;
  }

  /**
   * Ranked snippets from issue titles and bodies, comment bodies, task titles and specs, doc
   * titles, purposes and bodies, and pull request review bodies. A pull request's comment names its
   * pull request, not an issue; a review names both, the issue its pull request is on when it is on one.
   * An entry matches any word of any phrasing; bm25 ranks them, a title match well above a body one.
   * An issue answers one hit, its best entry, with `more` counting its other matches.
   */
  search(query: string | readonly string[], limit = SEARCH_LIMIT_DEFAULT): SearchHit[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_LIMIT_MAX) {
      throw new RangeError(`search limit must be an integer from 1 to ${SEARCH_LIMIT_MAX}, got ${limit}`);
    }
    const match = toMatchQuery(typeof query === "string" ? [query] : query);
    if (match === null) return [];
    // One hit per issue: its best-ranked entry. An entry with no issue is a group of its own. The limit
    // applies after the grouping, so it is filled whenever enough issues match. `matched` is materialized
    // because FTS5's bm25 cannot be called from a query with window functions. snippet() is costly, so it
    // runs only for the picked hits, which go back to `search` under the same MATCH; CROSS JOIN keeps
    // `picked` the outer loop. `matched` takes what an entry names from `search_entries`, as `search` would read its texts too.
    const rows = this.log.db
      .query(
        `WITH matched AS MATERIALIZED (
           SELECT e.entry, e.record_kind, e.record_id, e.issue_id,
                  bm25(search, 0.0, 0.0, 0.0, ${TITLE_WEIGHT}, 1.0) AS score
             FROM search CROSS JOIN search_entries AS e ON e.entry = search.rowid WHERE search MATCH ?1
         ), ${REVIEW_ISSUES}, linked AS (
           SELECT matched.entry, matched.record_kind, matched.record_id, matched.score, coalesce(matched.issue_id, review_issues.issue_id) AS issue_id
             FROM matched LEFT JOIN pull_request_reviews r ON matched.record_kind = 'pull_request_review' AND r.id = matched.record_id
                  LEFT JOIN review_issues ON review_issues.pull_request_id = r.pull_request_id
         ), keyed AS (
           SELECT *, coalesce(issue_id, record_id) AS grouping FROM linked
         ), grouped AS (
           SELECT *, row_number() OVER (PARTITION BY grouping ORDER BY score, entry) AS position,
                  count(*) OVER (PARTITION BY grouping) - 1 AS more
             FROM keyed
         ), picked AS MATERIALIZED (
           SELECT * FROM grouped WHERE position = 1 ORDER BY score, entry LIMIT ?2
         )
         SELECT picked.record_kind AS kind, picked.record_id AS id, picked.issue_id AS issueId,
                coalesce(comments.pull_request_id, pull_request_reviews.pull_request_id) AS pullRequestId, issues.remote_url AS remoteUrl,
                pull_request_reviews.remote_author AS remoteAuthor, pull_request_reviews.author_association AS authorAssociation,
                coalesce(issues.title, docs.title, pull_requests.url) AS title, coalesce(issues.state, docs.state, pull_requests.state) AS state,
                snippet(search, -1, '', '', '…', 32) AS snippet, picked.more
           FROM picked CROSS JOIN search ON search.rowid = picked.entry
                LEFT JOIN issues ON issues.id = picked.issue_id
                LEFT JOIN docs ON picked.record_kind = 'doc' AND docs.id = picked.record_id
                LEFT JOIN comments ON picked.record_kind = 'comment' AND comments.id = picked.record_id
                LEFT JOIN pull_request_reviews ON picked.record_kind = 'pull_request_review' AND pull_request_reviews.id = picked.record_id
                LEFT JOIN pull_requests ON pull_requests.id = coalesce(comments.pull_request_id, pull_request_reviews.pull_request_id)
          WHERE search MATCH ?1 ORDER BY picked.score, picked.entry`,
      )
      .all(match, limit) as (Omit<SearchHit, "pullRequestId"> & { pullRequestId: string | null; remoteUrl: string | null; remoteAuthor: string | null; authorAssociation: string | null })[];
    // Only a pull request's comment or review names its pull request, only a review its writer, and only a hit on an issue carries the issue's reference.
    return rows.map(
      ({ pullRequestId, remoteUrl, remoteAuthor, authorAssociation, ...hit }) =>
        ({
          ...hit,
          ...(hit.issueId === null ? {} : { ref: issueRefOf(remoteUrl) }),
          ...(pullRequestId === null ? {} : { pullRequestId }),
          ...(hit.kind === "pull_request_review" ? { remoteAuthor, authorAssociation } : {}),
          snippet: clip(hit.snippet),
        }) as SearchHit,
    );
  }
}
