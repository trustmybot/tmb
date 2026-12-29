// GitHub's answers turned into the reader's plain values. Everything GitHub-shaped stays in this
// file, in the paths below and in text-edits.ts; nothing past them names the vendor.
import { createHash } from "node:crypto";
import { CATEGORY_OF_STATUS, ISSUE_STATUSES, type IssueStatus, type CheckPass, MARK_CONTEXT, type NewFailedCheck, type NewPassedCheck, type RemoteLabel, type RemoteRelease, type RemoteReview, type RemoteTag } from "../engine/index.ts";
import { RELEASE_LISTS } from "./types.ts";
import type { BaseCommit, ListFields, ListName, QueueDrop, Reactions, RemoteComment, RemoteDetails, RemoteIssue, RemoteItem, RemoteMilestone, RemotePullRequest, ReviewPlace, ReviewThread, TimelineItem } from "./types.ts";

type Json = Record<string, any>;

export type Repo = { host: string; owner: string; name: string };

/**
 * The one string that names a remote repository, and the value the record's `remote` column
 * holds: host, owner and name as origin gives them, joined by slashes. A rename on the remote
 * changes this address and never an item's `remoteId`.
 */
export const remoteName = (repo: Repo): string => `${repo.host}/${repo.owner}/${repo.name}`;

/** The repository a remote's name, `host/owner/name`, stands for. */
export function repoNamed(remote: string): Repo {
  const [host = "", owner = "", name = ""] = remote.split("/");
  return { host, owner, name };
}

/** GitHub itself, or a host of its cloud. Any other host is GitHub only if it answers like it. */
export const isGithubHost = (host: string): boolean => /^(.+\.)?github\.com$|\.ghe\.com$/i.test(host);

const PAGE = 100;

/**
 * Each list's first page, newest change first where the remote can sort so. Its address never
 * changes, so the tag kept for it asks "has anything changed?". `openOnly` asks for the open
 * issues alone, as an import does when the Human chose only the open ones.
 */
export function firstPage(repo: Repo, list: ListName, openOnly = false): string {
  const root = `repos/${repo.owner}/${repo.name}`;
  switch (list) {
    case "issues":
      return `${root}/issues?state=${openOnly ? "open" : "all"}&sort=updated&direction=desc&per_page=${PAGE}`;
    case "comments":
      return `${root}/issues/comments?sort=updated&direction=desc&per_page=${PAGE}`;
    case "review_comments":
      return `${root}/pulls/comments?sort=updated&direction=desc&per_page=${PAGE}`;
    case "pull_requests":
      return `${root}/pulls?state=all&sort=updated&direction=desc&per_page=${PAGE}`;
    case "milestones":
      return `${root}/milestones?state=all&per_page=${PAGE}`;
    case "releases":
    case "tags":
      return `${root}/${list}?per_page=${PAGE}`;
  }
}

/** A later page of a list, by its number. */
export const laterPage = (repo: Repo, list: ListName, page: number): string => `${firstPage(repo, list)}&page=${page}`;

/** The lists that take "updated since", oldest change first, so a long read can resume. */
export function sincePage(repo: Repo, list: ListName, since: string | null, openOnly = false): string | null {
  if (list !== "issues" && list !== "comments" && list !== "review_comments") return null;
  const asked = firstPage(repo, list, openOnly).replace("direction=desc", "direction=asc");
  return since === null ? asked : `${asked}&since=${encodeURIComponent(since)}`;
}

/** Whether the list comes newest change first, so a read can stop at the kept time. */
export const newestFirst = (list: ListName): boolean => list !== "milestones" && !RELEASE_LISTS.includes(list);

export type ItemKind = "issue" | "pull_request" | "milestone" | "comment" | "review_comment";

/** A repository's own address, which GitHub also answers under a name it had before. */
export const repoPath = (repo: Repo): string => `repos/${repo.owner}/${repo.name}`;

/** One item's own address: by its number, or for a comment by the number the remote gave it. */
export function itemPath(repo: Repo, kind: ItemKind, number: number): string {
  const root = `repos/${repo.owner}/${repo.name}`;
  const under = { issue: "issues", pull_request: "pulls", milestone: "milestones", comment: "issues/comments", review_comment: "pulls/comments" }[kind];
  return `${root}/${under}/${number}`;
}

/** The comments of one issue or pull request by its number; `review` asks for a pull request's comments on its change. */
export const itemCommentsPath = (repo: Repo, number: number, review: boolean): string => `repos/${repo.owner}/${repo.name}/${review ? "pulls" : "issues"}/${number}/comments?per_page=${PAGE}`;

/** The most results GitHub gives of one search, over all its pages. */
export const SEARCH_RESULTS_MAX = 1000;

/**
 * The search for this repo's pull requests one login reviewed: no list says who reviewed. Oldest change first, so a
 * read cut short goes on from its last item's time. `state` leaves out those the setting would not take. With `created`,
 * only those last changed in the very second `since`, oldest opened first, from that time or, when null, the start.
 */
export function reviewedPath(repo: Repo, login: string, state: "open" | "closed" | "all", since: string | null, created?: string | null): string {
  const changed = since === null ? [] : created === undefined ? [`updated:>=${since}`] : [`updated:${since}..${since}`, ...(created === null ? [] : [`created:>=${created}`])];
  const terms = [`repo:${repo.owner}/${repo.name}`, "is:pr", `reviewed-by:${login}`, ...(state === "all" ? [] : [`is:${state}`]), ...changed];
  return `search/issues?q=${encodeURIComponent(terms.join(" "))}&sort=${created === undefined ? "updated" : "created"}&order=asc&per_page=${PAGE}`;
}

export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const textOrNull = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
export const login = (user: unknown): string | null => textOrNull((user as Json | null)?.login);
const names = (list: unknown, key: string): string[] => (Array.isArray(list) ? list.map((one) => text(one?.[key])).filter((name) => name !== "") : []);

const namesOrNull = (list: unknown, key: string): string[] | null => (Array.isArray(list) ? names(list, key) : null);
const wholeOrNull = (value: unknown): number | null => (Number.isInteger(value) ? (value as number) : null);
const flagOrNull = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
/** A mark GitHub gives as an object that says more of it: whether it is there, null when GitHub gives none. */
const markOrNull = (value: unknown): boolean | null => (typeof value === "object" && value !== null ? true : flagOrNull(value));
/** One of GitHub's numeric ids as text. */
const idOrNull = (value: unknown): string | null => (Number.isInteger(value) ? String(value) : null);

const lockOf = (raw: Json): { locked: boolean | null; lockReason: string | null } => ({ locked: flagOrNull(raw.locked), lockReason: textOrNull(raw.active_lock_reason) });

/** The reactions that have a count, without GitHub's total and address. */
function reactionsOf(raw: unknown): Reactions | null {
  if (typeof raw !== "object" || raw === null) return null;
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, number] => entry[0] !== "total_count" && typeof entry[1] === "number" && entry[1] > 0));
}

function subIssuesOf(raw: Json | null | undefined): { total: number; completed: number } | null {
  const total = wholeOrNull(raw?.total);
  const completed = wholeOrNull(raw?.completed);
  return total === null || completed === null ? null : { total, completed };
}

/** `host/owner/name` from an item's page address, so a moved item names the repository it is in now. */
function remoteOf(url: string, fallback: string): string {
  const found = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/(?:issues|pull|milestone)\//.exec(url);
  return found === null ? fallback : `${found[1]}/${found[2]}/${found[3]}`;
}

function base(raw: Json, remote: string, author: unknown): RemoteItem {
  const url = text(raw.html_url);
  return {
    remote: remoteOf(url, remote),
    remoteId: text(raw.node_id),
    remoteUpdatedAt: text(raw.updated_at),
    gone: false,
    url,
    author: login(author),
    authorAssociation: textOrNull(raw.author_association),
    createdAt: text(raw.created_at),
  };
}

/** The issues list also holds pull requests. They come from their own list, so they are skipped here. */
export const isPullRequestInIssues = (raw: Json): boolean => raw.pull_request !== undefined && raw.pull_request !== null;

const isListed = (word: string): word is IssueStatus => (ISSUE_STATUSES as readonly string[]).includes(word);

/**
 * An issue's status as the record words it, from GitHub's name for it: "In progress" is `in_progress`.
 * A name that is not on the record's list is kept as GitHub wrote it.
 */
export function statusFromGithub(name: string): string {
  const word = name.toLowerCase().replace(/ /g, "_");
  return isListed(word) ? word : name;
}

/**
 * An issue's status and the category GitHub puts it in, by its key. An answer that names no category, as from an
 * older GitHub Enterprise Server, gives a status on the record's list the one GitHub is known to put it in.
 */
function statusOf(raw: Json | null | undefined): { status: string | null; statusCategory: string | null } {
  const name = textOrNull(raw?.name);
  if (name === null) return { status: null, statusCategory: null };
  const status = statusFromGithub(name);
  return { status, statusCategory: textOrNull(raw?.category) ?? (isListed(status) ? CATEGORY_OF_STATUS[status] : null) };
}

/** GitHub's name for a status the record words: `in_progress` is "In progress". */
export function githubStatusName(status: IssueStatus): string {
  const spaced = status.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * An issue's fields by name, each value as text: a single select's option name, a multi-select's
 * names joined with ", ", any other value as written. A blank value is left out. Null when the answer
 * has no `issue_field_values`, as from an older GitHub Enterprise Server.
 */
function fieldValues(values: unknown): Record<string, string> | null {
  if (!Array.isArray(values)) return null;
  const optionName = (option: unknown): string => (typeof option === "string" ? option : text((option as Json | null)?.name));
  const valueOf = (entry: Json): string => {
    if (textOrNull(entry.single_select_option?.name) !== null) return entry.single_select_option.name;
    const many = Array.isArray(entry.multi_select_options) ? entry.multi_select_options : Array.isArray(entry.value) ? entry.value : null;
    if (many !== null) return many.map(optionName).filter((name: string) => name !== "").join(", ");
    return entry.value === null || entry.value === undefined ? "" : String(entry.value);
  };
  const read = (values as Json[]).map((entry): [string, string] => [text(entry?.issue_field_name), entry ? valueOf(entry) : ""]);
  return Object.fromEntries(read.filter(([name, value]) => name !== "" && value.trim() !== "").sort(([a], [b]) => a.localeCompare(b)));
}

/** What an item's answer says of its labels; GitHub gives an empty description for none. */
const labelsOf = (raw: unknown): RemoteLabel[] =>
  (Array.isArray(raw) ? (raw as (Json | string | null)[]) : []).flatMap((label) =>
    label === null || typeof label !== "object" || text(label.name) === "" || text(label.color) === ""
      ? []
      : [{ remoteId: textOrNull(label.node_id), name: text(label.name), color: text(label.color), description: textOrNull(label.description) }],
  );

export function toIssue(raw: Json, remote: string): RemoteIssue {
  return {
    ...base(raw, remote, raw.user),
    number: Number(raw.number),
    title: text(raw.title),
    body: text(raw.body),
    state: raw.state === "closed" ? "closed" : "open",
    stateReason: textOrNull(raw.state_reason),
    ...statusOf(raw.status),
    ...(raw.status === undefined ? { statusLeftOut: true as const } : {}),
    type: textOrNull(raw.type?.name),
    labels: Array.isArray(raw.labels) ? raw.labels.map((label: unknown) => (typeof label === "string" ? label : text((label as Json)?.name))).filter((name: string) => name !== "") : [],
    labelDetails: labelsOf(raw.labels),
    assignees: names(raw.assignees, "login"),
    fields: fieldValues(raw.issue_field_values),
    milestoneRemoteId: textOrNull(raw.milestone?.node_id),
    closedAt: textOrNull(raw.closed_at),
    ...lockOf(raw),
    reactions: reactionsOf(raw.reactions),
    subIssues: subIssuesOf(raw.sub_issues_summary),
    pinnedComment: markOrNull(raw.pinned_comment),
  };
}

export function toPullRequest(raw: Json, remote: string): RemotePullRequest {
  const host = remote.split("/")[0]!;
  const repoName = (side: Json | null | undefined): string | null => (textOrNull(side?.repo?.full_name) === null ? null : `${host}/${side!.repo.full_name}`);
  const merged = textOrNull(raw.merged_at) !== null || raw.merged === true;
  return {
    ...base(raw, remote, raw.user),
    number: Number(raw.number),
    title: text(raw.title),
    body: text(raw.body),
    state: merged ? "merged" : raw.state === "closed" ? "closed" : "open",
    draft: raw.draft === true,
    headCommit: textOrNull(raw.head?.sha),
    baseRemote: repoName(raw.base),
    headRemote: repoName(raw.head),
    baseBranch: textOrNull(raw.base?.ref),
    headBranch: textOrNull(raw.head?.ref),
    labels: names(raw.labels, "name"),
    labelDetails: labelsOf(raw.labels),
    assignees: names(raw.assignees, "login"),
    requestedReviewers: namesOrNull(raw.requested_reviewers, "login"),
    requestedTeams: namesOrNull(raw.requested_teams, "slug"),
    milestoneRemoteId: textOrNull(raw.milestone?.node_id),
    closedAt: textOrNull(raw.closed_at),
    mergedAt: textOrNull(raw.merged_at),
    // Before the merge GitHub gives a trial merge here, which it makes anew whenever either branch moves.
    mergeCommit: merged ? textOrNull(raw.merge_commit_sha) : null,
    autoMerge: textOrNull(raw.auto_merge?.merge_method),
    ...lockOf(raw),
  };
}

/** A release. Its assets and notes are left out: nothing in the record reads them. */
export function toRelease(raw: Json): RemoteRelease {
  return {
    remoteId: text(raw.node_id),
    tagName: text(raw.tag_name),
    name: textOrNull(raw.name),
    targetBranch: textOrNull(raw.target_commitish),
    draft: raw.draft === true,
    prerelease: raw.prerelease === true,
    createdAt: textOrNull(raw.created_at),
    publishedAt: textOrNull(raw.published_at),
    url: textOrNull(raw.html_url),
    author: login(raw.author),
    remoteUpdatedAt: textOrNull(raw.updated_at),
  };
}

/** A tag with the commit it is on, an annotated one's included. */
export const toTag = (raw: Json): RemoteTag => ({ name: text(raw.name), commit: text(raw.commit?.sha) });

export function toMilestone(raw: Json, remote: string): RemoteMilestone {
  return {
    ...base(raw, remote, raw.creator),
    number: Number(raw.number),
    title: text(raw.title),
    description: text(raw.description),
    // GitHub keeps the day a person picked as an instant of that day, 00:00 to 08:00 UTC, so its first ten characters are the day.
    dueOn: textOrNull(raw.due_on)?.slice(0, 10) ?? null,
    state: raw.state === "closed" ? "closed" : "open",
    openIssues: wholeOrNull(raw.open_issues),
    closedIssues: wholeOrNull(raw.closed_issues),
    closedAt: textOrNull(raw.closed_at),
  };
}

const reviewPlace = (raw: Json): ReviewPlace => ({
  path: textOrNull(raw.path),
  line: wholeOrNull(raw.line),
  startLine: wholeOrNull(raw.start_line),
  side: textOrNull(raw.side),
  startSide: textOrNull(raw.start_side),
  replyTo: idOrNull(raw.in_reply_to_id),
  reviewId: idOrNull(raw.pull_request_review_id),
  commit: textOrNull(raw.commit_id),
  originalCommit: textOrNull(raw.original_commit_id),
  diffHunk: textOrNull(raw.diff_hunk),
  subjectType: textOrNull(raw.subject_type),
});

export function toComment(raw: Json, remote: string, review: boolean): RemoteComment {
  const url = text(raw.html_url);
  const parent = /\/(issues|pull)\/(\d+)/.exec(url) ?? /\/(issues|pulls)\/(\d+)$/.exec(text(raw.issue_url ?? raw.pull_request_url));
  return {
    ...base(raw, remote, raw.user),
    body: text(raw.body),
    on: { kind: review || (parent !== null && parent[1] !== "issues") ? "pull_request" : "issue", number: parent === null ? 0 : Number(parent[2]) },
    review,
    reactions: reactionsOf(raw.reactions),
    pinned: markOrNull(raw.pin),
    // The list of review comments has no such mark: the batched ask gives it with their threads.
    ...(review ? {} : { minimized: markOrNull(raw.minimized), minimizedReason: word(raw.minimized?.reason) }),
    ...(review ? { place: reviewPlace(raw) } : {}),
  };
}

/** The GraphQL endpoint, a path under the API root as the lists' are. */
export const GRAPHQL_PATH = "graphql";
/** The most ids GitHub takes in one `nodes(ids:)`. */
export const DETAILS_BATCH = 100;

/**
 * How many of a pull request's newest reviews and review threads one batched ask reads, and how many comments of
 * each thread. Past them it is marked cut, never asked again. GitHub allows 500,000 nodes a query and counts a
 * point for each 100 lists: on 2026-12-23 it counted 78,300 nodes and 35 points for DETAILS_BATCH pull requests.
 */
export const REVIEWS_PAGE = 50;
export const THREADS_PAGE = 30;
export const THREAD_COMMENTS_PAGE = 20;
/** How many of a pull request's commits one batched ask reads the ids of, from its first: a full page. Past them its list is marked cut. */
export const COMMIT_IDS_PAGE = 100;
/**
 * How many of an issue's Projects one batched ask reads, and how many field values of each; the rest is left out.
 * By GitHub's rules DETAILS_BATCH issues add at most 21,000 nodes and 11 points.
 */
export const PROJECTS_PAGE = 10;
export const PROJECT_VALUES_PAGE = 20;
/** The token scope GitHub asks for to read a Project. The scope `project`, which also writes, includes it. */
export const PROJECT_SCOPE = "read:project";

/** The kinds of a Project field that hold one value, each with the field that is its value. */
const PROJECT_VALUES = { SingleSelect: "name", Text: "text", Number: "number", Date: "date", Iteration: "title" };
const projectValue = ([kind, value]: [string, string]): string => `... on ProjectV2ItemField${kind}Value { ${value} field { ... on ProjectV2FieldCommon { name } } }`;

/** How many of an item's newest timeline items one batched ask reads: who made each of its last changes. */
const TIMELINE_PAGE = 30;
/** The timeline events that change a field the fold keeps, by their GraphQL type; a pull request has some of its own, and its pin is not kept. */
const SHARED_EVENTS = ["ClosedEvent", "ReopenedEvent", "LabeledEvent", "UnlabeledEvent", "AssignedEvent", "UnassignedEvent", "MilestonedEvent", "DemilestonedEvent", "RenamedTitleEvent", "LockedEvent", "UnlockedEvent"];
const ISSUE_EVENTS = [...SHARED_EVENTS, "PinnedEvent", "UnpinnedEvent"];
/** What an issue's timeline says of its issue fields, the priority's among them: newer than the rest, so asked for apart. */
const ISSUE_FIELD_EVENTS = ["IssueFieldAddedEvent", "IssueFieldChangedEvent", "IssueFieldRemovedEvent"];
const PULL_REQUEST_EVENTS = [...SHARED_EVENTS, "MergedEvent", "ConvertToDraftEvent", "ReadyForReviewEvent", "ReviewRequestedEvent", "ReviewRequestRemovedEvent"];
/** An event type as `itemTypes` names it: `RenamedTitleEvent` is RENAMED_TITLE_EVENT. */
export const itemType = (type: string): string => type.replace(/(?<=[a-z])(?=[A-Z])/g, "_").toUpperCase();
const askTimeline = (types: readonly string[], alias = "timeline", more: (type: string) => string = () => ""): string =>
  `${alias}: timelineItems(itemTypes: [${types.map(itemType).join(", ")}], last: ${TIMELINE_PAGE}) { nodes { __typename ${types.map((type) => `... on ${type} { createdAt actor { login }${more(type)} }`).join(" ")} } }`;
/** What a change of an issue field says beside when and who: the field, and the value it set; a removal sets none. */
const SET_VALUE: Readonly<Record<string, string>> = { IssueFieldAddedEvent: " value", IssueFieldChangedEvent: " newValue" };
const fieldEvent = (type: string): string => ` issueField { ... on IssueFieldCommon { name } }${SET_VALUE[type] ?? ""}`;

/** The event of a pull request taken out of a merge queue, merged or not. */
const QUEUE_DROP_EVENT = "RemovedFromMergeQueueEvent";
/** How many of a pull request's newest such events one batched ask reads: about 4 rate-limit points for DETAILS_BATCH pull requests. */
export const QUEUE_DROPS_PAGE = 3;

/**
 * The fields a GitHub Enterprise Server may not have, in groups: a group is asked for or left out whole. A server
 * that lacks one field rejects the whole query, so its group is left out and the others are still read. `fields`
 * are the group's own on `on`, `types` the types only it reads, and `argument` the one a server refuses when it lacks a value the group gives it.
 * A refusal repeats those values: one that holds `ownValue` is of this group's alone.
 */
export type LackableFields = { on: string; fields: readonly string[]; types?: readonly string[]; argument?: string; ownValue?: string };
type FieldGroup = LackableFields & { on: "Issue" | "PullRequest"; ask: (linked: string) => string };
const FIELD_GROUPS = {
  // An issue's parent and its first 50 blocked-by issues, with whether the list goes on past them.
  links: { on: "Issue", fields: ["parent", "blockedBy"], ask: (linked) => `parent ${linked}\n      blockedBy(first: 50) { nodes ${linked} pageInfo { hasNextPage } }` },
  duplicate: { on: "Issue", fields: ["duplicateOf"], ask: (linked) => `duplicateOf ${linked}` },
  pinned: { on: "Issue", fields: ["isPinned"], ask: () => "isPinned" },
  branches: { on: "Issue", fields: ["linkedBranches"], types: ["LinkedBranch"], ask: () => "linkedBranches(first: 100) { nodes { ref { name } } }" },
  projects: {
    on: "Issue",
    fields: ["projectItems"],
    types: ["ProjectV2", "ProjectV2Item", "ProjectV2FieldCommon"],
    ask: () => `projectItems(first: ${PROJECTS_PAGE}) { nodes { project { title number } fieldValues(first: ${PROJECT_VALUES_PAGE}) { nodes { __typename ${Object.entries(PROJECT_VALUES).map(projectValue).join(" ")} } } } }`,
  },
  issueTimeline: { on: "Issue", fields: [], types: ISSUE_EVENTS, argument: "itemTypes", ask: () => askTimeline(ISSUE_EVENTS) },
  issueFieldTimeline: {
    on: "Issue",
    fields: [],
    types: [...ISSUE_FIELD_EVENTS, "IssueFieldCommon"],
    argument: "itemTypes",
    ownValue: "ISSUE_FIELD_",
    ask: () => askTimeline(ISSUE_FIELD_EVENTS, "fieldTimeline", fieldEvent),
  },
  pullRequestTimeline: { on: "PullRequest", fields: [], types: PULL_REQUEST_EVENTS, argument: "itemTypes", ask: () => askTimeline(PULL_REQUEST_EVENTS) },
  size: { on: "PullRequest", fields: ["additions", "deletions", "changedFiles"], ask: () => "additions deletions changedFiles" },
  merge: { on: "PullRequest", fields: ["mergeable", "mergeStateStatus"], ask: () => "mergeable mergeStateStatus" },
  queue: { on: "PullRequest", fields: ["isInMergeQueue", "mergeQueueEntry"], types: ["MergeQueueEntry"], ask: () => "isInMergeQueue mergeQueueEntry { position }" },
  // Newer than the queue itself, so left out alone.
  queueDrops: {
    on: "PullRequest",
    fields: [],
    types: [QUEUE_DROP_EVENT],
    argument: "itemTypes",
    ownValue: itemType(QUEUE_DROP_EVENT),
    ask: () =>
      `queueDrops: timelineItems(itemTypes: [${itemType(QUEUE_DROP_EVENT)}], last: ${QUEUE_DROPS_PAGE}) { nodes { ... on ${QUEUE_DROP_EVENT} { reason createdAt beforeCommit { id oid parents(first: 2) { nodes { oid } } statusCheckRollup { state } } } } }`,
  },
  reactions: { on: "PullRequest", fields: ["reactionGroups"], types: ["ReactionGroup"], ask: () => "reactionGroups { content reactors { totalCount } }" },
  reviews: {
    on: "PullRequest",
    fields: ["reviews"],
    types: ["PullRequestReview"],
    ask: () => `reviews(last: ${REVIEWS_PAGE}) { totalCount nodes { id state body author { login } authorAssociation commit { oid } submittedAt url } }`,
  },
  threads: {
    on: "PullRequest",
    fields: ["reviewThreads"],
    types: ["PullRequestReviewThread", "PullRequestReviewComment"],
    ask: () => `reviewThreads(last: ${THREADS_PAGE}) { totalCount nodes { isResolved isOutdated resolvedBy { login } comments(first: ${THREAD_COMMENTS_PAGE}) { totalCount nodes { id isMinimized minimizedReason } } } }`,
  },
} satisfies Record<string, FieldGroup>;

/** How many of a pull request's review requests one batched ask reads; past them its list is left as the row has it. */
export const REVIEW_REQUESTS_PAGE = 100;
const REACTION_GROUPS = "reactionGroups { content reactors { totalCount } }";
/**
 * What the REST lists give of an item, as groups of the same kind: asked for only by an ask for the list's fields, which
 * no poll's is, since a poll has them from its list. An issue's title and text are left out: no row is without them.
 */
const LIST_FIELD_GROUPS = {
  issueList: { on: "Issue", fields: [], ask: () => `author { login } authorAssociation createdAt closedAt locked activeLockReason ${REACTION_GROUPS}` },
  subIssues: { on: "Issue", fields: ["subIssuesSummary"], types: ["SubIssuesSummary"], ask: () => "subIssuesSummary { total completed }" },
  pullRequestList: { on: "PullRequest", fields: [], ask: () => "title body author { login } authorAssociation createdAt closedAt mergedAt mergeCommit { oid } baseRefName headRefName locked activeLockReason" },
  reviewRequests: {
    on: "PullRequest",
    fields: ["reviewRequests"],
    types: ["ReviewRequest"],
    ask: () => `reviewRequests(first: ${REVIEW_REQUESTS_PAGE}) { totalCount nodes { requestedReviewer { __typename ... on User { login } ... on Mannequin { login } ... on Team { slug } } } }`,
  },
  autoMerge: { on: "PullRequest", fields: ["autoMergeRequest"], types: ["AutoMergeRequest"], ask: () => "autoMergeRequest { mergeMethod }" },
} satisfies Record<string, FieldGroup>;

export type FieldGroupName = keyof typeof FIELD_GROUPS | keyof typeof LIST_FIELD_GROUPS;
const GROUPS = Object.entries(FIELD_GROUPS) as [FieldGroupName, FieldGroup][];
const TIMELINES: readonly FieldGroupName[] = ["issueTimeline", "issueFieldTimeline", "pullRequestTimeline"];
const LIST_GROUPS = Object.entries(LIST_FIELD_GROUPS) as [FieldGroupName, FieldGroup][];
/** Every group but the timelines, for an ask that wants only who made each change. */
export const ALL_BUT_TIMELINE: ReadonlySet<FieldGroupName> = new Set(GROUPS.map(([name]) => name).filter((name) => !TIMELINES.includes(name)));
/** Every group a poll's ask reads, for an ask that wants only the list's fields. */
export const ALL_BUT_LIST_FIELDS: ReadonlySet<FieldGroupName> = new Set(GROUPS.map(([name]) => name));

/**
 * What a list leaves out, for up to DETAILS_BATCH items by the REST lists' `node_id`: who closed an issue or merged
 * or closed a pull request, the issues a pull request closes, its review decision and the state of the checks on its
 * head commit, the ids of its first commits, and the field groups but those `without` names. With `linkState` it also reads each linked issue's
 * number, state and repository, which taking one by itself needs: asked only where the `sync` setting leaves open issues out.
 * `viewer` is the login the ask is signed in as (signed-in.ts). With `listFields` it also reads what the REST lists give of an item, in
 * groups that `without` leaves out as any other. With `history` it also reads the base branch's newest commits, by the variables of `historyVariables`.
 */
export function detailsQuery(linkState = false, without: ReadonlySet<FieldGroupName | HistoryFieldName> = new Set(), listFields = false, history = false): string {
  const linked = linkState ? "{ id number state repository { nameWithOwner } }" : "{ id }";
  const read = listFields ? [...GROUPS, ...LIST_GROUPS] : GROUPS;
  const groups = (on: FieldGroup["on"]): string => read.filter(([name, group]) => group.on === on && !without.has(name)).map(([, group]) => `\n      ${group.ask(linked)}`).join("");
  return `query($ids: [ID!]!${history ? HISTORY_VARIABLES : ""}) {
  viewer { login }${history ? `\n  ${historyFields(without)}` : ""}
  nodes(ids: $ids) {
    ... on Issue {
      id
      state
      timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { actor { login } } } }${groups("Issue")}
    }
    ... on PullRequest {
      id
      state
      mergedBy { login }
      timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { actor { login } } } }
      closingIssuesReferences(first: 100) { nodes { number } }
      reviewDecision
      commits(last: 1) { totalCount nodes { commit { statusCheckRollup { state } } } }
      commitIds: commits(first: ${COMMIT_IDS_PAGE}) { totalCount nodes { commit { oid } } }${groups("PullRequest")}
    }
  }
}`;
}

/** What a check suite says of itself that a GitHub Enterprise Server may lack, each left out alone, also of the reads of a commit's checks. */
const SUITE_FIELDS = {
  workflowRun: { on: "CheckSuite", fields: ["workflowRun"] },
  suiteStatus: { on: "CheckSuite", fields: ["status"] },
  runEvent: { on: "WorkflowRun", fields: ["event"] },
} satisfies Record<string, LackableFields>;
/** How many of the base branch's newest commits one ask reads the results of, those a merge brought from its pull request's own branch included: about 1 rate-limit point. */
export const BASE_HISTORY_COMMITS = 50;
/** How many check suites of each of those commits the ask reads. */
const HISTORY_SUITES = 30;
/** What the read of the base branch's history needs and a server may lack: without `baseHistory` nothing of it is asked, and without another only what that one says is left out. */
const HISTORY_FIELDS = {
  baseHistory: { on: "Commit", fields: ["history", "parents"] },
  commitPullRequests: { on: "Commit", fields: ["associatedPullRequests"] },
  commitSuites: { on: "Commit", fields: ["checkSuites"] },
  suiteConclusion: { on: "CheckSuite", fields: ["conclusion"] },
  suiteUpdatedAt: { on: "CheckSuite", fields: ["updatedAt"] },
  ...SUITE_FIELDS,
} satisfies Record<string, LackableFields>;
export type HistoryFieldName = keyof typeof HISTORY_FIELDS;
export const isHistoryField = (name: string): name is HistoryFieldName => Object.hasOwn(HISTORY_FIELDS, name);
/** The fields of the base branch's history that an answer's errors say the remote lacks. */
export const lackedHistoryFields = (errors: readonly unknown[]): HistoryFieldName[] => lackedOf(Object.entries(HISTORY_FIELDS) as [HistoryFieldName, LackableFields][], errors);

const HISTORY_VARIABLES = ", $owner: String!, $repo: String!, $ref: String!";
export const historyVariables = (repo: Repo, branch: string): Record<string, string> => ({ owner: repo.owner, repo: repo.name, ref: `refs/heads/${branch}` });
/** The suites of a commit in the history: how each stands, and the event that started it. */
function historySuites(without: ReadonlySet<string>): string {
  if (without.has("commitSuites")) return "";
  const own = [...(without.has("suiteStatus") ? [] : ["status"]), ...(without.has("suiteConclusion") ? [] : ["conclusion"]), ...(without.has("suiteUpdatedAt") ? [] : ["updatedAt"]), ...(without.has("workflowRun") ? [] : [`workflowRun { ${without.has("runEvent") ? "id" : "event"} }`])];
  return ` checkSuites(first: ${HISTORY_SUITES}) { totalCount nodes { ${own.length === 0 ? "id" : own.join(" ")} } }`;
}
const historyFields = (without: ReadonlySet<string>): string =>
  `repository(owner: $owner, name: $repo) { ref(qualifiedName: $ref) { target { ... on Commit { history(first: ${BASE_HISTORY_COMMITS}) { nodes { id oid parents(first: 1) { nodes { oid } } status { contexts { context state createdAt } }${historySuites(without)}${without.has("commitPullRequests") ? "" : " associatedPullRequests(first: 1) { nodes { id } }"} } } } } } }`;
/** The base branch's newest commits alone, for a poll that makes no batched ask. */
export const historyQuery = (without: ReadonlySet<string>): string => `query(${HISTORY_VARIABLES.slice(2)}) { ${historyFields(without)} }`;

/**
 * The commits the base branch itself was at, newest first, from the `repository` of an answer: along each commit's first parent, so the
 * commits a merge brought from its pull request's own branch, whose checks ran there, are left out. None when the remote has no such branch,
 * and null when the answer does not say.
 */
export function toHistory(repository: unknown): BaseCommit[] | null {
  const ref = (repository as Json | null | undefined)?.ref;
  if (ref === null) return [];
  const nodes = ref?.target?.history?.nodes as (Json | null)[] | undefined;
  if (!Array.isArray(nodes)) return null;
  const byCommit = new Map(nodes.flatMap((node) => (node === null || text(node.oid) === "" ? [] : [[text(node.oid), node] as const])));
  const commits: BaseCommit[] = [];
  let node = byCommit.values().next().value;
  while (node !== undefined) {
    commits.push({ id: text(node.id), commit: text(node.oid), ...checksIn(node), pullRequest: textOrNull(node.associatedPullRequests?.nodes?.[0]?.id) });
    node = byCommit.get(text(node.parents?.nodes?.[0]?.oid));
  }
  return commits;
}

/**
 * How the checks of a commit in the history stand, from its suites that the branch's own events started and its commit statuses. The combined
 * result GitHub gives says less: it leaves scheduled runs out, and counts those of a pull request from the branch.
 */
function checksIn(node: Json): Pick<BaseCommit, "checks" | "isGreen" | "isWhole"> {
  const suites = ((node.checkSuites?.nodes ?? []) as (Json | null)[]).filter((suite): suite is Json => suite !== null && isBranchSuite(suiteSource(suite)) && !isIdleApp(suite));
  const statuses = ((node.status?.contexts ?? []) as (Json | null)[]).filter((status): status is Json => status !== null && status.context !== MARK_CONTEXT);
  const total: unknown = node.checkSuites?.totalCount;
  const isWhole = typeof total !== "number" || total <= (node.checkSuites?.nodes ?? []).length;
  if (isWhole && suites.length === 0 && statuses.length === 0) return { checks: null, isGreen: false, isWhole };
  const stands = [
    ...suites.map((suite) => JSON.stringify([suite.status, suite.conclusion, suite.updatedAt, suite.workflowRun?.event])),
    ...statuses.map((status) => JSON.stringify([status.context, status.state, status.createdAt])),
  ].sort();
  const passed = [...suites.map((suite) => word(suite.conclusion)), ...statuses.map((status) => word(status.state))];
  return {
    checks: createHash("sha256").update(JSON.stringify([stands, isWhole ? null : total])).digest("hex").slice(0, 16),
    isGreen: isWhole && passed.every((result) => (PASSED_CONCLUSIONS as readonly (string | null)[]).includes(result)),
    isWhole,
  };
}

/** Whether a GraphQL answer's errors say the sign-in lacks the scope a Project needs; one such error comes for each refused field. */
export const refusesProjectScope = (errors: readonly unknown[]): boolean =>
  errors.some((error) => (error as Json | null)?.type === "INSUFFICIENT_SCOPES" && text((error as Json).message).includes(PROJECT_SCOPE));

/** Whether an answer's headers say the token may read a Project. */
export const grantsProjectScope = (headers: Readonly<Record<string, string>>): boolean =>
  (headers["x-oauth-scopes"] ?? "").split(",").some((scope) => [PROJECT_SCOPE, "project"].includes(scope.trim()));

/** Of these groups, those a GraphQL answer's errors say the remote lacks a field of, as a GitHub Enterprise Server without it answers: by each error's `extensions`, or by its message. */
export function lackedOf<Name extends string>(groups: readonly (readonly [Name, LackableFields])[], errors: readonly unknown[]): Name[] {
  const lacked = errors.flatMap((error): { type?: string; field?: string; argument?: string; said?: string }[] => {
    if (error === null || typeof error !== "object") return [];
    const { extensions, message } = error as Json;
    // A type or a value of an enum it does not know, as an older server lacks a newer timeline event.
    const unknownType = extensions?.code === "undefinedType" ? text(extensions.typeName) : /^No such type (\w+)/.exec(text(message))?.[1];
    if (unknownType !== undefined) return [{ type: unknownType }];
    const argument = extensions?.code === "argumentLiteralsIncompatible" ? text(extensions.argumentName) : /^Argument '(\w+)' on Field '\w+' has an invalid value/.exec(text(message))?.[1];
    if (argument !== undefined) return [{ argument, said: text(message) }];
    if (extensions?.code === "undefinedField") return [{ type: text(extensions.typeName), field: text(extensions.fieldName) }];
    const said = /^Field '(\w+)' doesn't exist on type '(\w+)'/.exec(text(message));
    return said === null ? [] : [{ type: said[2]!, field: said[1]! }];
  });
  const ownValues = groups.flatMap(([, { ownValue }]) => ownValue ?? []);
  const refusesValue = ({ ownValue }: LackableFields, said: string): boolean => (ownValues.some((value) => said.includes(value)) ? ownValue !== undefined && said.includes(ownValue) : true);
  return groups
    .filter(([, group]) =>
      lacked.some(({ type = "", field = "", argument, said = "" }) => (type === group.on && group.fields.includes(field)) || group.types?.includes(type) === true || (argument !== undefined && group.argument === argument && refusesValue(group, said))),
    )
    .map(([name]) => name);
}

/** Whether an answer's errors say that the remote does not know the query, so that it refuses it whatever it is asked about. */
export const isQueryUnknown = (errors: readonly unknown[]): boolean =>
  errors.some((error) => /^undefined|^argumentLiteralsIncompatible$/.test(text((error as Json | null)?.extensions?.code)) || /doesn't exist on type|^No such type|has an invalid value/.test(text((error as Json | null)?.message)));

/** The field groups of the batched ask that an answer's errors say the remote lacks a field of. The Projects too, when the sign-in lacks their scope. */
export function lackedGroups(errors: readonly unknown[]): FieldGroupName[] {
  const lacked = lackedOf([...GROUPS, ...LIST_GROUPS], errors);
  return refusesProjectScope(errors) && !lacked.includes("projects") ? [...lacked, "projects"] : lacked;
}

/** The remote's enum words as the record keeps the remote's words elsewhere: lowercase, as `state_reason`. */
const word = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value.toLowerCase() : null);

const lastCloser = (node: Json): string | null => {
  const events = node.timelineItems?.nodes;
  return Array.isArray(events) && events.length > 0 ? login(events[events.length - 1]?.actor) : null;
};

/**
 * An issue node's parent, blocked-by issues and the issue it duplicates, by remote id; a field the answer leaves out is left
 * out, so its links are left as they are. A blocked-by list the remote cut off, with more past its
 * nodes, is left out too: the fold would otherwise remove the links past the cut as gone.
 */
function issueLinks(raw: Json): Pick<RemoteDetails, "parent" | "blockedBy" | "duplicateOf" | "openLinks"> {
  const links: Pick<RemoteDetails, "parent" | "blockedBy" | "duplicateOf" | "openLinks"> = {};
  const open = [raw.parent, raw.duplicateOf, ...(Array.isArray(raw.blockedBy?.nodes) ? raw.blockedBy.nodes : [])]
    .filter((one) => one?.state === "OPEN" && Number.isInteger(one.number) && text(one.id) !== "")
    .map((one) => ({ remoteId: text(one.id), number: one.number as number, repository: text(one.repository?.nameWithOwner) }));
  if (open.length > 0) links.openLinks = open;
  if (raw.parent !== undefined) links.parent = raw.parent === null ? null : textOrNull(raw.parent.id);
  if (raw.duplicateOf !== undefined) links.duplicateOf = raw.duplicateOf === null ? null : textOrNull(raw.duplicateOf.id);
  const blockers = raw.blockedBy?.nodes;
  if (Array.isArray(blockers) && raw.blockedBy?.pageInfo?.hasNextPage !== true) links.blockedBy = blockers.map((one) => text(one?.id)).filter((id) => id !== "");
  return links;
}

/** `value` under `key`, or nothing when the answer gave none, so what the row holds is left as it is. */
const given = <Key extends string, Value>(key: Key, value: Value | null): Partial<Record<Key, Value>> => (value === null ? {} : ({ [key]: value } as Record<Key, Value>));

/** An issue node's pin, and the names of its linked branches; one deleted since has no name. */
function issueMarks(raw: Json): Pick<RemoteDetails, "pinned" | "linkedBranches"> {
  const branches = raw.linkedBranches?.nodes;
  return { ...given("pinned", flagOrNull(raw.isPinned)), ...given("linkedBranches", Array.isArray(branches) ? names(branches.map((one) => one?.ref), "name") : null) };
}

const byName = ([a]: [string, unknown], [b]: [string, unknown]): number => a.localeCompare(b);

/** A Project item's single values by field name, as text. A blank one is left out, and so is the item's title, which is the issue's own. */
function projectValues(item: Json): Record<string, string> {
  const nodes: (Json | null)[] = Array.isArray(item.fieldValues?.nodes) ? item.fieldValues.nodes : [];
  const read = nodes.map((node): [string, string] => {
    const kind = /^ProjectV2ItemField(\w+)Value$/.exec(text(node?.__typename))?.[1] ?? "";
    const value = Object.hasOwn(PROJECT_VALUES, kind) ? node![PROJECT_VALUES[kind as keyof typeof PROJECT_VALUES]] : null;
    return [text(node?.field?.name), value === null || value === undefined ? "" : String(value)];
  });
  return Object.fromEntries(read.filter(([name, value]) => name !== "" && name !== "Title" && value.trim() !== "").sort(byName));
}

/**
 * An issue node's Projects by title, each with its field values; those that share a title are told apart by number.
 * Null when the answer has no such list, or one with no item it let us read: not read, not none.
 */
function projectsOf(raw: Json): Record<string, Record<string, string>> | null {
  const nodes = raw.projectItems?.nodes;
  if (!Array.isArray(nodes)) return null;
  const items = (nodes as (Json | null)[]).filter((item): item is Json => text(item?.project?.title) !== "");
  if (items.length === 0 && nodes.length > 0) return null;
  const titles = items.map((item) => text(item.project.title));
  const named = items.map((item, index): [string, Record<string, string>] => {
    const title = titles[index]!;
    return [titles.filter((each) => each === title).length > 1 ? `${title} #${item.project.number}` : title, projectValues(item)];
  });
  return Object.fromEntries(named.sort(byName));
}

/** An item's timeline, its issue fields' changes among them, oldest first, each event's type as the record words GitHub's: `RenamedTitleEvent` is renamed_title. */
function timelineOf(raw: Json): Pick<RemoteDetails, "timeline"> {
  const read = [raw.timeline?.nodes, raw.fieldTimeline?.nodes].filter((nodes) => Array.isArray(nodes)) as (Json | null)[][];
  if (read.length === 0) return {};
  const items = read.flat().map((one): TimelineItem => {
    const field = textOrNull(one?.issueField?.name);
    const value = one?.__typename === "IssueFieldRemovedEvent" ? null : (textOrNull(one?.newValue) ?? textOrNull(one?.value) ?? undefined);
    return { kind: itemType(text(one?.__typename)).toLowerCase().replace(/_event$/, ""), account: login(one?.actor), at: text(one?.createdAt), ...(field === null ? {} : { field, ...(value === undefined ? {} : { value }) }) };
  });
  return { timeline: items.filter(({ kind, at }) => kind !== "" && at !== "").sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) };
}

/** GraphQL's name for a reaction as the REST lists give it, which the record keeps: `+1` for THUMBS_UP, `heart` for HEART. */
const reactionName = (content: string): string => (content === "THUMBS_UP" ? "+1" : content === "THUMBS_DOWN" ? "-1" : content.toLowerCase());

/** A page of a list in a node: what could be read of it, and whether the pull request has more than that; null when the answer has no such list. */
function pageOf<Item>(list: Json | null | undefined, read: (one: Json) => Item | null): { items: Item[]; cut: boolean } | null {
  if (!Array.isArray(list?.nodes)) return null;
  const items = (list.nodes as unknown[]).flatMap((one) => (one === null || typeof one !== "object" ? [] : (read(one as Json) ?? [])));
  return { items: items as Item[], cut: (wholeOrNull(list.totalCount) ?? 0) > items.length };
}

function toReview(raw: Json): RemoteReview | null {
  const state = word(raw.state);
  if (text(raw.id) === "" || state === null) return null;
  return {
    remoteId: text(raw.id),
    state,
    body: text(raw.body),
    author: login(raw.author),
    authorAssociation: textOrNull(raw.authorAssociation),
    commit: textOrNull(raw.commit?.oid),
    submittedAt: textOrNull(raw.submittedAt),
    url: webLink(raw.url),
  };
}

type ThreadRead = ReviewThread & { cut: boolean };
function toThread(raw: Json): ThreadRead {
  const comments = pageOf(raw.comments, (one) => (text(one.id) === "" ? null : { remoteId: text(one.id), minimized: flagOrNull(one.isMinimized), minimizedReason: word(one.minimizedReason) }));
  return { resolved: flagOrNull(raw.isResolved), resolvedBy: login(raw.resolvedBy), outdated: flagOrNull(raw.isOutdated), comments: comments?.items ?? [], cut: comments?.cut ?? true };
}

/** A node's reactions that have a count, as the REST lists give them; null when the answer has none. */
const reactionGroupsOf = (raw: Json): Reactions | null =>
  Array.isArray(raw.reactionGroups) ? reactionsOf(Object.fromEntries((raw.reactionGroups as Json[]).map((group) => [reactionName(text(group?.content)), group?.reactors?.totalCount]))) : null;

/** GraphQL's word for why a conversation is locked as the REST lists give it: `off-topic` for OFF_TOPIC, `too heated` for TOO_HEATED. */
const lockReasonName = (reason: unknown): string | null => (reason === "OFF_TOPIC" ? "off-topic" : (word(reason)?.replace(/_/g, " ") ?? null));

/** `value` under `key` when the answer holds the field `asked`, null included; nothing when the ask left it out. */
const asked = <Key extends string, Value>(field: unknown, key: Key, value: () => Value): Partial<Record<Key, Value>> => (field === undefined ? {} : ({ [key]: value() } as Record<Key, Value>));

/**
 * The accounts and the teams a pull request node says are asked to review it. Nothing when the answer has no such
 * list, or one cut short or with a reviewer it did not let us read, as an app: not read, not none.
 */
function reviewRequestsOf(raw: Json): Pick<ListFields, "requestedReviewers" | "requestedTeams"> {
  const nodes = raw.reviewRequests?.nodes;
  if (!Array.isArray(nodes)) return {};
  const named = (nodes as (Json | null)[]).map((node) => {
    const reviewer = node?.requestedReviewer as Json | null | undefined;
    return reviewer?.__typename === "Team" ? { team: text(reviewer.slug), account: null } : { team: null, account: text(reviewer?.login) };
  });
  if (named.some((one) => (one.team ?? one.account) === "") || (wholeOrNull(raw.reviewRequests.totalCount) ?? 0) > nodes.length) return {};
  return { requestedReviewers: named.flatMap((one) => one.account ?? []), requestedTeams: named.flatMap((one) => one.team ?? []) };
}

/** What a node says of the fields a REST list gives, each as that list's reader words it; nothing when the ask was not for them. */
function listFieldsOf(raw: Json): Pick<RemoteDetails, "listed"> {
  const listed: ListFields = {
    ...asked(raw.title, "title", () => text(raw.title)),
    ...asked(raw.body, "body", () => text(raw.body)),
    ...asked(raw.author, "author", () => login(raw.author)),
    ...asked(raw.authorAssociation, "authorAssociation", () => textOrNull(raw.authorAssociation)),
    ...given("createdAt", textOrNull(raw.createdAt)),
    ...asked(raw.closedAt, "closedAt", () => textOrNull(raw.closedAt)),
    ...asked(raw.mergedAt, "mergedAt", () => textOrNull(raw.mergedAt)),
    ...asked(raw.mergeCommit, "mergeCommit", () => textOrNull(raw.mergeCommit?.oid)),
    ...asked(raw.baseRefName, "baseBranch", () => textOrNull(raw.baseRefName)),
    ...asked(raw.headRefName, "headBranch", () => textOrNull(raw.headRefName)),
    ...asked(raw.autoMergeRequest, "autoMerge", () => word(raw.autoMergeRequest?.mergeMethod)),
    ...given("locked", flagOrNull(raw.locked)),
    ...asked(raw.activeLockReason, "lockReason", () => lockReasonName(raw.activeLockReason)),
    ...given("subIssues", subIssuesOf(raw.subIssuesSummary)),
    ...reviewRequestsOf(raw),
  };
  return Object.keys(listed).length === 0 ? {} : { listed };
}

/** The times a pull request node says it was taken out of a merge queue, each with the queue's commit; one that names no commit is left out. */
const queueDropsOf = (raw: Json): QueueDrop[] | null =>
  pageOf(raw.queueDrops, (one) => {
    const [commit, at] = [one.beforeCommit as Json | null | undefined, text(one.createdAt)];
    if (text(commit?.id) === "" || text(commit?.oid) === "" || at === "") return null;
    return { reason: word(one.reason), at, id: text(commit!.id), commit: text(commit!.oid), parents: names(commit!.parents?.nodes, "oid"), checks: word(commit!.statusCheckRollup?.state) };
  })?.items ?? null;

/** What a pull request node says of its size, its merge, its reactions, its reviews and their threads; a field the answer leaves out is left out. */
function pullRequestMarks(raw: Json): Partial<RemoteDetails> {
  // One that ended after the lists were read is still held as open: the fold that records its end takes its place away.
  const queued = raw.state === "OPEN" ? flagOrNull(raw.isInMergeQueue) : null;
  const threads = pageOf(raw.reviewThreads, toThread);
  const reactions = reactionGroupsOf(raw);
  return {
    ...given("additions", wholeOrNull(raw.additions)),
    ...given("deletions", wholeOrNull(raw.deletions)),
    ...given("changedFiles", wholeOrNull(raw.changedFiles)),
    ...(raw.mergeable === undefined ? {} : { mergeable: word(raw.mergeable) }),
    ...(raw.mergeStateStatus === undefined ? {} : { mergeState: word(raw.mergeStateStatus) }),
    ...given("mergeQueue", queued === null ? null : { queued, position: wholeOrNull(raw.mergeQueueEntry?.position) }),
    ...given("queueDrops", queueDropsOf(raw)),
    ...given("reactions", reactions),
    ...given("reviews", pageOf(raw.reviews, toReview)),
    ...given("threads", threads === null ? null : { items: threads.items.map(({ cut: _, ...thread }) => thread), cut: threads.cut || threads.items.some((thread) => thread.cut) }),
  };
}

/** One node of the batched answer as the reader's plain value; null for a node that is not an issue or a pull request. */
export function toDetails(node: unknown): RemoteDetails | null {
  if (node === null || typeof node !== "object") return null;
  const raw = node as Json;
  const remoteId = text(raw.id);
  if (remoteId === "") return null;
  if (raw.reviewDecision === undefined && raw.closingIssuesReferences === undefined) {
    const { listed } = listFieldsOf(raw);
    // An issue's reactions come with its list, so they are a field of it; a pull request's come only from this ask.
    const reactions = listed === undefined ? null : reactionGroupsOf(raw);
    return { remoteId, closedBy: raw.state === "CLOSED" ? lastCloser(raw) : null, ...timelineOf(raw), ...issueLinks(raw), ...issueMarks(raw), ...given("projects", projectsOf(raw)), ...(listed === undefined ? {} : { listed: { ...listed, ...given("reactions", reactions) } }) };
  }
  const closedBy = raw.state === "MERGED" ? login(raw.mergedBy) : raw.state === "CLOSED" ? lastCloser(raw) : null;
  const references = raw.closingIssuesReferences?.nodes;
  const numbers = Array.isArray(references) ? references.map((one) => Number(one?.number)).filter((number) => Number.isInteger(number) && number > 0) : null;
  // A list GitHub did not give, or gave with no entry it let us read, is left out: not read, not empty.
  const unread = numbers === null || (numbers.length === 0 && references.length > 0);
  const commits = raw.commits?.nodes;
  const head = Array.isArray(commits) && commits.length > 0 ? commits[commits.length - 1] : null;
  return {
    remoteId,
    closedBy,
    ...timelineOf(raw),
    ...(unread ? {} : { closes: numbers }),
    reviewDecision: word(raw.reviewDecision),
    checks: word(head?.commit?.statusCheckRollup?.state),
    ...(Number.isInteger(raw.commits?.totalCount) ? { commitCount: raw.commits.totalCount as number } : {}),
    ...given("commits", pageOf(raw.commitIds, (one) => textOrNull(one.commit?.oid))),
    ...pullRequestMarks(raw),
    ...listFieldsOf(raw),
  };
}

/**
 * How a check that failed ended, in the record's lowercase words: a check run's conclusions, then `error`, which
 * only a commit status has, as it has `failure`. A canceled, skipped or neutral run is no failure.
 */
export const FAILED_CONCLUSIONS = ["failure", "timed_out", "startup_failure", "action_required", "error"] as const;
const STATUS_ONLY = "error";
/** How a check that passed ended, in the same words. A commit status has only `success`. */
export const PASSED_CONCLUSIONS = ["success", "neutral", "skipped"] as const;

/** Every failed and passed attempt of a suite's check runs, not only each check's latest; a canceled one is not asked for. */
const FINISHED_RUNS = `filterBy: {checkType: ALL, conclusions: [${[...FAILED_CONCLUSIONS.filter((one) => one !== STATUS_ONLY), ...PASSED_CONCLUSIONS].join(", ").toUpperCase()}]}`;
const PASSED_RUNS = (name: string): string => `filterBy: {checkName: ${name}, checkType: ALL, conclusions: [SUCCESS]}`;
/** The fields of a finished check that a GitHub Enterprise Server may not have, each left out alone. */
const CHECK_FIELDS = {
  startedAt: { on: "CheckRun", fields: ["startedAt"] },
  runAttempt: { on: "WorkflowRun", fields: ["runAttempt"] },
  workflow: { on: "WorkflowRun", fields: ["workflow"], types: ["Workflow"] },
  ...SUITE_FIELDS,
} satisfies Record<string, LackableFields>;
export type CheckFieldName = keyof typeof CHECK_FIELDS;
/** The fields of a finished check that an answer's errors say the remote lacks. */
export const lackedCheckFields = (errors: readonly unknown[]): CheckFieldName[] => lackedOf(Object.entries(CHECK_FIELDS) as [CheckFieldName, LackableFields][], errors);

type Without = ReadonlySet<CheckFieldName>;
const runFields = (names: readonly string[] | null, without: Without): string =>
  `pageInfo { hasNextPage endCursor } nodes { id name conclusion ${names === null && !without.has("startedAt") ? "startedAt " : ""}completedAt detailsUrl }`;
/** Which workflow, or else which app, a suite's runs belong to, and the event that started them. With none of its fields, the workflow run's id still says that there is one. */
function suiteSourceFields(without: Without): string {
  if (without.has("workflowRun")) return "app { name }";
  const read = [...(without.has("runAttempt") ? [] : ["runAttempt"]), ...(without.has("workflow") ? [] : ["workflow { name }"]), ...(without.has("runEvent") ? [] : ["event"])];
  return `app { name } workflowRun { ${read.length === 0 ? "id" : read.join(" ")} }`;
}
/** The most commits one page of a pull request's checks holds. */
export const COMMITS_PAGE = 100;
/** The most check names one query asks the passes of: each is a list of its own in every suite, and is counted as one. */
export const PASS_NAMES_MAX = 5;

/** A query with the variables its filters use, for the caller to add its own to. */
export type ChecksQuery = { query: string; variables: Record<string, string> };

/**
 * The check runs a read asks each suite for: the failed and the passed ones of every name when `names` is null, under
 * `checkRuns`; else the passed ones of each name, under `passed0`, `passed1` and on. The suites are not
 * filtered by name: GitHub's own filter for that leaves out the suites of GitHub Actions.
 */
function runLists(names: readonly string[] | null): { declared: string; lists: { alias: string; filter: string }[]; variables: Record<string, string> } {
  if (names === null) return { declared: "", lists: [{ alias: "checkRuns", filter: FINISHED_RUNS }], variables: {} };
  return {
    declared: names.map((_, index) => `, $name${index}: String!`).join(""),
    lists: names.map((_, index) => ({ alias: `passed${index}`, filter: PASSED_RUNS(`$name${index}`) })),
    variables: Object.fromEntries(names.map((name, index) => [`name${index}`, name])),
  };
}
const suiteFields = (names: readonly string[] | null, without: Without, runs = 20): string =>
  `pageInfo { hasNextPage endCursor } nodes { id ${names === null ? `${without.has("suiteStatus") ? "" : "status "}${suiteSourceFields(without)} ` : without.has("workflowRun") || without.has("runEvent") ? "" : "workflowRun { event } "}${runLists(names).lists.map(({ alias, filter }) => `${alias}: checkRuns(first: ${runs}, ${filter}) { ${runFields(names, without)} }`).join(" ")} }`;

/** The names under which a suite's answer holds its check runs, each with the names to ask that list's next page for. */
export const runAliases = (names: readonly string[] | null): { alias: string; names: readonly string[] | null }[] =>
  names === null ? [{ alias: "checkRuns", names }] : names.map((name, index) => ({ alias: `passed${index}`, names: [name] }));

/**
 * One pull request's finished checks, or the passed ones of some names, on each of its commits, the newest `last` commits first, then the
 * older ones by `before`. One pull request a query: GitHub counts about 21 rate-limit points for each 100
 * commits asked for, and 20 more for each further name, so `last` is no more than the pull request holds.
 * `without` names the fields the remote lacks, here and in the two queries below.
 */
export function checksQuery(names: readonly string[] | null, without: Without = new Set()): ChecksQuery {
  const { declared, variables } = runLists(names);
  const query = `query($id: ID!, $last: Int!, $before: String${declared}) {
  node(id: $id) {
    ... on PullRequest {
      commits(last: $last, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes { commit { id oid status { contexts { id context state createdAt targetUrl } } checkSuites(first: 20) { ${suiteFields(names, without)} } } }
      }
    }
  }
}`;
  return { query, variables };
}
/** The commits of one pull request alone, each with the cursor the older ones go on from: about 1 rate-limit point for COMMITS_PAGE of them. */
export const PULL_REQUEST_COMMITS_QUERY = `query($id: ID!, $last: Int!, $before: String) {
  node(id: $id) { ... on PullRequest { commits(last: $last, before: $before) { pageInfo { hasPreviousPage } edges { cursor node { commit { id oid } } } } } }
}`;
/** The most commits one ask for the base branch's or a merge queue's reads. */
export const COMMIT_CHECKS_BATCH = 10;
/**
 * The finished checks of some commits and the state of each, whether or not a pull request holds them: by their node ids, or of one commit by
 * its id in git. GitHub counts about 2 rate-limit points for COMMIT_CHECKS_BATCH of them.
 */
export function commitChecksQuery(by: "ids" | "oid", without: Without = new Set()): string {
  const fields = `... on Commit { id oid statusCheckRollup { state } status { contexts { id context state createdAt targetUrl } } checkSuites(first: 20) { ${suiteFields(null, without, 100)} } }`;
  return by === "ids" ? `query($commits: [ID!]!) { nodes(ids: $commits) { ${fields} } }` : `query($owner: String!, $repo: String!, $oid: GitObjectID!) { repository(owner: $owner, name: $repo) { object(oid: $oid) { ${fields} } } }`;
}
/** The check suites of one commit past the first page. */
export function moreSuitesQuery(names: readonly string[] | null, without: Without = new Set()): ChecksQuery {
  const { declared, variables } = runLists(names);
  return { query: `query($id: ID!, $after: String${declared}) { node(id: $id) { ... on Commit { checkSuites(first: 100, after: $after) { ${suiteFields(names, without)} } } } }`, variables };
}
/** The check runs of one check suite past the first page, for the finished ones or for one name's passed ones. */
export function moreRunsQuery(names: readonly string[] | null, without: Without = new Set()): ChecksQuery {
  const { declared, lists, variables } = runLists(names);
  return { query: `query($id: ID!, $after: String${declared}) { node(id: $id) { ... on CheckSuite { ${lists.map(({ alias, filter }) => `${alias}: checkRuns(first: 100, after: $after, ${filter}) { ${runFields(names, without)} }`).join(" ")} } } }`, variables };
}

const webLink = (value: unknown): string | null => (typeof value === "string" && /^https?:\/\//i.test(value) ? value : null);

/** A failed attempt as the record keeps it; null for one that did not fail, or that names no id or commit. */
function failedCheck(id: unknown, name: unknown, headCommit: string, ended: unknown, endedAt: unknown, url: unknown): NewFailedCheck | null {
  const conclusion = word(ended);
  if (conclusion === null || !(FAILED_CONCLUSIONS as readonly string[]).includes(conclusion) || text(id) === "" || headCommit === "") return null;
  return { remoteId: text(id), name: text(name), headCommit, conclusion, endedAt: textOrNull(endedAt), url: webLink(url) };
}

/**
 * What a check suite says of its runs: its workflow, or its app when it has none, that workflow run's newest attempt, and the event that
 * started it: null for a suite with no workflow run, and left out when the remote does not say.
 * A workflow run whose workflow the remote cannot name leaves it null: its app is no stand-in for it.
 */
export type SuiteSource = { workflow: string | null; attempt: number | null; event?: string | null };
export function suiteSource(suite: Json | null | undefined): SuiteSource {
  const workflowRun = (suite?.workflowRun ?? null) as Json | null;
  const attempt = workflowRun?.runAttempt;
  const event = suite?.workflowRun === null ? null : (word(workflowRun?.event) ?? undefined);
  return { workflow: textOrNull(workflowRun === null ? suite?.app?.name : workflowRun.workflow?.name), attempt: typeof attempt === "number" ? attempt : null, event };
}

/** The events whose workflow runs are a branch's own: they run on its commits. A run of an issue, a comment or a release only names one of them, and a pull request's is that pull request's. */
const BRANCH_EVENTS: readonly string[] = ["push", "schedule", "merge_group", "workflow_dispatch", "repository_dispatch", "workflow_run", "dynamic"];
/** The events of a pull request that start a workflow run. */
const PULL_REQUEST_EVENTS_OF_RUNS: readonly string[] = ["pull_request", "pull_request_target", "pull_request_review", "pull_request_review_comment"];
/** Whether a suite is of the branch its commit is on: one of its events started it, or it has no workflow run, as another CI's. One the remote names no event of counts. */
export const isBranchSuite = ({ event }: SuiteSource): boolean => event === undefined || event === null || BRANCH_EVENTS.includes(event);
/** Whether an event of a pull request started a suite. One the remote names no event of counts. */
export const isPullRequestSuite = ({ event }: SuiteSource): boolean => event === undefined || (event !== null && PULL_REQUEST_EVENTS_OF_RUNS.includes(event));

/** Whether an overall result, or the state of one commit status, says that a check has not ended. */
export const isPendingResult = (result: string | null): boolean => result === "pending" || result === "expected";
/** Whether a commit status is still to come; tmb's own mark of the local review is no check. */
export const isStatusRunning = (status: Json | null): boolean => status?.context !== MARK_CONTEXT && isPendingResult(word(status?.state));
/** Whether a suite is one GitHub makes for every installed app at each push, whose app started no run: it stays queued for good, and no check runs in it. */
const isIdleApp = (suite: Json): boolean => ["queued", null].includes(word(suite.status)) && textOrNull(suite.conclusion) === null && (suite.workflowRun ?? null) === null && (suite.checkRuns?.nodes ?? []).length === 0;
/** Whether a check of this suite still runs: the read asks for ended runs alone, so the suite's own status says it. */
export function isSuiteRunning(suite: Json | null): boolean {
  const status = word(suite?.status);
  return status !== null && status !== "completed" && !isIdleApp(suite!);
}

/** A check run on `headCommit` as a failed check, or null when it did not fail. */
export function runAsFailedCheck(run: Json | null, headCommit: string, { workflow }: SuiteSource): NewFailedCheck | null {
  const check = failedCheck(run?.id, run?.name, headCommit, run?.conclusion, run?.completedAt, run?.detailsUrl);
  return check === null ? null : { ...check, workflow };
}

/** A check run on `headCommit` as a passed check, or null when it did not pass, or names no id or no end. */
export function runAsPassedCheck(run: Json | null, headCommit: string, { workflow, attempt }: SuiteSource): NewPassedCheck | null {
  const [conclusion, endedAt] = [word(run?.conclusion), textOrNull(run?.completedAt)];
  if (conclusion === null || !(PASSED_CONCLUSIONS as readonly string[]).includes(conclusion) || endedAt === null || text(run?.id) === "") return null;
  return { remoteId: text(run?.id), name: text(run?.name), workflow, headCommit, conclusion, suiteAttempt: attempt, startedAt: textOrNull(run?.startedAt), endedAt, url: webLink(run?.detailsUrl) };
}

/** A commit status on `headCommit` as a passed check, or null when it is no success or is tmb's own mark of the local review. */
export const statusAsPassedCheck = (status: Json | null, headCommit: string): NewPassedCheck | null =>
  status?.context === MARK_CONTEXT ? null : runAsPassedCheck({ id: status?.id, name: status?.context, conclusion: status?.state, completedAt: status?.createdAt, detailsUrl: status?.targetUrl }, headCommit, { workflow: null, attempt: null });

/**
 * A commit status on `headCommit` as a failed check, or null when it did not fail or is tmb's own mark of the local
 * review, which the record holds already. A status has no log and no annotation, so it names nothing inside it.
 */
export function statusAsFailedCheck(status: Json | null, headCommit: string): NewFailedCheck | null {
  const check = status?.context === MARK_CONTEXT ? null : failedCheck(status?.id, status?.context, headCommit, status?.state, status?.createdAt, status?.targetUrl);
  return check === null ? null : { ...check, failures: [] };
}

/**
 * The path of the log of the GitHub Actions job a check's link names, or null when it is no job of this repo. An
 * outside app sets its check's link to any address, so only the exact form is taken, and only the job's id from it.
 */
export function jobLogPath(url: string | null, repo: Repo): string | null {
  const found = /^https:\/\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/actions\/runs\/\d+\/job\/(\d+)$/.exec(url ?? "");
  // GitHub ignores case in hosts, owners and names.
  if (found === null || [repo.host, repo.owner, repo.name].some((part, index) => part.toLowerCase() !== found[index + 1]!.toLowerCase())) return null;
  return `repos/${repo.owner}/${repo.name}/actions/jobs/${found[4]}/logs`;
}

/** The annotations of one check run, by its node id: a code scan's hold its alerts. */
export const ANNOTATIONS_QUERY = "query($id: ID!) { node(id: $id) { ... on CheckRun { annotations(first: 100) { nodes { title annotationLevel } } } } }";

/** A passed attempt of a check by its name. */
export type NamedPass = CheckPass & { name: string };

function passedCheck(name: unknown, commit: string, ended: unknown, at: unknown): NamedPass | null {
  const when = textOrNull(at);
  return word(ended) === "success" && when !== null ? { name: text(name), commit, at: when } : null;
}

/** A check run on `commit` as a pass, or null when it did not pass or names no end. */
export const runAsPass = (run: Json | null, commit: string): NamedPass | null => passedCheck(run?.name, commit, run?.conclusion, run?.completedAt);

/** A commit status on `commit` as a pass, or null when it is no success. */
export const statusAsPass = (status: Json | null, commit: string): NamedPass | null => passedCheck(status?.context, commit, status?.state, status?.createdAt);
