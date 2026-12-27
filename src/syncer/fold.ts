// The syncer's folding half: what the reader found on the remote, written into the record as
// events by tmb's syncer (trustmybot/tmb#70). A row is found by the remote's own id, so a rename
// or a transfer changes the row and never makes a second one. A held row that already says what
// the remote says gets no event, so a poll that finds nothing new writes nothing. A local row,
// with no remote id, is never found here and never changed, but for a local milestone whose title the
// remote's takes, and a local issue tmb posted, which becomes the row of the issue that made; a note or a decision tmb posted takes only
// its comment's place on the remote, and is found by its id from then on, as one an older tmb published is. A text of the user's, also of such a
// note or decision, is taken only from an edit they made: until that is known, the row keeps its own (remote-edits.ts).
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { accountTeams, attributionColumns, attributionOf, type PendingPost, closeIssuesIfDone, isCloseDue, isTicksAlone, issuesNoLongerKeptOpen, keepsText, loginsOfText, loginsOnIssue, meetEdits, moveIssues, newlyMet, pendingIssueClose, readAttribution, readOwnAttribution, type RemoteEdit, type RemoteEditJudgment, takeEdit, trySendPendingMarks, type Feature, type RemoteIssueWriter, type Actor, type GithubRepo, type LinkEvidence, githubRepoOf, issueRemoteOf, issueRepoOf, loginsByRepo, loginsOf, type MirroredRow, postRow, PRIORITY_FIELD, priorityIn, readSettings, repoOfPost, repoOfRow, type SeenAccount, type Settings, type SyncFilter, syncOf, settleFeatureByPullRequest, settleTaskByPullRequest, type Store, UNTITLED, userLogins, ValueError } from "../engine/index.ts";
import { accountOfChange } from "./change-accounts.ts";
import { commentsPosted, settlePostedComment } from "./comment-posts.ts";
import { issuesPosted, settlePosted } from "./issue-posts.ts";
import { isMention, teamsMentioned } from "./mentions.ts";
import { type Noted, OldItems } from "./old-items.ts";
import { keepJudged, linkByEvidence, linkTasks } from "./pull-request-links.ts";
import { followRead, keyOf } from "./remote-values.ts";
import type { Changes, RemoteComment, RemoteDetails, RemoteIssue, RemoteItem, RemoteMilestone, RemotePullRequest } from "./types.ts";

/**
 * An item the batched ask is for: its kind, its remote id, and whether the fold writes, or wrote,
 * its close or merge, whose event then names the account that did it. On the details row, an item
 * may also owe its own comments, asked for by `comments`, its number; `details` false says the
 * batched ask answered already, so only the comments are owed. `Noted` says so of those comments.
 */
export type DetailsWanted = { kind: "issue" | "pull_request"; remoteId: string; close: boolean; comments?: number; details?: false } & Noted;

/** Why an item is asked for by itself, by the filter value it matches: a comment mentions the project's account or a team it is in on it, or the account commented on or reviewed it. */
export type OwedReason = Extract<SyncFilter, "mentioned" | "commented" | "team-mentioned">;

/**
 * An issue or pull request the record does not hold that a comment or a review ties to the project's account, by its number on
 * its remote. `member` says a comment that mentions the account is one `mentions_from = "members"` counts, should the setting
 * change before the item is asked for; `teamMember` says so of one that mentions a team of the account.
 */
export type OwedItem = { kind: "issue" | "pull_request"; number: number; reasons: OwedReason[]; member?: true; teamMember?: true } & Noted;

/** An issue or pull request one fold made a row for. */
export type Taken = { kind: "issue" | "pull_request"; remoteId: string; number: number; createdAt: string; noted: Noted };

/** What one fold did. A comment whose issue or pull request the record does not hold is skipped, as is a blank one, a note or a decision tmb posted, and a closed issue never held when only the open ones are copied. */
export type FoldCount = { created: number; updated: number; skipped: number };

const shortId = (id: string): string => id.slice(-8).toLowerCase();

/** The title `held` stands in for, when it is the stand-in title of the milestone `id`; null when it is none. */
function titleStoodInFor(held: string, id: string): string | null {
  const mark = new RegExp(` \\(stand-in ${shortId(id)}(?: \\d+)?\\)$`).exec(held);
  return mark === null ? null : held.slice(0, mark.index);
}

/** tmb's syncer, naming the remote account that made the change when the remote says who. */
export function syncerActor(account: string | null): Actor {
  return account === null || account === "" ? { kind: "tmb", source: "syncer" } : { kind: "tmb", source: "syncer", remote: account };
}

/** The remote columns every mirrored row keeps; a row seen again is no longer gone. */
function remoteColumns(item: RemoteItem): Record<string, unknown> {
  return { remote: item.remote, remote_id: item.remoteId, remote_updated_at: item.remoteUpdatedAt, remote_gone_at: null };
}

/** When the remote says an issue, a comment or a pull request was opened; a row brought in before the column gets it at its next fold. */
const openedOnRemote = (item: RemoteItem): Record<string, unknown> => (item.createdAt === "" ? {} : { remote_created_at: item.createdAt });

/** The columns of `next` that differ from the held row; the remote's time alone is no change. */
function differences(held: MirroredRow, next: Record<string, unknown>): Record<string, unknown> {
  const changed: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(next)) {
    if (column === "remote_updated_at") continue;
    const stored = held[column] ?? null;
    // JSON is compared by what it says, so the order the remote gives an object's keys in is no change.
    const same = typeof value === "object" && value !== null ? typeof stored === "string" && isDeepStrictEqual(JSON.parse(stored), value) : stored === (typeof value === "boolean" ? Number(value) : (value ?? null));
    if (!same) changed[column] = value;
  }
  return changed;
}

const lockColumns = (item: RemoteIssue | RemotePullRequest): Record<string, unknown> => ({ locked: item.locked ?? null, lock_reason: item.lockReason ?? null });

/** What a comment keeps beside its text; a comment on no line of a change has no place. */
function commentColumns(comment: RemoteComment): Record<string, unknown> {
  const place = comment.place;
  return {
    url: comment.url === "" ? null : comment.url,
    review_comment: comment.review,
    path: place?.path ?? null,
    line: place?.line ?? null,
    start_line: place?.startLine ?? null,
    side: place?.side ?? null,
    start_side: place?.startSide ?? null,
    reply_to: place?.replyTo ?? null,
    remote_review_id: place?.reviewId ?? null,
    commit_sha: place?.commit ?? null,
    original_commit_sha: place?.originalCommit ?? null,
    diff_hunk: place?.diffHunk ?? null,
    subject_type: place?.subjectType ?? null,
    reactions: comment.reactions ?? null,
    pinned: comment.pinned ?? null,
    // A review comment's mark comes with its thread, from the batched ask.
    ...(comment.review ? {} : { minimized: comment.minimized ?? null, minimized_reason: comment.minimizedReason ?? null }),
  };
}

/** What a review thread says of each comment read with it, by the comment's remote id; a mark the remote did not give is left out. */
function threadColumns(details: RemoteDetails): [string, Record<string, unknown>][] {
  return (details.threads?.items ?? []).flatMap((thread) =>
    thread.comments.map((comment): [string, Record<string, unknown>] => [
      comment.remoteId,
      {
        ...(thread.resolved === null ? {} : { thread_resolved: thread.resolved, thread_resolved_by: thread.resolvedBy }),
        ...(thread.outdated === null ? {} : { thread_outdated: thread.outdated }),
        ...(comment.minimized === null ? {} : { minimized: comment.minimized, minimized_reason: comment.minimizedReason }),
      },
    ]),
  );
}

/** An issue's or a pull request's columns the batched ask fills, in the record's shapes; a field it did not ask for is left out. */
function detailColumns(details: RemoteDetails): Record<string, unknown> {
  const columns: Record<string, unknown> = {};
  if (details.closes !== undefined) Object.assign(columns, { closes: details.closes, closes_read: true });
  if (details.reviewDecision !== undefined) columns.review_decision = details.reviewDecision;
  if (details.checks !== undefined) columns.checks = details.checks;
  if (details.mergeQueue !== undefined) Object.assign(columns, { in_merge_queue: details.mergeQueue.queued, merge_queue_position: details.mergeQueue.position });
  const plain = {
    commit_count: details.commitCount,
    additions: details.additions,
    deletions: details.deletions,
    changed_files: details.changedFiles,
    mergeable: details.mergeable,
    merge_state: details.mergeState,
    reactions: details.reactions,
    reviews_cut: details.reviews?.cut,
    review_threads_cut: details.threads?.cut,
    pinned: details.pinned,
    linked_branches: details.linkedBranches,
  };
  for (const [column, value] of Object.entries(plain)) if (value !== undefined) columns[column] = value;
  return columns;
}

/**
 * An issue's `fields`: the issue fields the list gave, `listed`, and the batched ask's Projects under `projects`, each
 * as the held row has it when its read gave none. An issue field of that very name keeps its place. Nothing when
 * neither read says anything new.
 */
function fieldsColumn(held: MirroredRow | null, listed: RemoteIssue["fields"], projects: RemoteDetails["projects"]): { fields?: Record<string, unknown> } {
  const before = typeof held?.fields === "string" ? (JSON.parse(held.fields) as Record<string, unknown>) : null;
  const inProjects = projects ?? (typeof before?.projects === "object" ? before.projects : null) ?? {};
  const none = Object.keys(inProjects).length === 0;
  if (listed === null && (projects === undefined || (before === null && none))) return {};
  const own = listed ?? Object.fromEntries(Object.entries(before ?? {}).filter(([, value]) => typeof value === "string"));
  return { fields: { ...(none ? {} : { projects: inProjects }), ...own } };
}

/**
 * An issue's `priority`, by its issue field `Priority`: the value the list gave; none once GitHub's was taken off; and nothing to set when the
 * list gave no fields, or gave none where the held row had none of GitHub's either, as its priority was then set in tmb before the issue was mirrored.
 */
function priorityColumn(held: MirroredRow | null, listed: RemoteIssue["fields"]): { priority?: string | null } {
  if (listed === null) return {};
  const priority = priorityIn(listed);
  return priority !== null || (typeof held?.fields === "string" && priorityIn(JSON.parse(held.fields) as Record<string, unknown>) !== null) ? { priority } : {};
}

/**
 * An issue's status and its category. An answer that leaves the status out changes neither, but where the state is another one: the
 * remote moves the status with it, so the held one is over and none is known.
 */
function statusColumns(held: MirroredRow | null, { state, status, statusCategory, statusLeftOut }: RemoteIssue): { status?: string | null; status_category?: string | null } {
  return statusLeftOut && held !== null && held.state === state ? {} : { status, status_category: statusCategory };
}

/** A link the syncer wrote, which the remote may take back; one written by anyone else stays. */
const bySyncer = (actor: Actor): boolean => actor.kind === "tmb" && actor.source === "syncer";

/** The row a held comment already sits under. */
function heldParent(held: MirroredRow): { issue_id: string } | { pull_request_id: string } {
  return held.pull_request_id !== null && held.pull_request_id !== undefined ? { pull_request_id: String(held.pull_request_id) } : { issue_id: String(held.issue_id) };
}

function matchesRepository(remote: string | null, repo: GithubRepo | null): boolean {
  return repo !== null && remote?.toLowerCase() === `${repo.host}/${repo.owner}/${repo.name}`.toLowerCase();
}

function matchesDelivery(
  store: Store,
  owner: { repo: string | null },
  branch: string | null,
  pullRequest: RemotePullRequest,
  featureBase?: string,
): boolean {
  const repo = repoOfRow(store, dirname(store.folder), owner);
  const baseBranch = featureBase ?? repo.baseBranch;
  if (baseBranch === null || pullRequest.baseBranch !== baseBranch || branch === null || pullRequest.headBranch !== branch) return false;
  const destination = issueRepoOf(repo.dir, issueRemoteOf(readSettings(store), owner.repo));
  return matchesRepository(pullRequest.baseRemote, destination) && matchesRepository(pullRequest.headRemote, githubRepoOf(repo.dir));
}

/** The feature branch or truest task a pull request tmb has not linked yet delivers. */
type Work = { featureId: string | null; taskId: string | null };

/** Whether the remote says the pull request was opened at or after `start`; the remote keeps whole seconds. */
function openedSince(pullRequest: RemotePullRequest, start: string): boolean {
  return Date.parse(pullRequest.createdAt) >= Math.floor(Date.parse(start) / 1000) * 1000;
}

/**
 * Whether a pull request from `feature`'s branch belongs to the branch's current round, which starts
 * when it was made or last reopened. One merged was opened in that round, and so was one of a closed
 * branch; a merged branch takes no open one.
 */
function ofLastRound(store: Store, feature: Feature, pullRequest: RemotePullRequest): boolean {
  if (pullRequest.state === "open" && feature.state !== "closed") return feature.state !== "merged";
  const started = store.history(feature.id).findLast((event) => event.type === "created" || (event.type === "updated" && event.data.reopened === true));
  return started !== undefined && openedSince(pullRequest, started.at);
}

/**
 * The work of tmb's that a pull request opened without tmb delivers: the feature branch, else the
 * truest task, whose branch is its head and base branch its base, in the same repositories
 * (matchesDelivery). One closed without a merge is linked to nothing, so it moves nothing.
 */
function workOf(store: Store, pullRequest: RemotePullRequest): Work | null {
  const branch = pullRequest.headBranch;
  if (branch === null || pullRequest.state === "closed") return null;
  const feature = store.findFeature(branch);
  if (feature !== null && feature.state !== "abandoned" && matchesDelivery(store, feature, feature.name, pullRequest, feature.baseBranch) && ofLastRound(store, feature, pullRequest)) {
    // An older pull request than the one the branch already has must not take its place.
    const current = store.mirror.currentPullRequestOf(feature.id);
    const older = typeof current?.remote_created_at === "string" && Date.parse(pullRequest.createdAt) < Date.parse(current.remote_created_at);
    return older ? null : { featureId: feature.id, taskId: null };
  }
  const task = store
    .listTasks()
    .find((each) => each.reviewMode === "truest" && each.branch === branch && each.state !== "done" && each.state !== "abandoned");
  if (task === undefined || !matchesDelivery(store, task, task.branch, pullRequest) || !openedSince(pullRequest, task.createdAt)) return null;
  return { featureId: null, taskId: task.id };
}

/** An issue's title as the record holds it. */
const titleOf = ({ title }: RemoteIssue): string => (title.trim() === "" ? UNTITLED : title);

/** The text of a note or a decision tmb posted, whoever gh was signed in as, without its attribution line, and what that line says. */
function postedText({ body }: { body: string }): { body: string } & ReturnType<typeof attributionColumns> {
  const read = readAttribution(body);
  return { body: read?.text ?? body, ...attributionColumns(read) };
}

export class Folder {
  /** The setting in force; with no settings given, everything comes in but what `openOnly` leaves out. */
  private readonly sync: ReturnType<typeof syncOf> | null;
  /** The account's logins, in lower case; null when it is not set. */
  private readonly logins: ReadonlySet<string> | null;
  /** The logins in force for the other repos on the remote, read once an item of one comes. */
  private loginsElsewhere: ReturnType<typeof loginsByRepo> | null = null;
  private readonly issuesToClose = new Set<string>();
  /** The issues of work a newly linked pull request puts in review. */
  private readonly issuesToReview = new Set<string>();

  async closeSettledIssues(writer: RemoteIssueWriter | undefined): Promise<string[]> {
    const reviewing = [...this.issuesToReview];
    this.issuesToReview.clear();
    // Moved first and waited for, so a close that follows sees what the move wrote.
    await moveIssues(this.store, { kind: "tmb", source: "syncer" }, reviewing, "in_review", writer);
    const issues = [...this.issuesToClose, ...issuesNoLongerKeptOpen(this.store)];
    this.issuesToClose.clear();
    return closeIssuesIfDone(this.store, { kind: "tmb", source: "syncer" }, issues, writer);
  }

  /**
   * Which new items are old. The created event of one is marked `past`, which is no column, so the planner is told of it in a count and not by itself.
   */
  old = new OldItems(null);
  readonly count: FoldCount = { created: 0, updated: 0, skipped: 0 };
  /** The remote this folder's items are read from, by the name it was asked under; null when the caller gives none. */
  remote: string | null = null;
  /** The posts of local issues that made items of this fold, by the item's remote id. */
  private posts: ReadonlyMap<string, PendingPost> = new Map();
  /** The posts of notes and decisions that made comments of this fold, by the comment's remote id. */
  private commentPosts: ReadonlyMap<string, PendingPost> = new Map();
  /** The transferred issue being folded as the row of its new id, with the row it was held as. */
  private transferred: { remoteId: string; from: string } | null = null;
  private repoId: string | null = null;
  /** What the record holds to link a pull request by, read once a fold, when one first needs it. */
  private evidence: LinkEvidence | null = null;
  /** The pull requests this fold applied the evidence rule to. */
  private judged: string[] = [];
  /** The remote ids of the pull requests to link to their tasks, once their commits are written. */
  private readonly toLink = new Set<string>();
  /** The logins the items folded so far name, not written yet. */
  private readonly seen: SeenAccount[] = [];
  /** The issues and pull requests this folder made rows for. */
  readonly taken: Taken[] = [];

  /**
   * `repoPath` is the repo's path in the project, `.` for the project folder itself. `settings`, those in
   * force for that repo, say which items not held yet come in; without them, `openOnly` skips a closed issue. The accounts held of the repo take
   * the settings' logins as the project's own first, so for as long as the folder is used their rows say what the setting does. `began` is
   * asked at the fold when the read of what it folds began, for what may be said since of a value nobody could be sure of; null says nothing of one.
   */
  constructor(
    private readonly store: Store,
    private readonly repoPath: string,
    private readonly openOnly = false,
    private readonly settings: Settings | null = null,
    private readonly began: () => string | null = () => null,
  ) {
    this.sync = settings === null ? null : syncOf(settings);
    this.logins = loginsOf(settings?.account ?? null);
    const repoId = settings === null ? null : store.findRepo(repoPath);
    if (repoId !== null) store.accounts.applyOwn(syncerActor(null), () => this.logins, repoId);
  }

  /** What the batched ask found, by remote id; empty until `fold` is given it. */
  private details: ReadonlyMap<string, RemoteDetails> = new Map();
  /** The items whose close or merge this fold wrote with the account that did it. */
  private readonly named = new Set<string>();
  /** What the threads read so far say of their comments, by remote id: a comment owed since its item was taken is folded after them. */
  private readonly threadMarks = new Map<string, Record<string, unknown>>();
  /** The items taken whatever the state and filter: a held item back under a new id, and an issue asked for by name. */
  private readonly heldAnyway = new Set<string>();

  /** The items the record does not hold that a comment this folder read ties to the account, one entry a comment, while their kind's filter takes that reason. */
  readonly itemsOwed: OwedItem[] = [];
  /** The items a comment mentions the account on, by remote id: the `mentioned` filter takes them as it takes one whose own text does. */
  private readonly mentionedInComment = new Set<string>();
  /** The items a comment mentions a team of the account on, by remote id: the `team-mentioned` filter takes them. */
  private readonly teamMentionedInComment = new Set<string>();
  /** The account's teams on each remote an item was on, by the remote. */
  private readonly teams = new Map<string, ReadonlySet<string>>();
  /** The items the account commented on or reviewed, by remote id: the `commented` filter takes them. */
  private readonly commentedOn = new Set<string>();

  /** Notes why this item was owed, so the filter value of each reason takes it, a mention only if its comment counts; its state still decides. */
  takeAsOwed(remoteId: string, { reasons, member, teamMember }: OwedItem): void {
    if (reasons.includes("mentioned") && (member === true || !this.membersOnly)) this.mentionedInComment.add(remoteId);
    if (reasons.includes("team-mentioned") && (teamMember === true || !this.membersOnly)) this.teamMentionedInComment.add(remoteId);
    if (reasons.includes("commented")) this.commentedOn.add(remoteId);
  }

  /** Whether a login is one of the project's account. */
  private isAccount(login: string | null): boolean {
    return login !== null && this.store.accounts.isOwn(this.store.findRepo(this.repoPath), login, this.logins);
  }

  /** Whether only a member's mention brings an item in. */
  private get membersOnly(): boolean {
    return this.sync?.mentions_from === "members";
  }

  /** Whether a post's writer is the project's account or an owner, member or collaborator of the repo; an unknown role is no member's. */
  private byMember(post: { author: string | null; authorAssociation?: string | null }): boolean {
    return postRow(post.author, post.authorAssociation ?? null, this.logins, null) !== 4;
  }

  /** The slugs of the teams of a remote's owner that the account is in. */
  private teamsOn(remote: string): ReadonlySet<string> {
    const known = this.teams.get(remote) ?? (this.settings === null ? new Set<string>() : accountTeams(this.store, this.settings, remote));
    this.teams.set(remote, known);
    return known;
  }

  /** The account's teams that a post's text mentions. */
  private teamsIn(post: { remote: string; body: string; author: string | null }): string[] {
    return teamsMentioned(post, post.remote.split("/")[1] ?? "", this.teamsOn(post.remote), this.logins);
  }

  /**
   * The `mentioned` and `mentioned_teams` columns of a post whose text mentions the account, or teams it is in, now; nothing
   * otherwise, so a mark once set stays when an edit removes the mention. The teams the row `held` stay before the new ones.
   */
  private mentionColumns(post: { remote: string; body: string; author: string | null }, held: MirroredRow | null): { mentioned?: true; mentioned_teams?: string[] } {
    const before = typeof held?.mentioned_teams === "string" ? (JSON.parse(held.mentioned_teams) as string[]) : [];
    const found = this.teamsIn(post).filter((slug) => !before.includes(slug));
    return { ...(isMention(post, this.logins) ? { mentioned: true } : {}), ...(found.length > 0 ? { mentioned_teams: [...before, ...found] } : {}) };
  }

  /** Takes this item whatever the state and filter. */
  takeAnyway(remoteId: string): void {
    this.heldAnyway.add(remoteId);
  }

  /**
   * Whether the record takes an item it does not hold yet: never one of a kind that is off, else by
   * `sync`'s state and filter, which a pull request of tmb's own work, or one an older tmb made a row
   * for, is outside of. While only named issues come in, as under `ignore`, no other does. The filter's `mentioned` takes an item whose text mentions the account, or that
   * a comment read mentions it on, when the mention's writer is one `mentions_from` counts, and `team-mentioned` so for a team the
   * account is in; `review-requested` one whose review is asked of the account or of such a team; `commented` one found
   * to hold a comment or a review of the account, which no item's own answer says.
   */
  takes(kind: "issue" | "pull_request", item: RemoteIssue | RemotePullRequest): boolean {
    const chosen = this.sync?.[kind === "issue" ? "issues" : "pull_requests"];
    if (chosen?.enabled === false) return false;
    if (this.heldAnyway.has(item.remoteId)) return true;
    if (kind === "pull_request") {
      const pullRequest = item as RemotePullRequest;
      if (this.store.mirror.pullRequestAt(pullRequest.url) !== null || workOf(this.store, pullRequest) !== null) return true;
    }
    const state = chosen?.state ?? (kind === "issue" && this.openOnly ? "open" : "all");
    if (state !== "all" && (item.state === "open") !== (state === "open")) return false;
    if (kind === "issue" && this.sync?.issues.named_only === true) return false;
    const filter = chosen?.filter ?? [];
    const names = (logins: readonly (string | null)[] | null | undefined): boolean => logins?.some((login) => this.isAccount(login)) === true;
    const counts = (): boolean => !this.membersOnly || this.byMember(item);
    const mentioned = (): boolean => this.mentionedInComment.has(item.remoteId) || (isMention(item, this.logins) && counts());
    const asked = ({ requestedReviewers, requestedTeams }: RemotePullRequest): boolean => names(requestedReviewers) || requestedTeams?.some((slug) => this.teamsOn(item.remote).has(slug.toLowerCase())) === true;
    const matches: Record<SyncFilter, () => boolean> = {
      assigned: () => names(item.assignees),
      authored: () => names([item.author]),
      commented: () => this.commentedOn.has(item.remoteId),
      mentioned,
      "review-requested": () => asked(item as RemotePullRequest),
      "team-mentioned": () => this.teamMentionedInComment.has(item.remoteId) || (this.teamsIn(item).length > 0 && counts()),
    };
    return filter.length === 0 || filter.some((value) => matches[value]());
  }

  /**
   * The items of this answer the batched ask is for, in two parts. `beforeFold` is asked before the
   * fold writes anything, so the event that closes or merges an item names who did it: an item the
   * record already holds, an issue the fold closes and a pull request the list showed as changed.
   * `afterFold` is asked once the lists are folded and kept, and filled in by `settle`: a pull
   * request the record does not hold yet, for its closes, review decision, checks, size, merge state,
   * merge queue place, reactions, reviews and review threads, and an issue the record does not hold
   * yet, for its parent, blocked-by and duplicate-of links, its pin and its linked branches. So a first
   * import folds every list before it asks anything. An item the list showed unchanged is not asked for,
   * but an open pull request held from before the record read its labels and closing list.
   */
  wanted(changes: Changes): { beforeFold: DetailsWanted[]; afterFold: DetailsWanted[] } {
    const beforeFold: DetailsWanted[] = [];
    const afterFold: DetailsWanted[] = [];
    const posts = this.postsIn(changes.issues);
    for (const issue of changes.issues) {
      const held = this.store.mirror.findMirrored("issue", issue.remoteId);
      if (held === null) {
        if (posts.has(issue.remoteId) || this.takes("issue", issue)) afterFold.push({ kind: "issue", remoteId: issue.remoteId, close: false });
        continue;
      }
      const closing = held.state !== "closed" && issue.state === "closed";
      if (closing || held.remote_updated_at !== issue.remoteUpdatedAt) beforeFold.push({ kind: "issue", remoteId: issue.remoteId, close: closing });
    }
    for (const pullRequest of changes.pullRequests) {
      const held = this.store.mirror.findMirrored("pull_request", pullRequest.remoteId);
      if (held === null) {
        if (this.takes("pull_request", pullRequest)) afterFold.push({ kind: "pull_request", remoteId: pullRequest.remoteId, close: false });
        continue;
      }
      // An open row held from before its labels were read has no closing list read either: asked once, though unchanged.
      const unread = pullRequest.state === "open" && held.labels === null && held.closes_read === null;
      if (held.remote_updated_at === pullRequest.remoteUpdatedAt && !unread) continue;
      beforeFold.push({ kind: "pull_request", remoteId: pullRequest.remoteId, close: held.state !== pullRequest.state && pullRequest.state !== "open" });
    }
    return { beforeFold, afterFold };
  }

  /**
   * Folds one answer in the order the rows refer to each other: milestones, issues, pull requests,
   * comments; and the releases and tags, which refer to none. `details` is what the batched ask found: the account a close or a merge names, an
   * issue's links, pin and branches, and what only it says of a pull request, its reviews and their threads.
   * An item it does not hold keeps those as they are. `answered` is the post the one issue or comment of `changes` is the remote's answer to.
   */
  fold(changes: Changes, details: ReadonlyMap<string, RemoteDetails> = new Map(), answered?: PendingPost): FoldCount {
    this.details = details;
    this.evidence = null;
    this.judged = [];
    for (const found of details.values()) for (const [remoteId, columns] of threadColumns(found)) this.threadMarks.set(remoteId, columns);
    this.store.transaction(() => {
      for (const milestone of changes.milestones) this.milestone(milestone);
      this.posts = answered === undefined ? this.postsIn(changes.issues) : new Map(changes.issues.map((issue) => [issue.remoteId, answered]));
      for (const issue of changes.issues) this.issue(issue);
      // Once every issue of the answer is held, so a link to an issue new in it finds its target.
      for (const issue of changes.issues) this.links(issue.remoteId, details.get(issue.remoteId));
      for (const pullRequest of changes.pullRequests) this.pullRequest(pullRequest);
      // Once the issues are held, as a comment is known by the issue it is on.
      this.commentPosts = answered === undefined ? commentsPosted(this.store, changes.comments, ({ remote, on }) => this.issueAt(remote, on.number)) : new Map(changes.comments.map((comment) => [comment.remoteId, answered]));
      for (const comment of changes.comments) this.comment(comment);
      for (const pullRequest of changes.pullRequests) this.reviewsAndThreads(pullRequest.remoteId, details.get(pullRequest.remoteId));
      this.labels([...changes.issues, ...changes.pullRequests]);
      if (changes.releases !== undefined) this.releases(changes.releases);
      this.linkToTasks();
      this.keepSeen();
      for (const remote of new Set(changes.pullRequests.map((pullRequest) => pullRequest.remote))) keepJudged(this.store, remote, this.judged);
    });
    this.sendMarks(changes.pullRequests);
    return this.count;
  }

  /**
   * Folds what a batched ask answered after the fold, into rows that fold already wrote: the items
   * an earlier ask missed, and the new pull requests asked for after this fold. A pull request gets
   * its changed columns, its reviews and its comments' thread marks, and an issue its columns and links. A close or a merge written with no account gets
   * one event naming it, which changes no state: events are never rewritten. Nothing is written for
   * a value already held. `past` says a backfill asked, so the reviews it brings are marked as no news.
   */
  settle(missed: readonly DetailsWanted[], details: ReadonlyMap<string, RemoteDetails>, past = false): void {
    this.evidence = null;
    this.store.transaction(() => {
      for (const entry of missed) {
        const found = details.get(entry.remoteId);
        const held = found === undefined ? null : this.store.mirror.findMirrored(entry.kind, entry.remoteId);
        if (found === undefined || held === null) continue;
        if (entry.kind === "issue") this.links(entry.remoteId, found);
        else this.reviewsAndThreads(entry.remoteId, found, past);
        const changed = differences(held, { ...detailColumns(found), ...(entry.kind === "issue" ? fieldsColumn(held, null, found.projects) : {}) });
        const closer = entry.close && !this.named.has(entry.remoteId) && held.state !== "open" ? found.closedBy : null;
        // A pin never read before is this item's first read of it.
        const account = closer ?? accountOfChange(changed, found.timeline, held.pinned === null ? null : held.remote_updated_at, held.remote_updated_at);
        if (Object.keys(changed).length === 0 && account === null) continue;
        const data = Object.keys(changed).length > 0 ? changed : { remote_updated_at: held.remote_updated_at };
        this.store.mirror.updateMirrored(syncerActor(account), entry.kind, held.id, data);
        if (account !== null) this.see(account, closer === null ? held.remote_updated_at : (held.remote_closed_at ?? held.remote_updated_at));
        this.count.updated += 1;
      }
      this.linkToTasks();
      this.keepSeen();
    });
  }

  /**
   * Gives each held issue of `remote` the priority its kept `fields` already say, as an issue read before tmb took it from them lacks it:
   * nothing is asked, a row that agrees gets no event, and the event names no account.
   */
  takeHeldPriorities(remote: string): void {
    this.store.transaction(() => {
      for (const { id, priority, held } of this.store.mirror.issuesWithField(remote, PRIORITY_FIELD)) {
        const named = priorityIn({ [PRIORITY_FIELD]: held });
        if (named !== null && named !== priority) this.store.mirror.updateMirrored(syncerActor(null), "issue", id, { priority: named });
      }
    });
  }

  /**
   * Fills, on rows held from before the record kept them, the columns a list gives, from what a backfill's batched ask
   * read of them: only a column the row holds nothing in, so no held value changes, nor the state, nor the remote's
   * time, and the next poll still takes an item changed since as changed. A pull request's text is stored as a poll
   * stores it, its attribution line read apart; a mention in it, of the account or a team it is in, is marked by an event of its own, as old text read again.
   * No event names an account: a fill is no one's change.
   */
  fillListed(wanted: readonly DetailsWanted[], details: ReadonlyMap<string, RemoteDetails>): void {
    this.store.transaction(() => {
      for (const { kind, remoteId } of wanted) {
        const listed = details.get(remoteId)?.listed;
        const held = listed === undefined ? null : this.store.mirror.findMirrored(kind, remoteId);
        if (listed === undefined || held === null) continue;
        const post = kind === "pull_request" && listed.body !== undefined ? { author: listed.author ?? null, body: listed.body } : null;
        const { body = "", ...line } = post === null ? {} : this.attributed(post);
        // The line goes with its text, so a description held already keeps what the row says of it.
        const attribution = held.body == null ? line : {};
        const own =
          kind === "issue"
            ? { remote_author: listed.author, reactions: listed.reactions, sub_issues: listed.subIssues }
            : {
                author: listed.author,
                title: listed.title,
                body: body === "" ? null : body,
                ...attribution,
                base_branch: listed.baseBranch,
                head_branch: listed.headBranch,
                requested_reviewers: listed.requestedReviewers,
                requested_teams: listed.requestedTeams,
                remote_merged_at: listed.mergedAt,
                merge_commit: listed.mergeCommit,
                auto_merge: listed.autoMerge,
              };
        const next = { ...own, author_association: listed.authorAssociation, remote_created_at: listed.createdAt, remote_closed_at: listed.closedAt, locked: listed.locked, lock_reason: listed.lockReason };
        const filled = Object.fromEntries(Object.entries(next).filter(([column, value]) => (held[column] ?? null) === null && (value ?? null) !== null));
        if (Object.keys(filled).length > 0) {
          this.store.mirror.updateMirrored(syncerActor(null), kind, held.id, filled);
          this.count.updated += 1;
        }
        const marks = post === null || !("body" in filled) ? {} : differences(held, this.mentionColumns({ ...post, remote: String(held.remote) }, held));
        if (Object.keys(marks).length > 0) this.store.mirror.updateMirrored(syncerActor(null), kind, held.id, marks);
        this.see(listed.author ?? null, listed.createdAt ?? held.remote_updated_at, { role: listed.authorAssociation ?? null, readAt: String(held.remote_updated_at ?? ""), news: false });
      }
      this.keepSeen();
    });
  }

  /**
   * Writes a held pull request's reviews and commit ids as the remote reports them, and what its threads say of the
   * comments the record holds. A list the answer left out changes nothing, and one it cut changes only
   * what was read: a held review past the cut stays, never marked gone.
   */
  private reviewsAndThreads(remoteId: string, found: RemoteDetails | undefined, past = false): void {
    const held = found === undefined ? null : this.store.mirror.findMirrored("pull_request", remoteId);
    if (found === undefined || held === null) return;
    if (found.reviews !== undefined) {
      const { created, updated, news } = this.store.pullRequestReviews.recordReviews(syncerActor(null), held.id, found.reviews.items, !found.reviews.cut, syncerActor, past);
      this.count.created += created;
      this.count.updated += updated;
      for (const review of found.reviews.items) {
        const at = String(review.submittedAt ?? held.remote_created_at ?? held.remote_updated_at ?? held.created_at);
        this.see(review.author, at, { role: review.authorAssociation, readAt: at, news: news.has(review.remoteId) });
      }
    }
    if (found.commits !== undefined) this.toLink.add(remoteId);
    if (found.commits !== undefined && this.store.pullRequestCommits.recordCommits(syncerActor(null), held.id, found.commits.items, found.commits.cut)) this.count.updated += 1;
    for (const [commentId, columns] of threadColumns(found)) {
      this.threadMarks.set(commentId, columns);
      const comment = this.store.mirror.findMirrored("comment", commentId);
      if (comment === null || comment.kind !== "comment") continue;
      const changed = differences(comment, columns);
      if (Object.keys(changed).length === 0) continue;
      this.store.mirror.updateMirrored(syncerActor(null), "comment", comment.id, changed);
      this.count.updated += 1;
    }
  }

  /**
   * Writes the held issue's parent, blocked_by and duplicate_of links as the remote reports them, as tmb's syncer,
   * to the linked issues the record holds; one it does not hold is left out. A field the answer left
   * out leaves that kind's links as they are.
   */
  private links(remoteId: string, found: RemoteDetails | undefined): void {
    if (found === undefined) return;
    const held = this.store.mirror.findMirrored("issue", remoteId);
    if (held === null) return;
    if (found.parent !== undefined) this.mirrorLinks(held.id, "parent", found.parent === null ? [] : [found.parent]);
    if (found.blockedBy !== undefined) this.mirrorLinks(held.id, "blocked_by", found.blockedBy);
    if (found.duplicateOf !== undefined) this.mirrorLinks(held.id, "duplicate_of", found.duplicateOf === null ? [] : [found.duplicateOf]);
  }

  /**
   * Removes the syncer's links of this kind the remote no longer reports, then adds those it reports,
   * so a link the remote moved frees the way for its new one. A link written by anyone else stays
   * (docs/architecture/ISSUES.md). A link the engine refuses, to itself or closing a cycle of
   * blocked_by links, is skipped and fails nothing. A duplicate_of link to an issue gone from the
   * remote stays: it is how `replaced` ties a transferred issue to its old row, which the remote never reports.
   */
  private mirrorLinks(issueId: string, kind: "parent" | "blocked_by" | "duplicate_of", remoteIds: readonly string[]): void {
    const targets = new Set<string>();
    for (const remoteId of remoteIds) {
      const target = this.store.mirror.findMirrored("issue", remoteId);
      if (target !== null) targets.add(target.id);
    }
    const live = (this.store.getIssue(issueId)?.links ?? []).filter((link) => link.issueId === issueId && link.kind === kind);
    for (const link of live) {
      if (kind === "duplicate_of" && this.store.mirror.rowOf("issue", link.targetId)?.remote_gone_at != null) continue;
      if (!targets.has(link.targetId) && bySyncer(link.createdBy)) this.store.unlinkIssues(issueId, kind, link.targetId, syncerActor(null));
    }
    for (const targetId of targets) {
      if (live.some((link) => link.targetId === targetId)) continue;
      try {
        this.store.linkIssues(issueId, kind, targetId, syncerActor(null));
      } catch (error) {
        if (!(error instanceof ValueError)) throw error;
      }
    }
  }

  /** Marks a held row gone from the remote: deleted, or out of reach. Nothing is deleted. */
  markGone(kind: "issue" | "milestone" | "pull_request", id: string, at: string): void {
    const title = kind === "milestone" ? this.titleOnceGone(id) : null;
    this.store.mirror.updateMirrored(syncerActor(null), kind, id, { ...(title === null ? {} : { title }), remote_gone_at: at });
    this.count.updated += 1;
  }

  /** Writes a held row's move to another remote repository under the same remote id, found by asking for it directly. */
  moved(kind: "issue" | "pull_request", id: string, item: RemoteItem): void {
    const address = kind === "issue" ? "remote_url" : "url";
    this.store.mirror.updateMirrored(syncerActor(null), kind, id, { [address]: item.url, ...remoteColumns(item) });
    this.count.updated += 1;
  }

  /**
   * Writes a held row's move to another remote repository that came back under a new remote id: the
   * held row is marked gone, the answer is folded as the row of its own id, new or already held, and
   * for an issue the new row is linked to the old as `duplicate_of`, written as tmb's syncer. A pull
   * request gets no link: `duplicate_of` links issues only. A link the engine refuses is skipped.
   */
  replaced(kind: "issue" | "pull_request", id: string, item: RemoteItem, at: string): void {
    this.store.transaction(() => {
      this.markGone(kind, id, at);
      // The old row was held, so its new one is too, whatever the state and filter. Its labels' details are the other repository's, so they are left out.
      this.takeAnyway(item.remoteId);
      if (kind === "pull_request") {
        this.fold({ issues: [], comments: [], pullRequests: [{ ...(item as RemotePullRequest), labelDetails: [] }], milestones: [] });
        return;
      }
      this.transferred = { remoteId: item.remoteId, from: id };
      try {
        this.fold({ issues: [{ ...(item as RemoteIssue), labelDetails: [] }], comments: [], pullRequests: [], milestones: [] });
      } finally {
        this.transferred = null;
      }
      const next = this.store.mirror.findMirrored("issue", item.remoteId);
      if (next === null) return;
      const linked = (this.store.getIssue(next.id)?.links ?? []).some((link) => link.issueId === next.id && link.kind === "duplicate_of" && link.targetId === id);
      if (linked) return;
      try {
        this.store.linkIssues(next.id, "duplicate_of", id, syncerActor(null));
      } catch (error) {
        if (!(error instanceof ValueError)) throw error;
      }
    });
  }

  /**
   * Sends the review marks still unsent once a pull request shows the remote holds one of their
   * commits: its head, pushed after the verdict. A mark that fails again waits, and fails no poll.
   */
  private sendMarks(pullRequests: readonly RemotePullRequest[]): void {
    const heads = new Set(pullRequests.map((pullRequest) => pullRequest.headCommit));
    const newest = new Map(this.store.listReviewMarks().map((mark) => [mark.commitSha, mark]));
    if (![...newest.values()].some((mark) => mark.sentAt === null && heads.has(mark.commitSha))) return;
    const { dir } = repoOfRow(this.store, dirname(this.store.folder), { repo: this.repoPath === "." ? null : this.repoPath });
    trySendPendingMarks(this.store, syncerActor(null), dir);
  }

  private repo(): string {
    this.repoId ??= this.store.mirror.repoId(syncerActor(null), this.repoPath);
    return this.repoId;
  }

  /**
   * Creates the row, or writes only the columns the remote changed; one event either way, or none, and returns whether it did either.
   * `details` say which account an update names; `held` is the row
   * already found, when the caller looked it up some other way than by remote id. `old` marks a row it creates.
   */
  private put(
    kind: "issue" | "comment" | "milestone" | "pull_request",
    item: RemoteItem,
    next: Record<string, unknown>,
    firstOnly: Record<string, unknown> = {},
    details: RemoteDetails | undefined = undefined,
    held: MirroredRow | null = this.store.mirror.findMirrored(kind, item.remoteId),
    old = false,
  ): boolean {
    if (held === null) {
      this.store.mirror.createMirrored(syncerActor(item.author), kind, { ...firstOnly, ...next, ...(old ? { past: true } : {}) });
      this.count.created += 1;
      return true;
    }
    const changed = differences(held, next);
    // The checks belong to the head commit: a new head carries them even when its run ended as the
    // last one did, so the planner is told of each finished run once per head.
    if (kind === "pull_request" && "head_commit" in changed && "checks" in next) changed.checks = next.checks;
    if (Object.keys(changed).length === 0) {
      // Only the remote's time moved: kept by one event carrying only it, so the next poll does not ask for this item's details again.
      if (held.remote_updated_at !== item.remoteUpdatedAt) this.store.mirror.keepRemoteTime(syncerActor(null), kind, held.id, item.remoteUpdatedAt);
      return false;
    }
    // A list does not say who changed an item, only who wrote it, so an update names the account of the newest
    // matching change on the item's timeline since it was last held, else the one the batched ask says closed or merged it, else none. A comment has no updated_at of its own, so a comment's edit carries the remote's time.
    const edited = kind === "comment" && "body" in changed ? { updated_at: item.remoteUpdatedAt } : {};
    const closing = "state" in changed && changed.state !== "open";
    const account = accountOfChange(changed, details?.timeline, held.remote_updated_at, item.remoteUpdatedAt) ?? (closing ? (details?.closedBy ?? null) : null);
    this.store.mirror.updateMirrored(syncerActor(account), kind, held.id, { ...changed, ...edited, remote_updated_at: item.remoteUpdatedAt });
    if (closing && account !== null) this.named.add(item.remoteId);
    if (account !== null) this.see(account, closing ? (next.remote_closed_at ?? item.remoteUpdatedAt) : item.remoteUpdatedAt);
    this.count.updated += 1;
    return true;
  }

  private milestoneId(remoteId: string | null): string | null {
    return remoteId === null ? null : (this.store.mirror.findMirrored("milestone", remoteId)?.id ?? null);
  }

  /**
   * A pull request's labels, assignees and milestone. All three are left as they are while its
   * milestone is not held yet, so it never reads as having none. With milestones off, only the
   * milestone is left.
   */
  private sidebarColumns(pullRequest: RemotePullRequest): Record<string, unknown> {
    const milestoneId = this.milestoneId(pullRequest.milestoneRemoteId);
    if (pullRequest.milestoneRemoteId !== null && milestoneId === null) {
      return this.sync?.milestones.enabled === false ? { labels: pullRequest.labels, assignees: pullRequest.assignees } : {};
    }
    return { labels: pullRequest.labels, assignees: pullRequest.assignees, milestone_id: milestoneId };
  }

  /** A post's text and attribution columns, the line read only as `readOwnAttribution` allows. */
  private attributed(item: { author: string | null; body: string }, logins = this.logins): { body: string } & ReturnType<typeof attributionColumns> {
    const read = readOwnAttribution(item, logins);
    return { body: read?.text ?? item.body, ...attributionColumns(read) };
  }

  /** Notes a login an item names, for `keepSeen` to write. `at` is when the item was written, or ended by it; `said` is what the item says of its role. */
  private see(login: string | null, at: unknown, said: Pick<SeenAccount, "role" | "readAt" | "news"> = { role: null, readAt: "", news: false }): void {
    if (login === null || login === "") return;
    this.seen.push({ login, at: typeof at === "string" && at !== "" ? at : new Date().toISOString(), ...said });
  }

  /** Notes who wrote an item, with their role there, and the others it names; `news` when the item is new or changed. */
  private seeItem(item: RemoteItem, news: boolean, others: readonly string[] = []): void {
    const at = item.createdAt === "" ? item.remoteUpdatedAt : item.createdAt;
    this.see(item.author, at, { role: item.authorAssociation ?? null, readAt: item.remoteUpdatedAt, news });
    for (const login of others) this.see(login, at);
  }

  /** Writes the accounts noted since the last time. */
  private keepSeen(): void {
    const seen = this.seen.splice(0);
    if (seen.length > 0) this.store.accounts.recordSeen(syncerActor(null), this.repo(), seen, this.logins);
  }

  private milestone(milestone: RemoteMilestone): void {
    const title = milestone.title.trim() === "" ? UNTITLED : milestone.title;
    // A milestone a local issue named before the remote had it is adopted, keeping its id and its issues.
    // A gone mirrored row is never adopted: localMilestoneTitled finds only rows with no remote id.
    const held = this.store.mirror.findMirrored("milestone", milestone.remoteId) ?? this.store.mirror.localMilestoneTitled(this.repo(), title);
    if (held === null || held.title !== title) this.freeTitle(title, held?.id ?? null, milestone.remote);
    const numbers = {
      number: milestone.number,
      url: milestone.url === "" ? null : milestone.url,
      open_issues: milestone.openIssues ?? null,
      closed_issues: milestone.closedIssues ?? null,
      remote_closed_at: milestone.closedAt ?? null,
    };
    this.put("milestone", milestone, { title, description: milestone.description, due_on: milestone.dueOn, state: milestone.state, ...numbers, ...openedOnRemote(milestone), ...remoteColumns(milestone) }, { repo_id: this.repo() }, undefined, held);
    this.see(milestone.author, milestone.createdAt === "" ? milestone.remoteUpdatedAt : milestone.createdAt);
  }

  /**
   * Frees `title` for the milestone about to take it, since a repo holds one milestone of each title:
   * another row of this repo that holds it is renamed, keeping its id and its issues. A local row
   * becomes `<title> (local)` and one gone from the remote `<title> (gone)`. One still on `remote`,
   * the taker's, has another title there by now, so it waits under a stand-in title until the fold
   * reaches it. One of another remote is named as a gone one: the repo reads one remote, so no poll
   * brings its own title.
   */
  private freeTitle(title: string, takerId: string | null, remote: string): void {
    const holder = this.store.mirror.milestoneOfRepoTitled(this.repo(), title);
    if (holder === null || holder.id === takerId) return;
    const why =
      holder.remote_id === null ? "local"
      : holder.remote_gone_at !== null || holder.remote !== remote ? "gone"
      : "stand-in";
    this.store.mirror.retitleMilestone(syncerActor(null), holder.id, this.titleAside(title, why, holder.id));
    this.count.updated += 1;
  }

  /**
   * The first of these no milestone of the repo has: `<title> (<why>)`, but for a stand-in, which
   * always names its row; `<title> (<why> <short id>)`; then the same with a counter from 2.
   */
  private titleAside(title: string, why: "local" | "gone" | "stand-in", id: string): string {
    const free = (each: string): boolean => this.store.mirror.milestoneOfRepoTitled(this.repo(), each) === null;
    const plain = `${title} (${why})`;
    if (why !== "stand-in" && free(plain)) return plain;
    const named = `${title} (${why} ${shortId(id)}`;
    let aside = `${named})`;
    for (let count = 2; !free(aside); count += 1) aside = `${named} ${count})`;
    return aside;
  }

  /**
   * The title a milestone found gone from the remote keeps, when it still waits under a stand-in one:
   * no poll will bring its own, so it is named as any gone one whose title was taken, or gets the
   * title back when no milestone has it now. Null when its title is no stand-in.
   */
  private titleOnceGone(id: string): string | null {
    const title = titleStoodInFor(String(this.store.mirror.rowOf("milestone", id)?.title ?? ""), id);
    if (title === null) return null;
    return this.store.mirror.milestoneOfRepoTitled(this.repo(), title) === null ? title : this.titleAside(title, "gone", id);
  }

  /** Keeps what these items say of their repo's labels, whether or not the record takes the item. With `sync`'s labels off too: that leaves out the read of the repo's own list alone. */
  private labels(items: readonly (RemoteIssue | RemotePullRequest)[]): void {
    for (const remote of new Set(items.map((item) => item.remote))) {
      const seen = new Map(items.filter((item) => item.remote === remote).flatMap((item) => item.labelDetails ?? []).map((label) => [label.name, label]));
      if (seen.size === 0) continue;
      const { created, updated } = this.store.labels.recordLabels(syncerActor(null), this.repo(), this.store.mirror.remoteOf(syncerActor(null), remote), [...seen.values()]);
      this.count.created += created;
      this.count.updated += updated;
    }
  }

  private releases({ remote, ...lists }: NonNullable<Changes["releases"]>): void {
    const place = { repoId: this.repo(), remoteId: this.store.mirror.remoteOf(syncerActor(null), remote, this.repoPath) };
    const { created, updated } = this.store.releases.recordLists(syncerActor(null), place, lists, syncerActor);
    this.count.created += created;
    this.count.updated += updated;
    for (const release of lists.releases?.items ?? []) this.see(release.author, release.publishedAt ?? release.createdAt);
  }

  /** The posts of local issues that made any of these, found by what was sent, whatever the state and filter. */
  private postsIn(issues: readonly RemoteIssue[]): ReadonlyMap<string, PendingPost> {
    return issuesPosted(this.store, issues, this.remote);
  }

  /** Whether the row of a text the remote shows keeps its own, by the one rule for the user's texts (`keepsText`). */
  private keeps(kind: "issue" | "comment", item: RemoteIssue | RemoteComment, row: MirroredRow, field: "title" | "body", theirs: string, { decided_by, agent_family }: ReturnType<typeof attributionColumns> = attributionColumns(null)): boolean {
    const logins = userLogins(this.store, this.remote ?? item.remote, this.loginsOfRepo(repoOfPost(this.store, row)));
    return keepsText(this.store, kind, { ...row, remote_author: item.author ?? row.remote_author ?? null }, logins, { field, theirs, attribution: { decided_by, agent_family }, address: item.url === "" ? item.remoteId : item.url, remoteUpdatedAt: item.remoteUpdatedAt });
  }

  /** Takes note of one text of an item the record holds, read by itself or GitHub's answer to a write of it, by the rule of a whole read (`keepsText`). Nothing else of the item is taken. */
  noteText(item: RemoteIssue | RemoteComment, { issueId, commentId, field }: RemoteEdit): void {
    if (issueId !== null) {
      const [issue, row] = [item as RemoteIssue, this.store.mirror.rowOf("issue", issueId)!];
      if (field === "title") this.keeps("issue", issue, row, "title", titleOf(issue));
      else {
        const text = this.issueText(issue, row);
        this.keeps("issue", issue, row, "body", text.body, text);
      }
      return;
    }
    const row = this.store.mirror.rowOf("comment", commentId!)!;
    const { body, ...attribution } = row.kind === "comment" ? this.attributed(item, this.loginsOfRepo(repoOfPost(this.store, row))) : postedText(item);
    this.keeps("comment", item, row, "body", body, attribution);
  }

  /** Settles an edit of a text of the user's as the remote's answer on who made it says, and takes one they made into its row, naming them. */
  settleEdit(edit: RemoteEdit, judgment: RemoteEditJudgment): void {
    this.store.transaction(() => {
      const { state } = judgment.state === "open" ? this.asTicks(edit, judgment) : judgment;
      if (!this.store.remoteEdits.judge(syncerActor(null), edit, { ...judgment, state })) return;
      if (state === "open" && edit.issueId !== null) meetEdits(this.store, syncerActor(null), edit.issueId);
      if (state !== "taken" && state !== "ticked") return;
      const [editor] = judgment.editors;
      const before = takeEdit(this.store, edit, editor?.login ?? null, this.began());
      this.count.updated += 1;
      if (editor !== undefined) this.see(editor.login, editor.at);
      this.keepSeen();
      if (edit.issueId !== null) this.closeOnceSettled(before);
    });
  }

  /** An edit of somebody else's as it is settled: one of a body's checkboxes alone is taken unasked, `ticked` where it ticks a required outcome. One that has another attribution line says whose decision the text is, so it asks. */
  private asTicks({ issueId, commentId, field, theirs, attribution }: RemoteEdit, judgment: RemoteEditJudgment): Pick<RemoteEditJudgment, "state"> {
    if (field === "title") return judgment;
    const row = (issueId === null ? this.store.mirror.rowOf("comment", commentId!) : this.store.mirror.rowOf("issue", issueId))!;
    const body = String(row.body ?? "");
    if (!isTicksAlone(body, theirs) || (row.decided_by ?? null) !== attribution.decided_by || (row.agent_family ?? null) !== attribution.agent_family) return judgment;
    return { state: issueId !== null && newlyMet(body, theirs).length > 0 ? "ticked" : "taken" };
  }

  /** Notes that an issue is to close where its text now settles the last outcome; `before` is its row as it was. */
  private closeOnceSettled(before: MirroredRow): void {
    if (isCloseDue(this.store, before)) this.issuesToClose.add(before.id);
  }

  /** The account's logins in the repo a held item belongs to, which may be another on the same remote than the one the remote is read for. */
  private loginsOfRepo(repoId: unknown): ReadonlySet<string> | null {
    if (repoId === undefined || repoId === this.store.findRepo(this.repoPath)) return this.logins;
    this.loginsElsewhere ??= loginsByRepo(this.store);
    return this.loginsElsewhere(repoId);
  }

  private loginsOn(issue: RemoteIssue, before: MirroredRow | null): ReadonlySet<string> | null {
    const logins = loginsOnIssue(this.store, before?.id ?? null, issue.author, this.loginsOfRepo(before?.repo_id));
    return this.transferred?.remoteId === issue.remoteId ? loginsOnIssue(this.store, this.transferred.from, issue.author, logins) : logins;
  }

  /** An issue's text and attribution columns. One tmb posted, whose text is as it was sent, keeps whose words it is where its line does not say it. */
  private issueText(issue: RemoteIssue, before: MirroredRow | null): ReturnType<Folder["attributed"]> {
    const read = this.attributed(issue, this.loginsOn(issue, before));
    const held = before === null ? null : attributionOf(before);
    if (held === null || read.decided_by !== null) return read;
    const sent = this.store.pendingPosts.lastSent({ issueId: before!.id })?.sent?.body;
    return typeof sent === "string" && keyOf("body", sent) === keyOf("body", issue.body) ? { ...read, ...attributionColumns(held) } : read;
  }

  private issue(issue: RemoteIssue): void {
    const mirrored = this.store.mirror.findMirrored("issue", issue.remoteId);
    const post = mirrored === null ? this.posts.get(issue.remoteId) : undefined;
    const before = post === undefined ? mirrored : this.store.mirror.rowOf("issue", post.issueId!);
    const fresh = before === null;
    if (fresh && !this.takes("issue", issue)) {
      this.count.skipped += 1;
      return;
    }
    const milestoneId = this.milestoneId(issue.milestoneRemoteId);
    const details = this.details.get(issue.remoteId);
    // With milestones off, one the record does not know says nothing, so the held one stays.
    const unknown = this.sync?.milestones.enabled === false && issue.milestoneRemoteId !== null && milestoneId === null;
    const title = titleOf(issue);
    const text = this.issueText(issue, before);
    // One tmb posted just now is on GitHub as it was sent.
    const held = post === undefined ? mirrored : null;
    const written = this.put("issue", issue, {
      title: held !== null && this.keeps("issue", issue, held, "title", title) ? held.title : title,
      ...(held !== null && this.keeps("issue", issue, held, "body", text.body, text) ? {} : text),
      ...this.mentionColumns(issue, before),
      state: issue.state,
      state_reason: issue.stateReason,
      ...statusColumns(before, issue),
      type: issue.type,
      labels: issue.labels,
      assignees: issue.assignees,
      ...fieldsColumn(before, issue.fields, details?.projects),
      ...priorityColumn(before, issue.fields),
      ...(unknown ? {} : { milestone_id: milestoneId }),
      remote_url: issue.url,
      remote_author: issue.author,
      author_association: issue.authorAssociation ?? null,
      remote_closed_at: issue.closedAt ?? null,
      ...lockColumns(issue),
      reactions: issue.reactions ?? null,
      sub_issues: issue.subIssues ?? null,
      pinned_comment: issue.pinnedComment ?? null,
      ...(details === undefined ? {} : detailColumns(details)),
      ...openedOnRemote(issue),
      ...remoteColumns(issue),
    }, { repo_id: this.repo() }, details, before, this.old.isOld(issue.remoteUpdatedAt, "issue", issue.number, issue.remoteId));
    this.seeItem(issue, written, issue.assignees);
    if (fresh || post !== undefined) this.taken.push({ kind: "issue", remoteId: issue.remoteId, number: issue.number, createdAt: issue.createdAt, noted: this.old.noteFor("issue", issue.number, issue.remoteId) });
    const now = this.store.mirror.findMirrored("issue", issue.remoteId);
    if (now === null) return;
    if (post !== undefined) return settlePosted(this.store, post, before!, issue);
    if (before !== null) followRead(this.store, now, before, issue, this.loginsOn(issue, before), details?.timeline, this.began());
    if (before !== null) this.closeOnceSettled(before);
    else if (pendingIssueClose(this.store, now.id)) this.issuesToClose.add(now.id);
  }

  /**
   * Whether a comment's parent will never come for it: its kind is off, or the parent's list was
   * already read to the end past the time it was written, so the record did not take the parent.
   * Such a comment holds no list's place.
   */
  private neverTaken(comment: RemoteComment, parentHeld: boolean): boolean {
    const list = comment.on.kind === "issue" ? "issues" : "pull_requests";
    if (this.sync?.[list].enabled === false) return true;
    if (parentHeld) return false;
    const row = this.store.mirror.syncRows(comment.remote).find((each) => each.list === list);
    return row !== undefined && row.since !== null && row.resume === null && comment.createdAt <= row.since;
  }

  private comment(comment: RemoteComment): void {
    // A held comment is found by its own id, so its issue's move does not lose it.
    const held = this.store.mirror.findMirrored("comment", comment.remoteId);
    const posted = held === null ? this.commentPosts.get(comment.remoteId) : undefined;
    if (posted !== undefined) {
      settlePostedComment(this.store, posted, comment);
      this.count.updated += 1;
      return this.seeItem(comment, true);
    }
    // A comment sits under its issue or its pull request, never both. One whose parent the record
    // does not hold yet is skipped, and the poll keeps its place in the comment lists, so it comes again.
    const parent = held !== null ? heldParent(held) : this.parentOf(comment);
    if (parent === null) this.noteOwed(comment);
    if (this.neverTaken(comment, parent !== null)) return;
    // A note or a decision tmb posted, or an older tmb published, takes nothing from its comment but an edit of the user's
    // own; one never updated since it was made was never edited.
    if (held !== null && held.kind !== "comment") {
      const { body, ...attribution } = postedText(comment);
      if (comment.remoteUpdatedAt !== comment.createdAt && body.trim() !== "") this.keeps("comment", comment, held, "body", body, attribution);
      this.count.skipped += 1;
      return;
    }
    const post = this.attributed(comment, this.loginsOfRepo(repoOfPost(this.store, { ...parent } as MirroredRow)));
    // One that is only its attribution line says nothing either.
    if (parent === null || post.body.trim() === "") {
      this.count.skipped += 1;
      return;
    }
    // The role is kept as the remote last reported it; a read that names none leaves the stored one.
    const text = held !== null && this.keeps("comment", comment, held, "body", post.body, post) ? {} : post;
    const written = this.put("comment", comment, { ...text, ...this.mentionColumns(comment, held), ...(comment.authorAssociation == null ? {} : { author_association: comment.authorAssociation }), ...commentColumns(comment), ...this.threadMarks.get(comment.remoteId), ...openedOnRemote(comment), ...remoteColumns(comment) }, { ...parent, kind: "comment", remote_author: comment.author }, undefined, held, this.old.isOld(comment.remoteUpdatedAt, comment.on.kind, comment.on.number));
    this.seeItem(comment, written);
  }

  /**
   * Notes the item a comment not held sits on, when the account wrote the comment and the kind's filter takes
   * `commented`, or the comment mentions the account and it takes `mentioned`, or a team it is in and it takes `team-mentioned`: the poll then asks the
   * remote for that one item. With any other filter, or none, nothing is noted, nor for a mention
   * `mentions_from` does not count.
   */
  private noteOwed(comment: RemoteComment): void {
    const { kind, number } = comment.on;
    const chosen = this.sync?.[kind === "issue" ? "issues" : "pull_requests"];
    if (chosen?.enabled !== true) return;
    const noted = this.old.noteFor(kind, number);
    if (chosen.filter.includes("commented") && this.isAccount(comment.author)) this.itemsOwed.push({ kind, number, reasons: ["commented"], ...noted });
    const member = this.byMember(comment);
    if (this.membersOnly && !member) return;
    if (chosen.filter.includes("mentioned") && isMention(comment, this.logins)) this.itemsOwed.push({ kind, number, reasons: ["mentioned"], ...(member ? { member } : {}), ...noted });
    if (chosen.filter.includes("team-mentioned") && this.teamsIn(comment).length > 0) this.itemsOwed.push({ kind, number, reasons: ["team-mentioned"], ...(member ? { teamMember: true } : {}), ...noted });
  }

  /** The issue a comment is on. Its address names a renamed repository anew, where the issue's row may still have the name the repository is read by. */
  private issueAt(remote: string, number: number): string | null {
    return this.store.mirror.issueIdOn(remote, number) ?? (this.remote === null ? null : this.store.mirror.issueIdOn(this.remote, number));
  }

  /** The row a comment not held yet sits under: its issue, or its pull request, a comment on a line of its change included. */
  private parentOf(comment: RemoteComment): { issue_id: string } | { pull_request_id: string } | null {
    if (comment.on.kind === "issue") {
      const issueId = this.store.mirror.issueIdOn(comment.remote, comment.on.number);
      return issueId === null ? null : { issue_id: issueId };
    }
    const pullRequestId = this.store.mirror.pullRequestIdOn(comment.remote, comment.on.number);
    return pullRequestId === null ? null : { pull_request_id: pullRequestId };
  }

  private pullRequest(pullRequest: RemotePullRequest): void {
    // A row an older tmb made when it opened the pull request has no remote id yet: it is found by its address (trustmybot/tmb#405).
    const held = this.store.mirror.findMirrored("pull_request", pullRequest.remoteId) ?? this.store.mirror.pullRequestAt(pullRequest.url);
    // Linked once as the one that delivers its feature branch or task, it stays so. One linked by evidence may still turn out to deliver it.
    const ours = held?.link_source === "tmb";
    if (held === null && !this.takes("pull_request", pullRequest)) {
      this.count.skipped += 1;
      return;
    }
    const found = ours ? null : workOf(this.store, pullRequest);
    const link = found === null ? {} : { feature_id: found.featureId, task_id: found.taskId, link_source: "tmb" };
    // Only the pull request that delivers work moves it, so one linked by evidence names none here.
    const featureId = ours && held.feature_id !== null ? String(held.feature_id) : (found?.featureId ?? null);
    const taskId = ours && held.task_id !== null ? String(held.task_id) : (found?.taskId ?? null);
    const details = this.details.get(pullRequest.remoteId);
    // A closing list read before this change no longer stands unless it was read again.
    const stale = held?.closes_read === 1 && held.remote_updated_at !== pullRequest.remoteUpdatedAt && details?.closes === undefined;
    const { body, ...attribution } = this.attributed(pullRequest);
    const written = this.put(
      "pull_request",
      pullRequest,
      {
        url: pullRequest.url,
        ...link,
        state: pullRequest.state,
        draft: pullRequest.draft,
        head_commit: pullRequest.headCommit,
        head_remote: pullRequest.headRemote,
        // A deleted account names none: the name held stays, as a linked row with none counts as tmb's own.
        author: pullRequest.author ?? held?.author ?? null,
        title: pullRequest.title,
        body: body === "" ? null : body,
        base_branch: pullRequest.baseBranch,
        head_branch: pullRequest.headBranch,
        author_association: pullRequest.authorAssociation ?? null,
        requested_reviewers: pullRequest.requestedReviewers ?? null,
        requested_teams: pullRequest.requestedTeams ?? null,
        remote_closed_at: pullRequest.closedAt ?? null,
        remote_merged_at: pullRequest.mergedAt ?? null,
        merge_commit: pullRequest.mergeCommit ?? null,
        auto_merge: pullRequest.autoMerge ?? null,
        ...this.mentionColumns(pullRequest, held),
        ...lockColumns(pullRequest),
        ...(stale ? { closes_read: false } : {}),
        ...(details === undefined ? {} : detailColumns(details)),
        ...this.sidebarColumns(pullRequest),
        ...attribution,
        ...openedOnRemote(pullRequest),
        ...remoteColumns(pullRequest),
      },
      {
        repo_id: this.repo(),
        // Kept in the event only: its address holds it too.
        number: pullRequest.number,
      },
      details,
      held,
      this.old.isOld(pullRequest.remoteUpdatedAt, "pull_request", pullRequest.number, pullRequest.remoteId),
    );
    this.seeItem(pullRequest, written, [...pullRequest.assignees, ...(pullRequest.requestedReviewers ?? [])]);
    if (held === null) this.taken.push({ kind: "pull_request", remoteId: pullRequest.remoteId, number: pullRequest.number, createdAt: pullRequest.createdAt, noted: this.old.noteFor("pull_request", pullRequest.number, pullRequest.remoteId) });
    if (written) {
      this.linkIfUnlinked(pullRequest);
      this.toLink.add(pullRequest.remoteId);
    }
    // A merge or a close the syncer learns of moves the feature branch it belongs to, by the rule
    // `tmb feature list` applies, only while it is the feature's current pull request; one already
    // folded is not applied again. A merge makes the truest task it belongs to done, naming who merged
    // it; a close without a merge leaves the task in review (trustmybot/tmb#458).
    if (found !== null) this.opened(found, pullRequest.state);
    const ended = found !== null || held === null || held.state !== pullRequest.state;
    if (!ended || pullRequest.state === "open") return;
    const feature = featureId === null ? null : this.store.getFeature(featureId);
    if (feature !== null && (pullRequest.state === "closed" || matchesDelivery(this.store, feature, feature.name, pullRequest, feature.baseBranch))) {
      const previouslyDone = new Set(this.store.listFeatureTasks(feature.id).filter((task) => task.state === "done").map((task) => task.id));
      const next = settleFeatureByPullRequest(this.store, syncerActor(null), feature.id, pullRequest.url, pullRequest.state, pullRequest.remoteId);
      if (pullRequest.state === "merged" && next !== null) {
        for (const task of this.store.listFeatureTasks(feature.id)) {
          if (next === "merged" || (task.state === "done" && !previouslyDone.has(task.id))) this.issuesToClose.add(task.issueId);
          if (found !== null && next === "merged" && task.state !== "abandoned") this.issuesToReview.add(task.issueId);
        }
      }
    }
    const task = taskId === null ? null : this.store.getTask(taskId);
    if (task !== null && pullRequest.state === "merged" && matchesDelivery(this.store, task, task.branch, pullRequest)) {
      if (settleTaskByPullRequest(this.store, syncerActor(details?.closedBy ?? null), task.id, pullRequest.url, pullRequest.state)) {
        this.issuesToClose.add(task.issueId);
        this.see(details?.closedBy ?? null, pullRequest.closedAt ?? pullRequest.remoteUpdatedAt);
      }
    }
  }

  /** Whether pull requests are linked by evidence and to their tasks: not while the `sync` setting takes none. The link that delivers work is made all the same. */
  private get linksOn(): boolean {
    return this.sync?.pull_requests.enabled !== false;
  }

  /** Links a pull request this fold brought in or changed, when nothing links it yet, by the record's evidence. It moves no work. */
  private linkIfUnlinked(pullRequest: RemotePullRequest): void {
    const held = this.linksOn ? this.store.mirror.heldPullRequest(pullRequest.remoteId) : null;
    if (held === null || held.feature_id !== null || held.task_id !== null) return;
    this.evidence ??= this.store.mirror.linkEvidence();
    linkByEvidence(this.store, syncerActor(null), this.evidence, held);
    this.judged.push(held.id);
  }

  /** Links each pull request written, or whose commits were read, to its tasks. It moves no work. */
  private linkToTasks(): void {
    for (const remoteId of this.linksOn ? this.toLink : []) {
      const held = this.store.mirror.heldPullRequest(remoteId);
      if (held === null) continue;
      this.evidence ??= this.store.mirror.linkEvidence();
      linkTasks(this.store, syncerActor(null), this.evidence, held);
    }
    this.toLink.clear();
  }

  /**
   * What a pull request just linked moves: its feature
   * branch to pr_open, and, while it is open, the issues of the work to in review. A merged one is
   * settled after.
   */
  private opened(work: Work, state: RemotePullRequest["state"]): void {
    const feature = work.featureId === null ? null : this.store.getFeature(work.featureId);
    // Merged is final: a branch already settled keeps its state.
    if (feature !== null && feature.state !== "pr_open" && feature.state !== "merged") this.store.updateFeature(syncerActor(null), feature.id, { state: "pr_open" });
    if (state !== "open") return;
    const task = work.taskId === null ? null : this.store.getTask(work.taskId);
    const tasks = feature !== null ? this.store.listFeatureTasks(feature.id) : task?.state === "in_review" ? [task] : [];
    for (const each of tasks) if (each.state !== "abandoned") this.issuesToReview.add(each.issueId);
  }
}
