// A feature branch after its pull request (trustmybot/tmb#131): `merged` when the pull request
// merged, `closed` when it was closed without a merge. Nothing here reads GitHub (trustmybot/tmb#458):
// tmb's syncer is the one reader of a pull request's state, and it settles the feature or the old per-task
// task as it folds the pull request's end into the record. With pull requests off nothing reads GitHub,
// so a feature in pr_open counts as merged once the fetched copy of the base branch holds its
// tip (deliveryBases: on a fork, the upstream's); a pull request closed without a merge cannot be seen then, and the feature stays pr_open. The
// change is kept in the record like any other change of state. tmb never deletes the local branch of
// a merged feature. In a repo with no remote there is no pull request: a ready feature or old task
// moves on once the local base branch holds its tip (trustmybot/tmb#183), or the work of it, after a
// squash or a rebase merge by hand (trustmybot/tmb#214). An old task stays in review while its pull
// request is open and is done when it merges: the syncer folds the merge, or, with pull requests off,
// the fetched base branch holds the task's commit. A reviewed feature branch or old task with no pull
// request in the record still moves once the base branch holds its work. A task closed by a merge no pass or waiver
// covered takes cause `merged_unreviewed`, the bypass (trustmybot/tmb#438); after each move that
// can finish an issue's work, the issue closes itself once it is done (issue-close.ts).
import path from "node:path";
import { ancestry, fetchedRefs, mergesChangeNothing, RepoRefs, runGit } from "../../platform/index.ts";
import { endTaskRuns, FINISHED } from "../../team/index.ts";
import { ABANDONED, APPROVED, CLOSED_UNMERGED, DONE, FEATURE_OPEN, IN_PROGRESS, IN_REVIEW, MERGED } from "./common.ts";
import { baseRemotes, featureDir, fetchedBase, knownBase } from "./feature-branches.ts";
import { closeIssuesIfDone, lifecycleActor } from "./issue-close.ts";
import { moveIssues } from "./issue-status.ts";
import { checkoutLeftAlone, removeTaskCheckout } from "./fold-checkout-cleanup.ts";
import { branchRef, isAncestor } from "./fold.ts";
import { trySendPendingMarks } from "./marks.ts";
import { PR_OPEN } from "./review-inputs.ts";
import { allWaivers, coverageAt, taskCoveringRecord } from "./review-coverage.ts";
import { ownsBranch } from "./old-tasks.ts";
import { issueRemoteOf, syncOf, readSettings, repoOfRow, settingsSynced } from "../../workspace/index.ts";
import { type Actor, type Feature, sessionOfActor, type StoredEvent, type Store, type Task } from "../../record/index.ts";
import { removeEndedReviewWorktrees } from "./review-brief.ts";

export { CLOSED_UNMERGED, MERGED };

/** A pull request's state as the record keeps it. */
export type PullRequestEnd = "open" | "merged" | "closed";

/**
 * The feature states a pull request's end moves on. A merged or abandoned feature is final, and a
 * closed one waits for a task or a new pull request (trustmybot/tmb#152), so none of them moves.
 */
const MOVED_BY_PULL_REQUEST: ReadonlySet<string> = new Set([FEATURE_OPEN, PR_OPEN, APPROVED, IN_REVIEW]);

/**
 * The state a feature in `current` takes when its pull request is `pullRequest`: `merged` after a
 * merge, `closed` after a close without one; null when the feature stays as it is.
 */
export function featureStateAfterPullRequest(current: string, pullRequest: PullRequestEnd): string | null {
  if (!MOVED_BY_PULL_REQUEST.has(current)) return null;
  return pullRequest === "merged" ? MERGED : pullRequest === "closed" ? CLOSED_UNMERGED : null;
}

/**
 * Applies featureStateAfterPullRequest to the feature `featureId` as `actor`, in one update, when
 * the pull request that ended is the feature's current one: the same row, found by `remoteId`, the
 * pull request's id on the remote, so a url changed by a rename or a transfer still settles it. A
 * current row with no remote id yet, or a caller that has none, falls back to `url`, compared as
 * stored. A merge at an older commit of the branch than its tip (trustmybot/tmb#548) keeps the
 * feature open instead: the event names the merged head, the tip and the commits not delivered
 * (`undelivered`), and the tasks the merged head holds close as after any merge. Returns the state
 * it moved to, or null when it stayed or the record does not hold it.
 * Used by tmb's syncer (trustmybot/tmb#70), the one reader of a pull request's state.
 */
export function settleFeatureByPullRequest(
  store: Store,
  actor: Actor,
  featureId: string,
  url: string,
  pullRequest: PullRequestEnd,
  remoteId: string | null = null,
): string | null {
  const feature = store.getFeature(featureId);
  if (feature === null) return null;
  // A feature reworked after a close opens a new pull request; the old one's end must not move it.
  const current = store.mirror.currentPullRequestOf(feature.id);
  const currentRemoteId = typeof current?.remote_id === "string" && current.remote_id !== "" ? current.remote_id : null;
  const same = remoteId !== null && currentRemoteId !== null ? currentRemoteId === remoteId : feature.prUrl === url;
  if (!same || endsEarlierRound(store, feature.id)) return null;
  let next = featureStateAfterPullRequest(feature.state, pullRequest);
  if (next === null) return null;
  const head = current ?? store.mirror.pullRequestAt(url);
  const headCommit = typeof head?.head_commit === "string" && head.head_commit !== "" ? head.head_commit : null;
  // A merge at an older commit than the tip delivers only part of the branch (trustmybot/tmb#548): it stays open for a new pull request.
  const stranded = next === MERGED && headCommit !== null ? undeliveredCommits(store, feature, headCommit) : null;
  if (stranded !== null) {
    if (feature.state === FEATURE_OPEN) return null;
    next = FEATURE_OPEN;
  }
  const delivery = stranded === null ? {} : {
    merged_head: stranded.head,
    tip: stranded.tip,
    undelivered: stranded.commits,
    delivered_tasks: store.listFeatureTasks(feature.id)
      .filter((task) => task.state === DONE && task.commitSha !== null && isAncestor(stranded.dir, task.commitSha, stranded.head))
      .map((task) => task.id),
  };
  store.updateFeature(actor, feature.id, { state: next }, delivery);
  if (next === MERGED || stranded !== null) {
    // The merged head holds the task's commit; when git does not have that head, the local feature branch stands in for it.
    closeHeldTasks(store, actor, feature, head?.id ?? null, null, (dir, task) => {
      const merged = headCommit !== null && runGit(dir, ["cat-file", "-e", `${headCommit}^{commit}`]).ok ? headCommit : branchRef(feature.name);
      return isAncestor(dir, task.commitSha!, merged);
    });
  }
  return next;
}

/**
 * The commits of the feature branch `feature` that a pull request merged at `head` did not deliver:
 * the feature's tip and the commits between `head` and it, oldest first, when `head` is an older
 * commit of the branch. Null when the merge delivered the tip, or git cannot tell (the head or the
 * branch unknown to it, or a head the tip does not descend from), so the merge counts as whole.
 */
function undeliveredCommits(store: Store, feature: Feature, head: string): { dir: string; head: string; tip: string; commits: string[] } | null {
  let dir: string;
  try {
    // The record sits in the project folder's .tmb folder.
    dir = featureDir(store, path.dirname(store.folder), feature);
  } catch {
    return null;
  }
  const tip = runGit(dir, ["rev-parse", "--verify", "--quiet", `${branchRef(feature.name)}^{commit}`]);
  if (!tip.ok || tip.stdout === head || !runGit(dir, ["cat-file", "-e", `${head}^{commit}`]).ok || !isAncestor(dir, head, tip.stdout)) return null;
  const listed = runGit(dir, ["rev-list", "--reverse", `${head}..${tip.stdout}`]);
  if (!listed.ok) return null;
  const commits = listed.stdout.split("\n").filter((line) => line !== "");
  return commits.length === 0 ? null : { dir, head, tip: tip.stdout, commits };
}

/**
 * Whether the feature `featureId`'s current pull request belongs to a round before its newest reopen
 * (feature_start on a merged or closed branch). Until the new round's pull request is linked
 * the record still links the old one, the newest pull_requests row, and a syncer that folds that
 * pull request's end late (as after sync was off) would move the reopened feature back to
 * merged or closed. The record tells the rounds apart: only a pull request linked after the reopen moves
 * the feature to pr_open, so with none since then, the linked pull request ended the previous round.
 * A pull request linked again after the reopen, one the Human reopened on GitHub, counts.
 */
function endsEarlierRound(store: Store, featureId: string): boolean {
  const history = store.history(featureId);
  const reopened = history.findLastIndex((event) => event.type === "updated" && event.data.reopened === true);
  if (reopened === -1) return false;
  return !history.slice(reopened + 1).some((event) => event.type === "updated" && event.data.state === PR_OPEN);
}

/** The commits of the feature branch `feature` that a pass or a waiver covers. */
function featureCoveredCommits(store: Store, feature: Feature): string[] {
  const reviews = store.listFeatureReviews(feature.id);
  const waivers = allWaivers(store).filter((waiver) => waiver.featureId === feature.id);
  const candidates = new Set([...reviews.map((review) => review.commitSha).filter((sha): sha is string => sha !== null), ...waivers.map((waiver) => waiver.commit)]);
  return [...candidates].filter((commit) => coverageAt(reviews, waivers, commit) !== null);
}

/**
 * Whether a pass or a waiver covers `task`'s commit: an old task's own review or waiver, or, for
 * a task folded into `feature`, one on a commit of the feature branch that holds it.
 */
function commitCovered(store: Store, task: Task, feature: Feature | null, dir: string | null): boolean {
  if (task.commitSha === null) return false;
  if (ownsBranch(task)) return taskCoveringRecord(store, task) !== null;
  if (feature === null) return false;
  return featureCoveredCommits(store, feature).some((commit) => commit === task.commitSha || (dir !== null && isAncestor(dir, task.commitSha!, commit)));
}

/**
 * Once the feature branch `feature` merged, closes each of its tasks still open or in review whose
 * commit the merge holds (`holds`, asked in the repo at `dir`, or the task's own worktree's repo),
 * with cause `merged` when a pass or a waiver covered that commit and `merged_unreviewed` when none
 * did, resting on `causeRef`, the pull request's row. A task whose commit the merge does not hold,
 * or that git cannot tell about, stays as it is.
 */
function closeHeldTasks(store: Store, actor: Actor, feature: Feature, causeRef: string | null, dir: string | null, holds: (dir: string, task: Task) => boolean): void {
  for (const task of store.listTasks()) {
    if (task.featureId !== feature.id || (task.state !== IN_PROGRESS && task.state !== IN_REVIEW) || task.commitSha === null) continue;
    const repoDir = dir ?? (task.worktree === null ? null : repoOfWorktree(task.worktree));
    if (repoDir === null || !holds(repoDir, task)) continue;
    closeMergedTask(store, actor, task, causeRef ?? task.commitSha, commitCovered(store, task, feature, repoDir));
  }
  void closeIssuesIfDone(store, lifecycleActor(actor), issuesOfFeature(store, feature.id));
}

/** The issues the tasks on the feature branch `featureId` serve. */
export function issuesOfFeature(store: Store, featureId: string): string[] {
  return store.listTasks().filter((task) => task.featureId === featureId).map((task) => task.issueId);
}

/** Whether `task` is an old task in review whose current pull request is the one at `url`. */
function waitsOnPullRequest(task: Task, url: string | null): boolean {
  return ownsBranch(task) && task.state === IN_REVIEW && task.prUrl !== null && (url === null || task.prUrl === url);
}

/** The folder of the repo a task's worktree was cut from; null when git cannot tell, as when the worktree is gone. */
function repoOfWorktree(worktree: string): string | null {
  const common = runGit(worktree, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return common.ok && common.stdout !== "" ? path.dirname(common.stdout) : null;
}

/**
 * Marks the task `task` done as merged (DONE), as `actor`, the move resting on `causeRef` (the pull
 * request's row, or the commit the base branch holds): cause `merged` when a pass or a waiver
 * covered its commit (`covered`), `merged_unreviewed` when none did. Its open runs end as a close
 * ends them, and its worktree goes, its branch stays. A
 * removal that fails is kept as a note on the task's issue and never fails the caller. Then the
 * task's issue closes itself if its work is done.
 */
function closeMergedTask(store: Store, actor: Actor, task: Task, causeRef: string | null, covered: boolean): void {
  store.transaction(() => {
    store.updateTask(actor, task.id, { state: DONE, move: { cause: covered ? "merged" : "merged_unreviewed", causeRef } });
    endTaskRuns(store, actor, task.id, FINISHED);
  });
  removeMergedWorktree(store, actor, task);
  void closeIssuesIfDone(store, lifecycleActor(actor), [task.issueId]);
}

function removeMergedWorktree(store: Store, actor: Actor, task: Task): void {
  if (task.worktree === null) return;
  // Finding the worktree's repository runs git, which tmb never does for a checkout it leaves alone.
  if (checkoutLeftAlone(store, task) !== null) return;
  let problems: string[];
  try {
    const repoDir = repoOfWorktree(task.worktree);
    problems = repoDir === null ? [] : removeTaskCheckout(store, task, repoDir, task.worktree, null).problems;
  } catch (error) {
    problems = [`the worktree ${task.worktree} was not removed: ${error instanceof Error ? error.message : String(error)}`];
  }
  if (problems.length > 0) {
    store.appendComment(actor, { issueId: task.issueId, kind: "note", body: `Task ${task.id} is done: its pull request merged, but it was not cleaned up: ${problems.join("; ")}.` });
  }
}

/**
 * Closes the old task `taskId` as `actor` when the pull request at `url` merged, while the task
 * is in review and that pull request is its current one; the move has cause `merged` and rests on
 * the pull request's row. A pull request closed without a merge, or still open, leaves the task in
 * review. Returns whether it closed the task. Used by tmb's syncer, beside settleFeatureByPullRequest.
 */
export function settleTaskByPullRequest(store: Store, actor: Actor, taskId: string, url: string, pullRequest: PullRequestEnd): boolean {
  if (pullRequest !== "merged") return false;
  const task = store.getTask(taskId);
  if (task === null || !waitsOnPullRequest(task, url)) return false;
  closeMergedTask(store, actor, task, store.mirror.pullRequestAt(url)?.id ?? null, commitCovered(store, task, null, null));
  return true;
}

/**
 * What a read of the record moves at read time, as `actor`, without asking GitHub: in a repo whose pull
 * requests are not synced, each feature in pr_open whose tip the fetched copy of origin's base branch holds moves to
 * merged, then refreshLocalMerges runs. With pull requests on the syncer keeps the record true for the
 * pull requests it linked. Either way mergedElsewhere settles reviewed work merged without one.
 * Never throws, and a fetch that fails changes nothing; returns one line per feature or task it moved.
 * `refs` is the caller's own reading of the branches, when it goes on to read them: a fetch here drops the repo from it.
 * With `fetch` false it asks no remote and judges from the refs already fetched, as a session start does.
 */
export function refreshPullRequestStates(store: Store, actor: Actor, projectDir: string, { refs = new RepoRefs(), fetch = true }: { refs?: RepoRefs; fetch?: boolean } = {}): string[] {
  const moved: string[] = [];
  const reads = new RefreshReads(store, refs, fetch);
  try {
    moved.push(...fetchedMerges(store, actor, projectDir, reads));
  } catch {
    // A read or a write that fails leaves the feature as it was; the next read tries again.
  }
  moved.push(...refreshLocalMerges(store, actor, projectDir, reads));
  try {
    moved.push(...mergedElsewhere(store, actor, projectDir, reads));
  } catch {
    // A read or a write that fails leaves the record as it was; the next read tries again.
  }
  try {
    // A branch that ended, here or by the syncer, needs no review worktree any more.
    removeEndedReviewWorktrees(store, projectDir);
  } catch {
    // A worktree that stays is removed at the next refresh, or by doctor.
  }
  return moved;
}

/**
 * Fetches each base branch refreshPullRequestStates judges by, for a caller that asked it not to fetch. It
 * records nothing: the next refresh tells of a merge it brought. Never throws, and a fetch that fails changes nothing.
 */
export function fetchDeliveryBases(store: Store, projectDir: string): void {
  const reads = new RefreshReads(store, new RepoRefs());
  const work = [openWithoutSync, waitingWithoutSync, deliveringFeatures, coveredTasks].flatMap((select): OntoBase[] => {
    try {
      return select(store, projectDir, reads.refs);
    } catch {
      return [];
    }
  });
  for (const { dir, repo, baseBranch } of work) reads.deliveryBases(dir, repo, baseBranch);
}

/** Work in the repo at `dir`, by the name `repo` of its row, that goes onto `baseBranch`. */
type OntoBase = { dir: string; repo: string | null; baseBranch: string };

/** Whether the syncer reads the pull requests of a repo, named as a feature or a task names it: the `sync` its remote is read by says. */
function pullRequestsSynced(store: Store, projectDir: string): (repo: string | null) => boolean {
  const inForce = settingsSynced(projectDir, readSettings(store));
  return (repo) => syncOf(inForce(repo)).pull_requests.enabled;
}

/**
 * In a repo with pull requests off no syncer sends a mark that still waits after its push (marks.ts), so a tool call that refreshes the
 * branches does, for each commit a remote-tracking branch holds: asking git costs less than asking
 * GitHub about a commit nobody pushed. Never throws.
 */
export function sendArrivedMarks(store: Store, actor: Actor, projectDir: string): void {
  try {
    const synced = pullRequestsSynced(store, projectDir);
    const newest = new Map(store.listReviewMarks().map((mark) => [mark.commitSha, mark]));
    const dirs = new Set(
      [...newest.values()]
        .filter((mark) => mark.sentAt === null)
        .map((mark) => (mark.featureId !== null ? store.getFeature(mark.featureId)! : store.getTask(mark.taskId!)!))
        .filter((work) => !synced(work.repo))
        .map((work) => repoOfRow(store, projectDir, work).dir),
    );
    for (const dir of dirs) {
      trySendPendingMarks(store, actor, dir, (commit) => runGit(dir, ["for-each-ref", "--count=1", "--contains", commit, "refs/remotes"]).stdout !== "");
    }
  } catch {
    // The marks stay recorded as not sent, for the next listing.
  }
}

/** In each repo with pull requests off, each feature in pr_open, at its tip. */
function openWithoutSync(store: Store, projectDir: string, refs: RepoRefs): (OntoBase & { feature: Feature; tip: string })[] {
  const synced = pullRequestsSynced(store, projectDir);
  return store.listFeatures(PR_OPEN).filter((feature) => !synced(feature.repo)).flatMap((feature) => {
    const dir = featureDir(store, projectDir, feature);
    const tip = refs.commitOf(dir, branchRef(feature.name));
    return tip === null ? [] : [{ feature, dir, tip, repo: feature.repo, baseBranch: feature.baseBranch }];
  });
}

/**
 * In each repo with pull requests off, moves each feature in pr_open to merged once the fetched copy of its pull
 * request's base branch (deliveryBases) holds the work of its tip. A pull request closed without a merge is not seen, so its
 * feature stays pr_open. One line per feature it moved.
 */
function fetchedMerges(store: Store, actor: Actor, projectDir: string, reads: RefreshReads): string[] {
  const moved: string[] = [];
  const open = openWithoutSync(store, projectDir, reads.refs).map((each) => ({ ...each, bases: reads.deliveryBases(each.dir, each.repo, each.baseBranch) }));
  const held = firstHolding(open.map(({ feature, dir, tip, bases }) => ({ dir, bases, commit: tip, from: feature.baseCommit })));
  for (const [at, { feature, dir, tip }] of open.entries()) {
    const base = held[at];
    if (base === undefined) continue;
    store.updateFeature(actor, feature.id, { state: MERGED });
    const pullRequest = feature.prUrl === null ? null : store.mirror.pullRequestAt(feature.prUrl);
    closeHeldTasks(store, actor, feature, pullRequest?.id ?? null, dir, (repoDir, task) => firstHolding([{ dir: repoDir, bases: [base], commit: task.commitSha, from: task.baseCommit }])[0] !== undefined);
    moved.push(
      `${feature.name}: the base branch ${feature.baseBranch} at ${base} holds the work of its tip ${tip}, so its pull request${feature.prUrl === null ? "" : ` ${feature.prUrl}`} counts as merged and the feature branch is ${MERGED}`,
    );
  }
  return moved;
}

/**
 * What one refresh reads of git, each thing once: the branches of each repo, and the commits each base
 * branch is at on the remotes, fetched first unless `fetch` is false. It lives as long as the refresh.
 */
class RefreshReads {
  private readonly bases = new Map<string, readonly string[]>();

  constructor(private readonly store: Store, readonly refs: RepoRefs, private readonly fetch = true) {}

  /** deliveryBases of a base branch, read once for all the work that goes onto it; none when the base cannot be read. */
  deliveryBases(dir: string, repo: string | null, baseBranch: string): readonly string[] {
    const key = JSON.stringify([dir, repo, baseBranch]);
    let bases = this.bases.get(key);
    if (bases === undefined) {
      try {
        bases = deliveryBases(this.store, dir, repo, baseBranch, `work on ${baseBranch}`, this.fetch);
      } catch {
        bases = [];
      }
      // A fetch moves the remote-tracking branches.
      if (this.fetch) this.refs.forget(dir);
      this.bases.set(key, bases);
    }
    return bases;
  }
}

/**
 * The commits that show what the base branch `baseBranch` of the repository a pull request opens on
 * holds (baseRemotes); work is delivered once one of them holds it. For origin's own repository,
 * fetchedBase, or knownBase with `fetch` false. For a fork's upstream, the refs already fetched from its remotes, with no fetch here:
 * none when the clone has none, since unknown is not merged. Throws when the base cannot be read.
 */
function deliveryBases(store: Store, dir: string, repo: string | null, baseBranch: string, cutting: string, fetch: boolean): string[] {
  const issueRemote = issueRemoteOf(readSettings(store), repo);
  const { fork, remotes } = baseRemotes(dir, issueRemote, baseBranch, cutting);
  return fork ? fetchedRefs(dir, remotes, baseBranch) : [(fetch ? fetchedBase : knownBase)(dir, issueRemote, baseBranch, cutting)];
}

/** Each open feature branch whose tasks are all over and whose tip, which holds work of this round, a pass or a waiver covers. */
function deliveringFeatures(store: Store, projectDir: string, refs: RepoRefs): (OntoBase & { feature: Feature; own: Task[]; tip: string })[] {
  const tasks = store.listTasks();
  const reviewed = store.listFeatures(FEATURE_OPEN).flatMap((feature) => {
    const own = tasks.filter((task) => task.featureId === feature.id);
    if (own.some((task) => task.state !== DONE && task.state !== ABANDONED)) return [];
    try {
      const dir = featureDir(store, projectDir, feature);
      const tip = refs.commitOf(dir, branchRef(feature.name));
      return tip === null || !featureCoveredCommits(store, feature).includes(tip) ? [] : [{ feature, own, dir, tip, repo: feature.repo, baseBranch: feature.baseBranch }];
    } catch {
      return [];
    }
  });
  // A task of this round is on the branch: not one of a round before a reopen, which the base already held.
  const done = reviewed.flatMap(({ feature, own, dir, tip }) => own.flatMap((task) => (task.state === DONE && task.commitSha !== null ? [{ feature, dir, tip, commit: task.commitSha }] : [])));
  const reached = ancestry([...done.map(({ dir, tip, commit }) => ({ dir, ancestor: commit, descendant: tip })), ...done.map(({ feature, dir, commit }) => ({ dir, ancestor: commit, descendant: feature.baseCommit }))]);
  const worked = new Set(done.filter((_, at) => reached[at] === true && reached[done.length + at] !== true).map(({ feature }) => feature.id));
  return reviewed.filter(({ feature }) => worked.has(feature.id));
}

/** Each old task in review with no pull request whose commit a pass or a waiver covers. */
function coveredTasks(store: Store, projectDir: string): (OntoBase & { task: Task })[] {
  return store.listTasks(IN_REVIEW).flatMap((task) => {
    if (!ownsBranch(task) || task.prUrl !== null) return [];
    try {
      const { dir, baseBranch } = repoOfRow(store, projectDir, task);
      return baseBranch === null || !commitCovered(store, task, null, null) ? [] : [{ task, dir, repo: task.repo, baseBranch }];
    } catch {
      return [];
    }
  });
}

/**
 * Reviewed work with no pull request in the record: an open feature
 * branch whose tasks are all over, or an old task in review with no pull request, moves once the
 * base branch of its pull request's target (deliveryBases) holds it. Work no pass or waiver covers
 * stays. No pull request moved its issues to in_review, so this does before closing them. One
 * that cannot be read or written stays for the next read and does not stop the others.
 */
function mergedElsewhere(store: Store, actor: Actor, projectDir: string, reads: RefreshReads): string[] {
  const moved: string[] = [];
  const delivering = deliveringFeatures(store, projectDir, reads.refs).map((each) => ({ ...each, bases: reads.deliveryBases(each.dir, each.repo, each.baseBranch) }));
  const featureBases = firstHolding(delivering.map(({ feature, dir, tip, bases }) => ({ dir, bases, commit: tip, from: feature.baseCommit })));
  for (const [at, { feature, own, tip }] of delivering.entries()) {
    const base = featureBases[at];
    if (base === undefined) continue;
    try {
      store.updateFeature(actor, feature.id, { state: MERGED });
      moveIssues(store, lifecycleActor(actor), own.filter((task) => task.state !== ABANDONED).map((task) => task.issueId), "in_review");
      void closeIssuesIfDone(store, lifecycleActor(actor), issuesOfFeature(store, feature.id));
      moved.push(`${feature.name}: the base branch ${feature.baseBranch} at ${base} holds the work of its reviewed tip ${tip}, so the feature branch is ${MERGED}`);
    } catch {
      continue;
    }
  }
  const covered = coveredTasks(store, projectDir).map((each) => ({ ...each, bases: reads.deliveryBases(each.dir, each.repo, each.baseBranch) }));
  const taskBases = firstHolding(covered.map(({ task, dir, bases }) => ({ dir, bases, commit: task.commitSha, from: task.baseCommit })));
  for (const [at, { task, baseBranch }] of covered.entries()) {
    const base = taskBases[at];
    if (base === undefined) continue;
    try {
      moveIssues(store, lifecycleActor(actor), [task.issueId], "in_review");
      closeMergedTask(store, actor, task, task.commitSha, true);
      moved.push(`task ${task.id}: the base branch ${baseBranch} at ${base} holds the work of its reviewed commit ${task.commitSha}, so the task is ${DONE}`);
    } catch {
      continue;
    }
  }
  return moved;
}

/** Whether this git has `merge-tree --write-tree` (git 2.38 and later), which the squash check needs. */
let writeTreeSupport: boolean | null = null;
function gitWritesMergeTrees(dir: string): boolean {
  if (writeTreeSupport === null) {
    const version = /(\d+)\.(\d+)/.exec(runGit(dir, ["version"]).stdout);
    writeTreeSupport = version !== null && (Number(version[1]) > 2 || (Number(version[1]) === 2 && Number(version[2]) >= 38));
  }
  return writeTreeSupport;
}

/** The note tmb gives when its git cannot see a squash or a rebase merge. */
export function oldGitNote(): string {
  return "git is older than 2.38, so tmb records an approved branch merged only once the base branch holds its tip, not after a squash or a rebase merge by hand; the planner ends such a branch with feature_abandon or task_abandon and the reason";
}

/** Whether one of the commits `bases`, a base branch as each remote or the clone has it, holds the work of `commit`, made on top of `from`. */
type HoldingAsk = { dir: string; bases: readonly string[]; commit: string | null; from: string | null };

/**
 * For each ask, the first of its bases that holds the work, undefined when none does or git cannot
 * tell. A base holds it when it holds the commit itself (a merge), or when merging the commit into it
 * would change nothing, as after a squash or a rebase merge done by hand (trustmybot/tmb#214). A
 * commit with no work of its own past `from` never counts as merged. When the base changed the same
 * lines again after the merge, the check cannot tell, and it says no. All are settled together, in a
 * number of git processes that depends on the repos alone.
 */
function firstHolding(asks: readonly HoldingAsk[]): (string | undefined)[] {
  const pairs = asks.flatMap(({ dir, bases, commit, from }, ask) => (commit === null ? [] : bases.map((base) => ({ ask, dir, base, commit, from }))));
  const started = pairs.flatMap(({ dir, commit, from }, at) => (from === null ? [] : [{ at, dir, ancestor: commit, descendant: from }]));
  const ancestors = ancestry([...pairs.map(({ dir, base, commit }) => ({ dir, ancestor: commit, descendant: base })), ...started]);
  const held = ancestors.slice(0, pairs.length);
  const withoutWork = new Set(started.filter((_, at) => ancestors[pairs.length + at] !== false).map(({ at }) => at));
  const open = pairs.filter(({ dir }, at) => !withoutWork.has(at) && held[at] === false && gitWritesMergeTrees(dir));
  const unchanged = mergesChangeNothing(open);
  const holding = new Set([...pairs.filter((_, at) => !withoutWork.has(at) && held[at] === true), ...open.filter((_, at) => unchanged[at])]);
  const first = new Map<number, string>();
  for (const pair of pairs) if (holding.has(pair) && !first.has(pair.ask)) first.set(pair.ask, pair.base);
  return asks.map((_, ask) => first.get(ask));
}

/** In each repo with pull requests off, each old task in review that waits on its pull request. */
function waitingWithoutSync(store: Store, projectDir: string): (OntoBase & { task: Task })[] {
  const synced = pullRequestsSynced(store, projectDir);
  return store.listTasks(IN_REVIEW).filter((task) => !synced(task.repo) && waitsOnPullRequest(task, null)).flatMap((task) => {
    const { dir, baseBranch } = repoOfRow(store, projectDir, task);
    return baseBranch === null ? [] : [{ task, dir, repo: task.repo, baseBranch }];
  });
}

/**
 * In a repo with no remote (trustmybot/tmb#183) the Human merges a ready feature branch, or a ready
 * old task, locally. Once the local base branch holds its work, a feature moves to merged and a
 * task to closed. A ready feature branch whose tip no pass or waiver covers is open again. With pull requests off, an in-review old task with a pull request is done once
 * the fetched base branch holds its commit (trustmybot/tmb#458). Never throws; returns one line per
 * one it moved, and a note when git is too old to see a squash or a rebase merge while something is
 * still ready.
 */
export function refreshLocalMerges(store: Store, actor: Actor, projectDir: string, reads: RefreshReads = new RefreshReads(store, new RepoRefs())): string[] {
  const localBase = (dir: string, baseBranch: string): string[] => [reads.refs.commitOf(dir, branchRef(baseBranch))].filter((commit) => commit !== null);
  const moved: string[] = [];
  let stillReady = false;
  try {
    // A reopened feature's base commit is the base tip it took in (feature_start), so the base holding
    // the previous round's tip is no work of this round and never counts as its merge.
    const features = store.listFeatures(APPROVED).map((feature) => {
      const dir = featureDir(store, projectDir, feature);
      return { feature, dir, tip: reads.refs.commitOf(dir, branchRef(feature.name)) };
    });
    const heldFeatures = firstHolding(features.map(({ feature, dir, tip }) => ({ dir, bases: localBase(dir, feature.baseBranch), commit: tip, from: feature.baseCommit })));
    for (const [at, { feature, tip }] of features.entries()) {
      if (heldFeatures[at] === undefined) {
        // Approval holds only at a tip a pass or a waiver covers: a hand merge of the base moves past it, a fail takes it back.
        if (tip !== null && !featureCoveredCommits(store, feature).includes(tip)) {
          store.updateFeature(actor, feature.id, { state: FEATURE_OPEN });
          moved.push(`${feature.name}: no pass or waiver covers its tip ${tip}, so the feature branch is ${FEATURE_OPEN} again`);
          continue;
        }
        stillReady = true;
        continue;
      }
      store.updateFeature(actor, feature.id, { state: MERGED });
      void closeIssuesIfDone(store, lifecycleActor(actor), issuesOfFeature(store, feature.id));
      moved.push(`${feature.name}: the base branch ${feature.baseBranch} holds the work of its tip ${tip}, so the feature branch is ${MERGED}`);
    }
    const approved = store.listTasks(APPROVED).map((task) => ({ task, repo: repoOfRow(store, projectDir, task) }));
    const heldTasks = firstHolding(approved.map(({ task, repo }) => ({ dir: repo.dir, bases: repo.baseBranch === null ? [] : localBase(repo.dir, repo.baseBranch), commit: task.commitSha, from: task.baseCommit })));
    for (const [at, { task, repo }] of approved.entries()) {
      if (heldTasks[at] === undefined) {
        stillReady = true;
        continue;
      }
      store.updateTask(actor, task.id, { state: DONE, move: { cause: "merged_locally", causeRef: task.commitSha } });
      void closeIssuesIfDone(store, lifecycleActor(actor), [task.issueId]);
      moved.push(`task ${task.id}: the base branch ${repo.baseBranch} holds the work of its commit ${task.commitSha}, so the task is ${DONE}`);
    }
    // In a repo with pull requests off nothing reads GitHub, so an old task's pull request counts as merged once the fetched base branch holds its commit.
    const waiting = waitingWithoutSync(store, projectDir).map((each) => ({ ...each, bases: reads.deliveryBases(each.dir, each.repo, each.baseBranch) }));
    const fetchedBases = firstHolding(waiting.map(({ task, dir, bases }) => ({ dir, bases, commit: task.commitSha, from: task.baseCommit })));
    for (const [at, { task, baseBranch }] of waiting.entries()) {
      const base = fetchedBases[at];
      if (base === undefined) continue;
      closeMergedTask(store, actor, task, task.commitSha, commitCovered(store, task, null, null));
      moved.push(`task ${task.id}: the base branch ${baseBranch} at ${base} holds the work of its commit ${task.commitSha}, so its pull request ${task.prUrl} counts as merged and the task is ${DONE}`);
    }
    if (stillReady && !gitWritesMergeTrees(projectDir)) moved.push(oldGitNote());
  } catch {
    // A read or a write that fails leaves the record as it was; the next read tries again.
  }
  return moved;
}

/** Record text on one line and quoted, so a title cannot forge a heading or a line of a list. */
function quotedLine(text: string): string {
  return JSON.stringify(text.replace(/[\s\p{Cc}]+/gu, " ").trim());
}

/** Which recorded ends count: after the time `since` (none: all), up to the event `through`, and not written in the session `exceptSession`. */
export type PullRequestEndWindow = { since: string | null; through: string | null; exceptSession: string | null };

function inWindow(event: StoredEvent, window: PullRequestEndWindow): boolean {
  if (window.through === null || event.id > window.through) return false;
  if (window.since !== null && event.at <= window.since) return false;
  return window.exceptSession === null || sessionOfActor(event.actor) !== window.exceptSession;
}

/** The newest event that moved the record `id` to `state`; null when none did. */
function movedTo(store: Store, id: string, state: string): StoredEvent | null {
  return store.history(id).findLast((event) => event.type === "updated" && event.data.state === state) ?? null;
}

/**
 * What a feature branch's partial merge left out, from the event that kept it open: the merged head,
 * the tip and the commits not delivered, and how to deliver them.
 */
function partialMergeLine(feature: Feature, data: Record<string, unknown>): string {
  const commits = (data.undelivered as unknown[]).map(String);
  const pullRequest = feature.prUrl === null ? "its pull request" : `its pull request ${feature.prUrl}`;
  return (
    `${feature.name}: ${pullRequest} merged at ${String(data.merged_head)}, an older commit than its tip ${String(data.tip)}, so ${commits.length} commit${commits.length === 1 ? " was" : "s were"} not delivered: ${commits.join(", ")}. ` +
    `The feature branch stays ${FEATURE_OPEN}: open a new pull request for its tip once a pass or a waiver covers it.`
  );
}

/**
 * The pull request ends the record holds in `window`, read from the record and never from GitHub:
 * each feature that moved to merged or closed, each feature a merge at an older commit than its tip
 * kept open, with the commits not delivered, and each old task that closed with cause `merged`
 * or `merged_unreviewed`, as the syncer or a local merge recorded them. One line each, features first.
 */
export function recordedPullRequestEnds(store: Store, window: PullRequestEndWindow): string[] {
  const lines: string[] = [];
  for (const feature of [...store.listFeatures(MERGED), ...store.listFeatures(CLOSED_UNMERGED)]) {
    const event = movedTo(store, feature.id, feature.state);
    if (event === null || !inWindow(event, window)) continue;
    const pullRequest = feature.prUrl === null ? "" : ` its pull request ${feature.prUrl}`;
    lines.push(
      feature.state === MERGED
        ? `${feature.name}:${pullRequest === "" ? " its work" : pullRequest} merged, so the feature branch is ${MERGED}`
        : `${feature.name}:${pullRequest === "" ? " its pull request" : pullRequest} was closed without a merge, so the feature branch is ${CLOSED_UNMERGED}. Start a task on it to rework it, or open a new pull request once a pass or a waiver covers its tip.`,
    );
  }
  for (const feature of store.listFeatures(FEATURE_OPEN)) {
    const event = movedTo(store, feature.id, FEATURE_OPEN);
    if (event === null || !Array.isArray(event.data.undelivered) || !inWindow(event, window)) continue;
    lines.push(partialMergeLine(feature, event.data));
  }
  // Told apart before its events are read: a task on a feature branch is the common one, and the record keeps them all.
  for (const task of store.listTasks(DONE).filter(ownsBranch)) {
    const event = movedTo(store, task.id, DONE);
    if (event === null || (event.data.cause !== "merged" && event.data.cause !== "merged_unreviewed") || !inWindow(event, window)) continue;
    lines.push(`task ${task.id} ${quotedLine(task.title)}: ${task.prUrl === null ? "its work" : `its pull request ${task.prUrl}`} merged, so the task is ${DONE}`);
  }
  return lines;
}

/**
 * Each old task in review whose current pull request the record holds as closed without a
 * merge, with its URL and how to take it up: a new pull request while a pass or a waiver covers its
 * commit, else a reopen to rework it or an abandon. One line each; empty when there is none.
 */
export function closedUnmergedTasks(store: Store): string[] {
  const lines: string[] = [];
  for (const task of store.listTasks(IN_REVIEW)) {
    if (!waitsOnPullRequest(task, null)) continue;
    if (store.mirror.pullRequestAt(task.prUrl!)?.state !== "closed") continue;
    lines.push(
      `task ${task.id} ${quotedLine(task.title)}: its pull request ${task.prUrl} was closed without a merge, and the task waits in review. ` +
        `While a pass or a waiver still covers its commit${task.commitSha === null ? "" : ` ${task.commitSha}`}, open a new pull request; otherwise reopen the task with task_start and \`reopen\` to rework it, or abandon it with task_abandon.`,
    );
  }
  return lines;
}
