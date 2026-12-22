// The review of a whole feature branch in agile mode. The reviewer judges the branch at its tip
// and records a pass or a fail on that exact commit; the Human may waive the review instead, also
// on that commit. Only then does the engine push the branch and open its one pull request into
// the base branch. The push gate reads the same coverage, so a commit no pass or waiver covers
// never reaches the base branch by a push either.
import { existsSync } from "node:fs";
import path from "node:path";
import { bareIdRefusal, findBareIds, newId, PROJECT_DIR_NAME, runningName } from "../../platform/index.ts";
import { githubRepoOf, runGit } from "../../platform/index.ts";
import { comparePrTests, PR_TESTS_TIMEOUT_MS, regressionsText, requireNotFrozen, runTestSuite, type SuiteRun } from "../../gates/index.ts";
import { endHostReviewerRun, ensureHostReviewerRun, FINISHED, isReviewerHost, openRunsOf, verdictRunOf } from "../../team/index.ts";
import type { Actor, Feature, Store } from "../../record/index.ts";
import { openedPullRequestLacks, pullRequestLacks } from "../../session/index.ts";
import { ABANDONED, APPROVED, CLOSED_UNMERGED, DONE, endReadyLine, FEATURE_OPEN, localMergeCommand, type OperationContext, PR_OPEN, lacksEntry, type LocalMerge } from "./common.ts";
import { closeIssuesIfDone, lifecycleActor } from "./issue-close.ts";
import { HandlerError } from "../errors.ts";
import { featureDir, featureTip, knownBase } from "./feature-branches.ts";
import { addDetachedWorktree, removeDetachedWorktree } from "./detached-worktree.ts";
import { shortTaskId, WORKTREES_DIR } from "./task-brief.ts";
import { hasOrigin, isAncestor, pushFeature } from "./fold.ts";
import { replacedTip } from "./feature-branch-push.ts";
import { markRequiredOn, markReviewed, trySendPendingMarks, waivedLine } from "./marks.ts";
import { docReviewOf, featureBriefOf, openReviewWorktree, reviewRangeOf, takesReview, removeReviewWorktree, requireTipHoldsBase, reviewLine, reviewWorktreePath } from "./review-brief.ts";
import { featureReviewFolder, requireTipTmbMade, requireUntouchedReview, type TipRefusal, VERDICT_NOT_RECORDED } from "./review-tree.ts";
import {
  type FeatureBrief,
  featureBriefSchema,
  type FeatureMergeResult,
  featureMergeSchema,
  type FeaturePrResult,
  featurePrSchema,
  featureWaiveSchema,
  type Finding,
  type ReviewRecordInput,
  type ReviewRecordResult,
  reviewRecordSchema,
  summaryOf,
  type WaiveResult,
} from "./review-inputs.ts";
import {
  GH_PULL_REQUEST_MERGES,
  GH_PULL_REQUESTS,
  headRemoteOf,
  matchesPullRequest,
  type PullRequestMerges,
  pullRequestHead,
  pullRequestTargetOf,
  type PullRequests,
} from "./review-pull-requests.ts";
import { allWaivers, coverageAt } from "./review-coverage.ts";
import { MERGED, settleFeatureByPullRequest } from "./pull-request-state.ts";
import { moveIssues } from "./issue-status.ts";
import { validateInput } from "../input.ts";
import { graphFault, issueRemoteOf, presetOf, prMergerOf, type PrTests, prTestsOf, readSettings, repoOfRow, sharedFoldersOf } from "../../workspace/index.ts";

/** The review of a whole feature branch for one caller: its brief, the verdict, the Human's waiver and its pull request. */
export class FeatureReviewService {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly context: OperationContext,
    private readonly pullRequests: PullRequests = GH_PULL_REQUESTS,
    private readonly merges: PullRequestMerges = GH_PULL_REQUEST_MERGES,
  ) {}

  /**
   * `blockedBy` is the refusal of a repo whose code graph cannot be built: the brief shows the branch
   * with it and hands out no review.
   */
  brief(input: unknown, blockedBy?: string): FeatureBrief {
    const { store, actor } = this;
    const { feature } = validateInput<{ feature: string }>("feature_brief", featureBriefSchema, input);
    const found = this.requireFeature(feature);
    const brief = featureBriefOf(store, this.context.projectDir, found);
    if (blockedBy !== undefined) {
      const dir = featureDir(store, this.context.projectDir, found);
      const reviewRange = reviewRangeOf(dir, store.listFeatureReviews(found.id), brief.mergeBase, brief.tip, brief.base);
      return { ...brief, blockedBy, reviewRange, worktree: null, projectFolder: null };
    }
    // The reviewer reviews in a clean worktree at the tip, never in a folder another session edits; a later brief replaces it.
    const review = takesReview(found) ? openReviewWorktree(store, this.context.projectDir, found, brief.tip) : null;
    if (review === null) removeReviewWorktree(store, this.context.projectDir, found);
    // A reviewer host that already gave a verdict in this session reviews again in a new run.
    if (actor.kind === "agent" && actor.role === "reviewer") ensureHostReviewerRun(store, actor.host, actor.session);
    const dir = featureDir(store, this.context.projectDir, found);
    const reviewRange = reviewRangeOf(dir, store.listFeatureReviews(found.id), brief.mergeBase, brief.tip, brief.base);
    const docs = docReviewOf(store, dir, reviewRange, brief.mergeBase, this.context);
    const spawnName = this.context.spawnName;
    return { ...brief, ...(spawnName === undefined ? {} : { spawnName: spawnName("feature", found.id) }), reviewRange, ...docs, worktree: review?.worktree ?? null, projectFolder: review?.projectFolder ?? null, ...(review?.notLinkedStale === undefined ? {} : { notLinkedStale: review.notLinkedStale }) };
  }

  async record(input: unknown): Promise<ReviewRecordResult> {
    const { store, actor } = this;
    const given = validateInput<ReviewRecordInput>("feature_review", reviewRecordSchema, input);
    // The permission table lets only the reviewer, an agent, record a review.
    if (actor.kind !== "agent") {
      throw new HandlerError("refused", `only the reviewer records a review; the Human waives one instead, with \`${runningName()} feature waive <name> --reason <text>\``);
    }
    const blocking = given.blocking ?? [];
    const notes = given.notes ?? [];
    if (given.verdict === "pass" && blocking.length > 0) throw new HandlerError("invalid_input", "a pass names no blocking finding; with one, the verdict is fail");
    if (given.verdict === "fail" && blocking.length === 0) throw new HandlerError("invalid_input", "a fail names at least one blocking finding");

    // Every check of the call, made before the suite runs and again after it, since any of them can change meanwhile.
    const checked = () => {
      // Only the host whose reviewer is running records a verdict: another host's open run is not this one's.
      if (openRunsOf(store, actor.host).length === 0) {
        throw new HandlerError(
          "refused",
          "no reviewer run is open: a review is recorded only by a reviewer the host started as a subagent, or by a host set up as the reviewer after it read the branch's feature_brief, and tmb records that start",
        );
      }
      const feature = this.requireOpenFeature(given.feature, "it takes no review");
      refuseReviewWithOpenTasks(store, feature);
      const dir = featureDir(store, this.context.projectDir, feature);
      const tip = featureTip(dir, feature);
      const resolved = runGit(dir, ["rev-parse", "--verify", "--quiet", `${given.commit}^{commit}`]);
      if (!resolved.ok || resolved.stdout !== tip) {
        throw new HandlerError(
          "refused",
          `the feature branch ${feature.name} is at ${tip}, not at the commit reviewed (${given.commit}); read feature_brief again and review the branch at its tip`,
        );
      }
      // The reviewer edits nothing (trustmybot/tmb#303): its folder is clean and at the tip, and the tip is the one tmb made.
      const underReview = featureReviewFolder(dir, feature, tip);
      requireUntouchedReview(underReview.folder, underReview.tip, this.context.hostOwnFiles?.(this.context.projectDir));
      // The review worktree feature_brief handed over is where the reviewer ran: it too is clean and at the tip.
      const reviewWorktree = reviewWorktreePath(this.context.projectDir, feature);
      if (existsSync(reviewWorktree)) requireUntouchedReview(reviewWorktree, tip, this.context.hostOwnFiles?.(reviewWorktree));
      requireTipTmbMade(store, dir, feature, tip);
      const base = requireTipHoldsBase(store, dir, feature, tip, "the verdict was not recorded");
      refuseReviewerWhoWrote(store, actor, feature);
      // The review names the run that wrote it: the open run naming this feature branch, else one naming nothing, which then
      // names the branch, since a branch review's start prompt may not name it (trustmybot/tmb#135, trustmybot/tmb#459).
      const run = verdictRunOf(store, actor.host, { featureId: feature.id });
      if (run === undefined) {
        throw new HandlerError(
          "refused",
          `no open reviewer run of this host names the feature branch ${feature.name} or names nothing: each open one reviews another change. Start the reviewer with the ${reviewLine(feature.name)} line in its prompt, so its run names the branch`,
        );
      }
      return { feature, dir, tip, base, run };
    };
    let state = checked();
    if (given.verdict === "pass" && (await this.runPrTests(state.feature, state.dir, state.tip, state.base, PASS_NOT_RECORDED))) state = checked();
    const { feature, dir, tip, run } = state;

    const findings: Finding[] = [...blocking.map((text) => ({ text, blocking: true })), ...notes.map((text) => ({ text, blocking: false }))];
    const id = store.transaction(() => {
      const written = store.appendReview(actor, { verdict: given.verdict, findings, featureId: feature.id, commitSha: tip, runId: run.id });
      if (run.featureId === null && run.taskId === null) store.setRunFeature(actor, run.id, feature.id);
      return written;
    });
    const review = summaryOf(store.listFeatureReviews(feature.id).find((each) => each.id === id)!);
    if (isReviewerHost(store, actor.host)) endHostReviewerRun(store, actor.host, FINISHED, run.id, actor.session);
    const mark = markReviewed(store, actor, dir, { featureId: feature.id }, tip, given.verdict, blocking.length);
    // The verdict is recorded, so the review worktree has done its work.
    const cleanupProblem = removeReviewWorktree(store, this.context.projectDir, feature);
    const covered = given.verdict === "pass";
    const { localMerge, next } = covered
      ? this.afterCoverage(feature, dir, tip)
      : { localMerge: null, next: `the planner reworks each blocking finding as a task on ${feature.name}, then starts the reviewer again` };
    return { review, feature: feature.name, covered, next, localMerge, mark, ...(cleanupProblem === null ? {} : { cleanupProblem }) };
  }

  /**
   * What a pass or a waiver at `tip` allows. In a repo with no remote no pull request opens
   * (trustmybot/tmb#183), so the branch is approved here for the Human to merge locally.
   */
  private afterCoverage(feature: Feature, dir: string, tip: string): { localMerge: LocalMerge | null; next: string } {
    const open = this.store.listFeatureTasks(feature.id).filter((task) => task.state !== DONE && task.state !== ABANDONED);
    // The verdict or waiver is already recorded, so a base that cannot be read is a reason to wait, not a refusal.
    const behind = (): string | null => {
      try {
        const base = knownBase(dir, issueRemoteOf(readSettings(this.store), feature.repo), feature.baseBranch, `the feature branch ${feature.name}`);
        return isAncestor(dir, base, tip) ? null : `${tip} does not hold the tip of the base branch ${feature.baseBranch} (${base})`;
      } catch (error) {
        if (error instanceof HandlerError) return error.message;
        throw error;
      }
    };
    const waits = open.length > 0 ? `${open.length} task(s) on ${feature.name} are not done yet` : behind();
    if (hasOrigin(dir)) {
      const next = waits === null ? `the pull request may open, from ${feature.name} at ${tip} into ${feature.baseBranch}` : `the pull request waits: ${waits}`;
      return { localMerge: null, next };
    }
    // The freeze holds here too: approving is this repo's opening of a pull request.
    const notYet = this.store.activeFreeze() === null ? waits : "the project is frozen; once the Human unfreezes it, a pass or a waiver recorded again approves it";
    if (notYet !== null) return { localMerge: null, next: `the repository has no remote, and ${feature.name} is not approved yet: ${notYet}` };
    this.store.updateFeature(this.actor, feature.id, { state: APPROVED });
    this.moveIssuesInReview(feature);
    const localMerge = { dir, command: localMergeCommand(feature.baseBranch, feature.name), otherwise: endReadyLine("feature", feature.name) };
    return { localMerge, next: `the repository has no remote, so no pull request opens: ${feature.name} is approved, for the Human to merge locally as localMerge says` };
  }

  async waive(input: unknown): Promise<WaiveResult> {
    const { store, actor } = this;
    const given = validateInput<{ feature: string; reason: string }>("feature_waive", featureWaiveSchema, input);
    const checked = () => {
      const feature = this.requireOpenFeature(given.feature, "there is no review to waive");
      const dir = featureDir(store, this.context.projectDir, feature);
      const commit = featureTip(dir, feature);
      requireTipTmbMade(store, dir, feature, commit, WAIVER_NOT_RECORDED);
      // The suite compares the tip with the base it holds.
      const base = prTestsOf(readSettings(store), feature.repo) === null ? null : requireTipHoldsBase(store, dir, feature, commit, WAIVER_NOT_RECORDED.notDone);
      const open = store.listFeatureTasks(feature.id).filter((task) => task.state !== DONE && task.state !== ABANDONED).map((task) => task.id);
      return { feature, dir, commit, base, open };
    };
    const before = checked();
    const { feature, dir, commit } = before;
    if (before.base !== null && (await this.runPrTests(feature, dir, commit, before.base, WAIVER_NOT_RECORDED))) {
      const after = checked();
      const started = after.open.filter((id) => !before.open.includes(id));
      if (after.commit !== commit || started.length > 0) {
        const what = after.commit !== commit ? `the feature branch ${feature.name} moved from ${commit} to ${after.commit}` : `task ${started.join(", ")} opened on ${feature.name}`;
        throw new HandlerError("refused", `${what} while its tests ran, so ${WAIVER_NOT_RECORDED.notDone}. ${WAIVER_NOT_RECORDED.remedy}`);
      }
    }
    const reason = given.reason.trim();
    const id = store.recordWaiver(actor, { featureId: feature.id, commitSha: commit, reason, detail: { feature: feature.name } });
    const waiver = store.getWaiver(id)!;
    const mark = markReviewed(store, actor, dir, { featureId: feature.id }, commit, "waiver", reason);
    return { id, feature: feature.name, commit, reason, by: waiver.createdBy, at: waiver.createdAt, mark, ...this.afterCoverage(feature, dir, commit) };
  }

  async pr(input: unknown): Promise<FeaturePrResult> {
    const { store, actor } = this;
    const given = validateInput<{ feature: string; title: string; body?: string; needed_by?: string }>("feature_pr", featurePrSchema, input);
    requireNotFrozen(store, "feature_pr");
    // GitHub's readers cannot open a record id, so text naming one is refused before anything is pushed.
    const bareIds = findBareIds(`${given.title}\n${given.body ?? ""}`);
    if (bareIds.length > 0) throw new HandlerError("refused", `${bareIdRefusal("the pull request's title or body", bareIds)}. Nothing was pushed and no pull request opened.`);
    // A branch whose pull request closed without a merge takes a new one (trustmybot/tmb#152); a merged one is final.
    const feature = this.requireFeature(given.feature);
    // A ready branch (no remote) may ask again: for the merge command, or for a pull request once a remote was added.
    if (feature.state !== FEATURE_OPEN && feature.state !== CLOSED_UNMERGED && feature.state !== PR_OPEN && feature.state !== APPROVED) {
      throw new HandlerError("refused", `the feature branch ${feature.name} is ${feature.state}, so its pull request does not open again`);
    }
    const neededBy = given.needed_by?.trim();
    if (neededBy === undefined) refuseOpenTasks(store, feature);
    // An early pull request keeps the branch that needed it, in its body and in the record's event.
    const early = neededBy === undefined ? {} : { needed_by: neededBy };
    const brief = featureBriefOf(store, this.context.projectDir, feature);
    const dir = featureDir(store, this.context.projectDir, feature);
    requireTipTmbMade(store, dir, feature, brief.tip, PR_NOT_OPENED);
    // An early pull request (needed_by) merges into the base branch too, so it must hold the base as well.
    requireTipHoldsBase(store, dir, feature, brief.tip, "its pull request does not open");
    if (brief.coveredBy === null) {
      const newest = brief.reviews.at(-1);
      const why =
        newest === undefined
          ? "no reviewer has reviewed it"
          : newest.commit !== brief.tip
            ? `its newest review was at ${newest.commit}, and the branch has moved since`
            : `its newest review at the tip is a ${newest.verdict}`;
      throw new HandlerError(
        "refused",
        `the pull request of ${feature.name} opens only after the reviewer passes the branch at its tip ${brief.tip}, or the Human waives the review: ${why}. Start the reviewer with the ${reviewLine(feature.name)} line in its prompt, or ask the Human to run \`${runningName()} feature waive ${feature.name} --reason <text>\`.`,
      );
    }

    if (!hasOrigin(dir)) {
      // No remote (trustmybot/tmb#183): nothing is pushed and no pull request opens; the Human merges locally.
      store.updateFeature(actor, feature.id, { state: APPROVED }, early);
      this.moveIssuesInReview(feature);
      const localMerge = { dir, command: localMergeCommand(feature.baseBranch, feature.name), otherwise: endReadyLine("feature", feature.name) };
      return { feature: feature.name, url: null, localMerge, base: feature.baseBranch, tip: brief.tip, coveredBy: brief.coveredBy, push: "skipped: the repository has no remote named origin", markRequired: null };
    }
    const push = pushFeature(dir, feature.name, actor, replacedTip(store, feature.name));
    if (push.result !== "pushed") throw new HandlerError("refused", `the pull request of ${feature.name} needs the branch on origin, and the push did not happen: ${push.detail}`);
    // The push puts the reviewed commit on GitHub, so a mark GitHub refused before can be sent now.
    trySendPendingMarks(store, actor, dir);
    const how =
      brief.coveredBy === "review"
        ? `Reviewed by the tmb reviewer: pass at ${brief.tip}.`
        : waivedLine(brief.tip, brief.waivers.filter((waiver) => waiver.commit === brief.tip).at(-1));
    const markRequired = markRequiredOn(dir, feature.baseBranch);
    // Its pull request is open: the push of the reviewed tip is what updates it (trustmybot/tmb#168). One the
    // record holds as merged or closed takes the tip no more, so a new one opens (trustmybot/tmb#548).
    const storedState = feature.prUrl === null ? null : store.mirror.pullRequestAt(feature.prUrl)?.state;
    if (feature.state === PR_OPEN && feature.prUrl !== null && storedState !== "merged" && storedState !== "closed") {
      // The stored head follows the push, so a merge settled from the row sees the tip GitHub now holds.
      store.updateFeature(actor, feature.id, { prUrl: feature.prUrl, prHeadCommit: brief.tip }, early);
      this.moveIssuesInReview(feature);
      return { feature: feature.name, url: feature.prUrl, localMerge: null, base: feature.baseBranch, tip: brief.tip, coveredBy: brief.coveredBy, push: push.detail, markRequired, ...lacksEntry(pullRequestLacks(store, feature.prUrl)) };
    }
    const neededLine = neededBy === undefined ? "" : `Opened before the topic is done: ${neededBy} needs this code now.`;
    const body = [given.body?.trim() ?? "", neededLine, mergeStyleLine(store, feature.repo), how].filter((part) => part !== "").join("\n\n");
    // On a fork the pull request opens on the issue repository, with the head on origin (trustmybot/tmb#411).
    const target = pullRequestTargetOf(dir, issueRemoteOf(readSettings(store), feature.repo));
    let opened = this.pullRequests.open(dir, ["--base", feature.baseBranch, "--head", pullRequestHead(feature.name, target), "--title", given.title, "--body", body], target);
    let openedEarlier = false;
    if (!opened.ok) {
      // A pull request already open from the branch (an earlier feature_pr, or one the Human reopened) is the branch's: record it, open no second one.
      const existing = this.pullRequests.existing(dir, feature.name, target, feature.baseBranch);
      if (existing !== null) {
        opened = { ok: true, url: existing };
        openedEarlier = true;
      }
    }
    if (!opened.ok) throw new HandlerError("refused", `${feature.name} was pushed to origin, but its pull request did not open: ${opened.why}`);
    store.updateFeature(actor, feature.id, { state: PR_OPEN, prUrl: opened.url, prHeadCommit: brief.tip, prHeadRemote: headRemoteOf(dir, target) }, early);
    this.moveIssuesInReview(feature);
    const lacks = openedEarlier ? pullRequestLacks(store, opened.url) : openedPullRequestLacks(store, feature.repo);
    return { feature: feature.name, url: opened.url, localMerge: null, base: feature.baseBranch, tip: brief.tip, coveredBy: brief.coveredBy, push: push.detail, markRequired, ...lacksEntry(lacks) };
  }

  /** The pull request opened or the local merge was approved: the issues the feature's tasks serve are in review. */
  private moveIssuesInReview(feature: Feature): void {
    // An issue whose tasks on the branch are all abandoned has no work in this review and keeps its status.
    const served = this.store.listFeatureTasks(feature.id).filter((task) => task.state !== ABANDONED).map((task) => task.issueId);
    moveIssues(this.store, lifecycleActor(this.actor), served, "in_review", this.context.remoteIssues);
  }

  /**
   * The pr_tests gate, before a pass or a waiver of `tip` is recorded: the project's full test suite
   * runs in throwaway worktrees at the tip and at the base commit it holds (the outcomes kept for
   * either reused), and a test that fails on the tip and passed on the base, or is new, refuses the
   * record. A report tmb cannot read refuses too. Returns false when no pr_tests is set.
   */
  private async runPrTests(feature: Feature, dir: string, tip: string, base: string, refusal: TipRefusal): Promise<boolean> {
    const prTests = prTestsOf(readSettings(this.store), feature.repo);
    if (prTests === null) return false;
    const shared = sharedFoldersOf(readSettings(this.store), feature.repo);
    const runAt = async (commit: string): Promise<SuiteRun> => {
      const worktree = path.join(this.context.projectDir, PROJECT_DIR_NAME, WORKTREES_DIR, `pr-tests-${shortTaskId(newId())}`);
      const added = addDetachedWorktree(dir, worktree, commit, shared);
      if ("problem" in added) return { problem: `git could not add a worktree at ${commit}: ${added.problem}` };
      try {
        return await runTestSuite(prTests, added.projectFolder, this.context.prTestsTimeoutMs ?? PR_TESTS_TIMEOUT_MS, this.context.hostCheckVariables);
      } finally {
        removeDetachedWorktree(dir, worktree, shared);
      }
    };
    const fileExistsAtTip = (file: string): boolean => runGit(dir, ["cat-file", "-e", `${tip}:./${file}`]).ok;
    const compared = await comparePrTests(prTests, tip, base, this.store.folder, runAt, fileExistsAtTip);
    if ("problem" in compared) {
      throw new HandlerError(
        "refused",
        `${refusal.notDone}: tmb cannot compare the tests of ${feature.name}, since at ${compared.commit} ${compared.problem}\nFix the pr_tests command or report, or ask the Human to.`,
      );
    }
    if (compared.regressions.length > 0) {
      const count = compared.regressions.length;
      throw new HandlerError(
        "refused",
        `${refusal.notDone}: ${count} test${count === 1 ? "" : "s"} fail${count === 1 ? "s" : ""} on the tip ${tip} of ${feature.name} and passed on its base ${feature.baseBranch} at ${base}, or did not exist there: ${regressionsText(compared.regressions)}. The planner fixes them in a task on ${feature.name}.`,
      );
    }
    if (compared.missing.length > 0) {
      const count = compared.missing.length;
      throw new HandlerError(
        "refused",
        `${refusal.notDone}: ${count} test${count === 1 ? " is" : "s are"} missing from the tip ${tip}'s report though ${count === 1 ? "it" : "they"} passed on the base ${feature.baseBranch} at ${base} and the file still exists on the tip (a test file that crashes on load drops its tests from the report): ${regressionsText(compared.missing)}. The planner fixes them in a task on ${feature.name}; the Human can unset pr_tests to get past this gate.`,
      );
    }
    return true;
  }

  /**
   * Squash-merges the feature branch's open pull request at its head (trustmybot/tmb#570), only when
   * the project's pr_merger lets the planner merge, a pass or a waiver covers that head, every check on
   * it passed and GitHub reports it clean; then records the feature merged as the syncer would.
   * Each refusal changes nothing and runs no merge.
   */
  merge(input: unknown): FeatureMergeResult {
    const { store, actor } = this;
    const given = validateInput<{ feature: string }>("feature_merge", featureMergeSchema, input);
    requireNotFrozen(store, "feature_merge");
    const feature = this.requireFeature(given.feature);
    if (prMergerOf(readSettings(store)) !== "planner") {
      throw new HandlerError(
        "refused",
        `the project's pr_merger setting is human, so the Human merges ${feature.name}'s pull request${feature.prUrl === null ? "" : ` ${feature.prUrl}`} on GitHub and tmb records the merge once it learns of it. The planner merges with feature_merge only after the Human asks to set pr_merger to planner with settings_set. Nothing was merged.`,
      );
    }
    const dir = featureDir(store, this.context.projectDir, feature);
    if (!hasOrigin(dir)) {
      throw new HandlerError(
        "refused",
        `the repository has no remote, so ${feature.name} has no pull request to merge: the Human merges it locally in ${dir} with \`${localMergeCommand(feature.baseBranch, feature.name)}\`, the command feature_pr gives. Nothing was merged.`,
      );
    }
    if (feature.state !== PR_OPEN || feature.prUrl === null) {
      throw new HandlerError(
        "refused",
        `${feature.name} has no open pull request (it is ${feature.state}): open one with feature_pr once a pass or a waiver covers its tip, then call feature_merge. Nothing was merged.`,
      );
    }
    const url = feature.prUrl;
    const read = this.merges.status(dir, url);
    if (!read.ok) throw new HandlerError("refused", `gh could not read the pull request ${url}, so nothing was merged: ${read.why}. Check that gh is signed in (\`gh auth status\`) and call feature_merge again.`);
    const status = read.status;
    if (status.state !== "OPEN") {
      throw new HandlerError(
        "refused",
        `GitHub says the pull request ${url} is ${status.state.toLowerCase()}, not open, so nothing was merged; tmb records its end when the syncer next reads it, or open a new one with feature_pr.`,
      );
    }
    const target = pullRequestTargetOf(dir, issueRemoteOf(readSettings(store), feature.repo));
    const origin = githubRepoOf(dir);
    if (target.repo === undefined || origin === null || status.url?.toLowerCase() !== url.toLowerCase()
        || !matchesPullRequest(status, target.repo, feature.baseBranch, origin, feature.name)) {
      throw new HandlerError(
        "refused",
        `GitHub did not verify ${url} as the expected pull request from origin's ${feature.name} into ${feature.baseBranch} on the target repository. Check the pull request's repository and branches, then call feature_merge again. Nothing was merged.`,
      );
    }
    const head = status.headCommit;
    const coveredBy = coverageAt(store.listFeatureReviews(feature.id), allWaivers(store).filter((waiver) => waiver.featureId === feature.id), head);
    if (coveredBy === null) {
      throw new HandlerError(
        "refused",
        `no pass or waiver covers the head ${head} of the pull request ${url}, so nothing was merged. Have the reviewer review ${feature.name} at that commit (the ${reviewLine(feature.name)} line in its prompt), or ask the Human to run \`${runningName()} feature waive ${feature.name} --reason <text>\`, then push it with feature_pr and call feature_merge again.`,
      );
    }
    const failing = status.checks.filter((check) => check.outcome === "failing").map((check) => check.name);
    const pending = status.checks.filter((check) => check.outcome === "pending").map((check) => check.name);
    if (failing.length > 0 || pending.length > 0) {
      const said = [failing.length > 0 ? `failing: ${failing.join(", ")}` : "", pending.length > 0 ? `pending: ${pending.join(", ")}` : ""].filter((part) => part !== "").join("; ");
      throw new HandlerError(
        "refused",
        `not every check on the pull request ${url} at ${head} passed (${said}), so nothing was merged. ${failing.length > 0 ? `Fix each failing check through a task on ${feature.name}, have the new tip reviewed, push it with feature_pr, ` : "Wait for the pending checks to finish, "}then call feature_merge again.`,
      );
    }
    if (status.mergeable !== "MERGEABLE" || status.mergeStateStatus !== "CLEAN") {
      throw new HandlerError(
        "refused",
        `GitHub does not report the pull request ${url} clean (mergeable ${status.mergeable}, merge state ${status.mergeStateStatus}), so nothing was merged. Settle what GitHub names: bring the base into the branch with feature_update for BEHIND or DIRTY, a required review or rule for BLOCKED, or wait while it is UNKNOWN; then call feature_merge again.`,
      );
    }
    const merged = this.merges.squash(dir, url, head);
    if (!merged.ok) throw new HandlerError("refused", `gh did not merge the pull request ${url} at ${head}, and nothing was recorded: ${merged.why}`);
    // The merge is recorded as a merge the syncer learns of is: the feature moves to merged and its held tasks close.
    const previouslyDone = new Set(store.listFeatureTasks(feature.id).filter((task) => task.state === "done").map((task) => task.id));
    settleFeatureByPullRequest(store, actor, feature.id, url, "merged", null, { merged_with: "feature_merge", head }, head);
    const state = store.getFeature(feature.id)?.state ?? MERGED;
    if (state === MERGED || state === FEATURE_OPEN) {
      void closeIssuesIfDone(store, lifecycleActor(actor), store.listFeatureTasks(feature.id).filter((task) => state === MERGED || (task.state === "done" && !previouslyDone.has(task.id))).map((task) => task.issueId), this.context.remoteIssues);
    }
    return { feature: feature.name, url, base: feature.baseBranch, head, coveredBy, state };
  }

  private requireFeature(name: string): Feature {
    const feature = this.store.findFeature(name);
    if (!feature) {
      const names = this.store.listFeatures().map((each) => each.name);
      throw new HandlerError("not_found", `no feature branch ${name} in the record${names.length === 0 ? "" : `; it holds ${names.join(", ")}`}`);
    }
    return feature;
  }

  /** A feature branch that takes work: open, or with its pull request open, where fix tasks land (trustmybot/tmb#168). */
  private requireOpenFeature(name: string, doing: string): Feature {
    const feature = this.requireFeature(name);
    if (feature.state !== FEATURE_OPEN && feature.state !== PR_OPEN && feature.state !== APPROVED) throw new HandlerError("refused", `the feature branch ${name} is ${feature.state}, so ${doing}`);
    return feature;
  }
}

/**
 * Refuses the pull request of `feature` while a task on it is not done or abandoned: the pull request
 * opens when the topic is done, unless another branch needs the code now (needed_by).
 */
function refuseOpenTasks(store: Store, feature: Feature): void {
  const open = store.listFeatureTasks(feature.id).filter((task) => task.state !== DONE && task.state !== ABANDONED);
  if (open.length === 0) return;
  throw new HandlerError(
    "refused",
    `${open.length} task(s) on ${feature.name} are not done yet (${open.map((task) => task.id).join(", ")}); a pull request opens when the topic is done. If another branch needs this code now, pass needed_by with its name`,
  );
}

/** The Human's waiver of a tip tmb did not make: the planner settles the commit first. */
const WAIVER_NOT_RECORDED: TipRefusal = {
  notDone: "the waiver was not recorded",
  remedy: "The planner settles the commit, through a task or by putting the branch back at the tip tmb made, then the Human waives the review again",
};

/** The reviewer's pass, as the suite's gate refuses it. */
const PASS_NOT_RECORDED: TipRefusal = { notDone: "the pass was not recorded", remedy: VERDICT_NOT_RECORDED.remedy };

/** The pull request of a tip tmb did not make. */
const PR_NOT_OPENED: TipRefusal = {
  notDone: "its pull request does not open",
  remedy: "The planner settles the commit, through a task or by putting the branch back at the tip tmb made, then has the branch reviewed or waived again",
};

/**
 * Refuses a review of `feature` while a task on it is not done or abandoned: the reviewer reads the
 * whole branch once, when its work is done, never mid-way.
 */
function refuseReviewWithOpenTasks(store: Store, feature: Feature): void {
  const open = store.listFeatureTasks(feature.id).filter((task) => task.state !== DONE && task.state !== ABANDONED);
  if (open.length === 0) return;
  throw new HandlerError(
    "refused",
    `${open.length} task(s) on ${feature.name} are not done or abandoned (${open.map((task) => `${task.id} ${task.state}`).join(", ")}), so the verdict was not recorded: the branch is reviewed once its work is done, never mid-way. The planner closes or abandons each one, then starts the reviewer again`,
  );
}

/**
 * Refuses a reviewer acting in a session that ran one of the branch's tasks: a worker run in it, or the
 * task made in it. A reviewer whose session is unknown is not refused. Nor is one in a planner's session:
 * on a host whose subagents share their planner's session, the record cannot tell
 * the reviewer subagent from the worker subagents there, and their runs are each a run of their own.
 */
function refuseReviewerWhoWrote(store: Store, actor: Actor, feature: Feature): void {
  const session = actor.kind === "agent" ? actor.session : undefined;
  if (session === undefined) return;
  if (store.getSession(session)?.role === PLANNER_ROLE) return;
  const wrote = store
    .listFeatureTasks(feature.id)
    .filter((task) => task.state !== ABANDONED)
    .filter(
      (task) =>
        store.sessionOfTask(task.id)?.id === session ||
        store.listTaskRuns(task.id).some((run) => run.role !== "reviewer" && run.createdBy.kind === "agent" && run.createdBy.session === session),
    );
  if (wrote.length === 0) return;
  throw new HandlerError(
    "refused",
    `the reviewer acts in the session that wrote ${wrote.map((task) => task.id).join(", ")} on ${feature.name}, and a branch is reviewed by an agent that wrote none of its tasks, so the verdict was not recorded. The planner starts the reviewer in another session with the ${reviewLine(feature.name)} line in its prompt`,
  );
}

// The role of a session whose subagents share it; see refuseReviewerWhoWrote.
const PLANNER_ROLE = "planner";

/** Each merge style as 3_WORKFLOW.md names it. */
const MERGE_STYLE_NAMES: Readonly<Record<"squash" | "merge" | "rebase", string>> = { squash: "squash", merge: "merge commit", rebase: "rebase" };

/**
 * The pull request body's line naming how to merge it, from the merge style of the preset work in
 * `repo` follows: the Human merges, so the body says how (3_WORKFLOW.md, "Branching strategies").
 * Empty while no preset is chosen.
 */
export function mergeStyleLine(store: Store, repo: string | null): string {
  const preset = presetOf(readSettings(store), repo);
  return preset === null ? "" : `Merge with: ${MERGE_STYLE_NAMES[preset.mergeStyle]} (${preset.name}).`;
}

// The operations as the operation table and the command line call them.
export const featureBrief = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeatureBrief => new FeatureReviewService(store, actor, context).brief(input);

/** feature_brief as its tool runs it: the reviewer is refused a branch of a repo whose code graph cannot be built. */
export async function featureBriefOnGraph(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<FeatureBrief> {
  const { feature } = validateInput<{ feature: string }>("feature_brief", featureBriefSchema, input);
  const found = store.findFeature(feature);
  // An ended branch takes no review, and an unknown one is refused by the brief itself.
  const fault = found === null || !takesReview(found) ? null : await graphFault(context.projectDir, store, repoOfRow(store, context.projectDir, found));
  if (fault !== null && actor.kind === "agent" && actor.role === "reviewer") throw fault;
  return new FeatureReviewService(store, actor, context).brief(input, fault?.message);
}
export const reviewRecord = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<ReviewRecordResult> => new FeatureReviewService(store, actor, context).record(input);
export const featureWaive = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<WaiveResult> => new FeatureReviewService(store, actor, context).waive(input);
export const featurePr = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<FeaturePrResult> => new FeatureReviewService(store, actor, context).pr(input);
export const featureMerge = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeatureMergeResult => new FeatureReviewService(store, actor, context).merge(input);
