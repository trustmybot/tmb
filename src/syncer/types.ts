// What the syncer's reader hands back: the remote's issues, comments, pull requests and
// milestones as plain values that name no vendor, and what the caller keeps for the next read.
// The reader only reads. It writes nothing to the remote and nothing to the record.
import type { ReleaseLists, RemoteLabel, RemoteReview } from "../engine/index.ts";

/** What every mirrored item carries, matching the record's remote columns. */
export type RemoteItem = {
  /** The remote repository the item is in, as `host/owner/name`. */
  remote: string;
  /** The remote's own id for the item, which a rename or a transfer does not change. */
  remoteId: string;
  /** The remote's time of last change, ISO 8601. */
  remoteUpdatedAt: string;
  /** True when the remote no longer has it. A list never says so; only a direct ask does. */
  gone: boolean;
  /** Its address on the remote. */
  url: string;
  /** The remote account that wrote it, or null when the remote names none. */
  author: string | null;
  /**
   * The author's role on the remote in the remote's words: OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR,
   * FIRST_TIME_CONTRIBUTOR, FIRST_TIMER, NONE or MANNEQUIN; null or left out when the remote names none. It tells
   * a maintainer's text from a stranger's, as a public repository lets anyone comment.
   */
  authorAssociation?: string | null;
  createdAt: string;
};

/** The number of each reaction by the remote's name for it, those with none left out. */
export type Reactions = Record<string, number>;

/** Whether an item's conversation is locked, and why in the remote's words. As every optional field here, left out or null is the remote giving none. */
type Lock = { locked?: boolean | null; lockReason?: string | null };

export type RemoteIssue = RemoteItem & Lock & {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  /** Why it closed, in the remote's words. */
  stateReason: string | null;
  /** Its status, in the record's word for GitHub's name; a name the record does not list as GitHub wrote it; null when it shows none. */
  status: string | null;
  /** Set where the answer does not name the status at all: `status` is then null and is no word on it. */
  statusLeftOut?: true;
  /** The category the remote puts that status in, by its key; null when it shows no status, or names no category for one the record does not list. */
  statusCategory: string | null;
  /** The kind of work, in the remote's words. */
  type: string | null;
  labels: string[];
  /** What the same answer says of each of those labels, one it gives no color for left out. */
  labelDetails?: RemoteLabel[];
  assignees: string[];
  /** Its issue fields by name, each value as text; null when the remote's answer holds no fields. */
  fields: Record<string, string> | null;
  /** The remote id of its milestone. */
  milestoneRemoteId: string | null;
  closedAt?: string | null;
  reactions?: Reactions | null;
  /** How many sub-issues it has, and how many of them are completed. */
  subIssues?: { total: number; completed: number } | null;
  /** Whether a comment is pinned on it. */
  pinnedComment?: boolean | null;
};

export type RemoteComment = RemoteItem & {
  body: string;
  /** What it is written on. A list names the parent by number, not by remote id. */
  on: { kind: "issue" | "pull_request"; number: number };
  /** A review comment is written on a line of a pull request's change. */
  review: boolean;
  reactions?: Reactions | null;
  /** Whether it is pinned on its issue, and whether it is hidden. */
  pinned?: boolean | null;
  minimized?: boolean | null;
  /** Why it is hidden, in the remote's words in lowercase, such as spam. */
  minimizedReason?: string | null;
  /** A review comment's place in the change; left out for any other. */
  place?: ReviewPlace;
};

/** Where a review comment is written, in the remote's words. A line or a side is null where the remote names none, as on a whole file. */
export type ReviewPlace = {
  path: string | null;
  line: number | null;
  startLine: number | null;
  side: string | null;
  startSide: string | null;
  /** The number the remote gives the comment it replies to, which ends that comment's address. */
  replyTo: string | null;
  /** The number of the review it belongs to. */
  reviewId: string | null;
  /** The commit it is on now, and the one it was written on. */
  commit: string | null;
  originalCommit: string | null;
  diffHunk: string | null;
  /** Whether it is on a line or on the whole file. */
  subjectType: string | null;
};

export type RemotePullRequest = RemoteItem & Lock & {
  number: number;
  title: string;
  body: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  /** The commit at its tip. */
  headCommit: string | null;
  /** The repository it merges into, and the one its branch is in. They differ for a fork. */
  baseRemote: string | null;
  headRemote: string | null;
  baseBranch: string | null;
  headBranch: string | null;
  labels: string[];
  /** What the same answer says of each of those labels, one it gives no color for left out. */
  labelDetails?: RemoteLabel[];
  assignees: string[];
  /** The accounts and the teams asked to review it. */
  requestedReviewers?: string[] | null;
  requestedTeams?: string[] | null;
  closedAt?: string | null;
  mergedAt?: string | null;
  /** The commit its merge made; null until it is merged. */
  mergeCommit?: string | null;
  /** How it merges by itself once it may, such as squash; null when that is not turned on. */
  autoMerge?: string | null;
  milestoneRemoteId: string | null;
};

export type RemoteMilestone = RemoteItem & {
  number: number;
  title: string;
  description: string;
  /** The day it is due, as YYYY-MM-DD; null for none. */
  dueOn: string | null;
  state: "open" | "closed";
  openIssues?: number | null;
  closedIssues?: number | null;
  closedAt?: string | null;
};

/** The lists the reader asks for, each with its own tag and since-time. */
export const LISTS = ["issues", "comments", "review_comments", "pull_requests", "milestones", "releases", "tags"] as const;
export type ListName = (typeof LISTS)[number];
/** The two lists `sync.releases` switches on; GitHub names a release's commit only in the list of tags. */
export const RELEASE_LISTS: readonly ListName[] = ["releases", "tags"];

/**
 * Where one list stopped: the tag the remote gave, the time the next read asks from, and, after
 * a read cut short on a list with no "updated since", where the next read carries on. The caller
 * stores `resume` as it is and hands it back; only the reader reads it. For the releases and the
 * tags `since` is when the last read from the first page began, as neither takes "updated since".
 */
export type ListKept = { tag: string | null; since: string | null; resume?: string | null };

/** What the caller keeps between reads. A lost one costs one read of everything. */
export type Kept = {
  lists: Partial<Record<ListName, ListKept>>;
  /** The floor: no triggered read before this time. A forced read ignores it. */
  notBefore: string | null;
  /** Set when the remote asked for a wait. No read at all before it, forced or not. */
  waitUntil: string | null;
};

export const NOTHING_KEPT: Kept = { lists: {}, notBefore: null, waitUntil: null };

/** Why the remote was not read. `no_client` is a missing `gh`, which is fixed by installing it. `too_soon` is the floor or the remote's wait, not a failure. */
export type Cannot = "not_github" | "no_client" | "no_sign_in" | "no_network" | "rate_limited" | "too_soon" | "failed";

export type Changes = {
  issues: RemoteIssue[];
  comments: RemoteComment[];
  pullRequests: RemotePullRequest[];
  milestones: RemoteMilestone[];
  /** The releases and tags of `remote`; left out when neither was read or both answered "not modified". */
  releases?: ReleaseLists & { remote: string };
};

export type ReadAnswer =
  | ({
      ok: true;
      remote: string;
      /** False when nothing changed: every list answered "not modified". */
      changed: boolean;
      /** Lists cut short by the page limit. Each carries on from where it stopped at the next read. */
      incomplete: ListName[];
      /** How many requests counted against the remote's hourly limit. */
      requests: number;
      keep: Kept;
    } & Changes)
  | { ok: false; cannot: Cannot; why: string; keep: Kept };

/** One item asked for directly, which is the only way to learn it was deleted or moved. */
export type ItemAnswer =
  | { ok: true; gone: true }
  | { ok: true; gone: false; item: RemoteIssue | RemotePullRequest | RemoteMilestone | RemoteComment }
  | { ok: false; cannot: Cannot; why: string; waitUntil: string | null };

/** The review comments of one thread: what holds for the thread, and each comment read with its own mark. */
export type ReviewThread = {
  resolved: boolean | null;
  resolvedBy: string | null;
  /** Whether the change moved on past it. */
  outdated: boolean | null;
  comments: { remoteId: string; minimized: boolean | null; minimizedReason: string | null }[];
};

/** One change on an item's timeline: what it did, in the remote's words such as closed or renamed_title, the login that did it, null when the remote names none, and when; `field` names the issue field a change of one was made to, and `value` what it set, null for none, left out when the remote does not say. */
export type TimelineItem = { kind: string; account: string | null; at: string; field?: string; value?: string | null };

/**
 * What a list gives of an issue or a pull request, read by the batched ask instead, for a row held from before the
 * record kept these: each field as `RemoteIssue` and `RemotePullRequest` name it. A field left out was not asked for or
 * not given; null is the remote naming none.
 */
export type ListFields = Partial<Pick<RemoteItem, "author" | "authorAssociation" | "createdAt"> & Pick<RemoteIssue, "reactions" | "subIssues"> & Pick<RemotePullRequest, "title" | "body" | "baseBranch" | "headBranch" | "closedAt" | "mergedAt" | "mergeCommit" | "autoMerge" | "requestedReviewers" | "requestedTeams">> & Lock;

/** One time a pull request was taken out of a merge queue: why, in the remote's words such as merged, and the queue's own commit, with its parents and the result of its checks. */
export type QueueDrop = { reason: string | null; at: string; id: string; commit: string; parents: string[]; checks: string | null };

/**
 * A commit the base branch was at: its remote id, its id in git, and the remote id of a pull request it came with. `checks` is a signature of
 * its check suites and commit statuses, another once one of them changed and null for no check; `isGreen` says that all ended and passed, and
 * `isWhole` that the remote gave every suite.
 */
export type BaseCommit = { id: string; commit: string; checks: string | null; isGreen: boolean; isWhole: boolean; pullRequest: string | null };

/**
 * What a list leaves out of an issue or a pull request, asked for in one batched ask for the items
 * a list showed as changed. A field left out was not asked for; null is the remote naming none.
 */
export type RemoteDetails = {
  remoteId: string;
  /** The account that closed it, or merged a pull request; null while open or when the remote names none. */
  closedBy: string | null;
  /** Its newest changes on the remote, oldest first; left out when the remote gives no such list. */
  timeline?: TimelineItem[];
  /** A pull request's: the numbers of the issues it closes. */
  closes?: number[];
  /** A pull request's review decision, in the remote's words, such as approved. */
  reviewDecision?: string | null;
  /** The result of the checks on a pull request's head commit, in the remote's words, such as success. */
  checks?: string | null;
  /** How many commits a pull request holds, so the ask for its checks is no larger than it. */
  commitCount?: number;
  /** The ids of a pull request's first commits, oldest first; `cut` when it has more than were read. */
  commits?: { items: string[]; cut: boolean };
  /** A pull request's size. */
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  /** Whether a pull request can merge, and how it stands, as the remote last worked them out, in its words. */
  mergeable?: string | null;
  mergeState?: string | null;
  /** Whether a pull request waits in the merge queue, and its place there. */
  mergeQueue?: { queued: boolean; position: number | null };
  /** The newest times a pull request was taken out of a merge queue, oldest first. */
  queueDrops?: QueueDrop[];
  reactions?: Reactions;
  /** A pull request's newest reviews and review threads; `cut` when it has more than were read. */
  reviews?: { items: RemoteReview[]; cut: boolean };
  threads?: { items: ReviewThread[]; cut: boolean };
  /** An issue's: the remote id of its parent issue, or null when it has none. */
  parent?: string | null;
  /** An issue's: the remote ids of the issues it is blocked by. */
  blockedBy?: string[];
  /** An issue's: the remote id of the issue it is a duplicate of, or null when it is none. */
  duplicateOf?: string | null;
  /** An issue's: whether it is pinned in its repository, and the names of the branches linked to it. */
  pinned?: boolean;
  linkedBranches?: string[];
  /** An issue's: the Projects it is in by title, each with its single-value fields by name, as text. */
  projects?: Record<string, Record<string, string>>;
  /** An issue's: its parent, its blocked-by issues and the one it duplicates that are open, with what asking for one by itself needs. */
  openLinks?: { remoteId: string; number: number; repository: string }[];
  /** What a list gives of it; left out unless the ask was for the list's fields, as only a backfill's is. */
  listed?: ListFields;
};

/**
 * What the batched ask found, by remote id. An item the remote no longer has is answered with
 * nothing. `missed` lists the ids not answered, because an ask failed or the remote asked for a
 * wait, with why; the caller asks for them again at the next read. `rejected` lists the ids the
 * remote refused even alone, with why; they are not asked again.
 */
export type DetailsAnswer = {
  found: Map<string, RemoteDetails>;
  missed: string[];
  requests: number;
  failure: { cannot: Cannot; why: string; waitUntil: string | null } | null;
  rejected: { id: string; why: string }[];
  /** Whether the sign-in lacks the scope a Project needs; left out when no answer told. */
  lacksProjectScope?: boolean;
};
