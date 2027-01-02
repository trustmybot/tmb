// The review of a whole feature branch. The reviewer judges the branch at its tip
// and records a pass or a fail on that exact commit; the Human may waive the review instead, also
// on that commit. Only then may its one pull request into the base branch open, or, with no remote,
// the Human merge it locally. The push gate reads the same coverage, so a commit no pass or waiver covers
// never reaches the base branch by a push either.
import { existsSync } from "node:fs";
import path from "node:path";
import { newId, PROJECT_DIR_NAME, runningName } from "../../platform/index.ts";
import { runGit } from "../../platform/index.ts";
import { acceptedPrTestFile, acceptedPrTestResult, type CleanResult, comparePrTests, dropPrTestRefusal, type HeldPlace, keepAcceptedPrTestResult, keepPrTestRefusal, keptCleanResult, machineTestPlaces, PR_TESTS_TIMEOUT_MS, type PrTestRefusal, type PrTestRunContext, prTestRunContexts, refusedPrTestFile, regressionsText, runTestSuite, type SuiteRun, takeTestPlace, waitingForPlace } from "../../gates/index.ts";
import { endHostReviewerRun, ensureHostReviewerRun, FINISHED, isReviewerHost, openRunsOf, verdictRunOf } from "../../team/index.ts";
import type { Actor, Feature, Panel, Store } from "../../record/index.ts";
import { ABANDONED, APPROVED, DONE, endReadyLine, FEATURE_OPEN, localMergeCommand, type OperationContext, PR_OPEN, type LocalMerge, PANEL_REVIEW, type AskedReview } from "./common.ts";
import { lifecycleActor } from "./issue-close.ts";
import { HandlerError } from "../errors.ts";
import { BranchReading, featureDir, pathsAt } from "./feature-branches.ts";
import { addDetachedWorktree, type DetachedWorktree, removeDetachedWorktree } from "./detached-worktree.ts";
import { shortTaskId, WORKTREES_DIR } from "./task-brief.ts";
import { hasOrigin } from "./fold.ts";
import { markReviewed } from "./marks.ts";
import { ReviewBaseRule } from "./review-base.ts";
import { nameSpawn, saveSpawnAlias, spawnNameHelp } from "./spawn-name.ts";
import { checksOf, docReviewOf, docsOnlyAt, featureBriefOf, heldBaseOf, holdsOwnCommit, mergeBaseOf, openReviewWorktree, reviewPicksOf, reviewRangeOf, refuseReviewWithOpenTasks, takesReview, removeReviewWorktree, reviewLine, reviewWorktreePath } from "./review-brief.ts";
import { opensReviews, ordinaryItemsOf, panelChangeOf, panelItemsOf, type PanelRequest, type PanelState, panelNote, panelRoleOf, panelRunOf, panelStartsOf, panelStateOf, panelStatusOf, partOf, refuseHandedInSince, requireRuling, rulingItemsOf, rulingOpen } from "./panel-review.ts";
import { briefListOf, checklistFindings, judgedRangeOf, numbered, reasonsOf, wholeRangeOf } from "./review-checklist.ts";
import { commitsBefore, LOWEST_REVIEW, type ReviewSuite, reviewTestsAt, stricterReview, suitesOfReview } from "./review-tests.ts";
import { reviewTookOf } from "./review-took.ts";
import { briefQuestion } from "./questions.ts";
import { openEditsEntry } from "./remote-edits.ts";
import { hostStartOf } from "./start-on.ts";
import { refreshLocalMerges } from "./pull-request-state.ts";
import { featureReviewFolder, requireTipTmbMade, requireUntouchedReview, type TipRefusal, VERDICT_NOT_RECORDED } from "./review-tree.ts";
import {
  type BriefList,
  type FeatureBrief,
  featureBriefSchema,
  featureWaiveSchema,
  type Finding,
  type PanelPart,
  type ReviewRecordInput,
  type ReviewRecordResult,
  type ReviewTests,
  reviewRecordSchema,
  summaryOf,
  type WaiveResult,
  type WaitingTests,
} from "./review-inputs.ts";
import { moveIssues } from "./issue-status.ts";
import { validateInput } from "../input.ts";
import { graphFault, readSettings, repoOfRow, sharedFoldersOf, type TestSuite } from "../../workspace/index.ts";
import { PANEL_REPORT, panelAt, PLANNER_ROLE } from "../../record/index.ts";

/** What `write` returns, or null when it fails. For the times of a test run and the reason it refused alone: a record that is locked, or a file that cannot be written, must not cost the run or its refusal. */
function writtenOrNull<T>(write: () => T): T | null {
  try {
    return write();
  } catch {
    return null;
  }
}

type FeatureBriefRequest = { feature: string; from?: number; spawn_alias?: string } & PanelRequest;

/** The review of a whole feature branch for one caller: its brief, the verdict and the Human's waiver. */
export class FeatureReviewService {
  private readonly baseRule: ReviewBaseRule;
  private readonly acceptedTests = new Map<string, CleanResult>();

  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly context: OperationContext,
  ) {
    this.baseRule = new ReviewBaseRule(store, context.githubApi);
  }

  /** What git says of the branch from here on, for one call to pass on. */
  readingOf(feature: Feature): BranchReading {
    return new BranchReading(this.store, featureDir(this.store, this.context.projectDir, feature), feature);
  }

  /**
   * Keeps the standard or deep review that the planner's or the user's call asks for as the branch's, in place of the one
   * before. It comes before the review's tests and the checks they wait for, so a refused opening leaves it, and no
   * later brief or pass goes by less. A call that asks wrongly, or on a branch that takes no review, keeps nothing.
   */
  keepOpened(input: unknown, given?: BranchReading): void {
    const { store, actor } = this;
    const { feature: name, ...asked } = validateInput<FeatureBriefRequest>("feature_brief", featureBriefSchema, input);
    const feature = this.requireFeature(name);
    const { review } = asked;
    if (review === undefined || review === PANEL_REVIEW || !opensReviews(actor) || !takesReview(feature)) return;
    const reading = given ?? this.readingOf(feature);
    panelChangeOf(store, this.baseRule, this.context.projectDir, actor, feature, reading.tip(), asked, undefined, reading);
    if (review !== feature.openedReview) store.updateFeature(actor, feature.id, { openedReview: review });
  }

  /**
   * Runs the review's tests when the call opens a review, which only the planner's or the user's with a `review` does,
   * and one of its suites has no clean result at the tip yet. The suites are those of the stricter of the review asked for
   * and the branch's own (reviewPicksOf). The call's checks are made before the suites run and again after them. Refuses when a test
   * regressed, so brief(), which reads the results, hands out no start. Returns whether the tests ran.
   */
  async openReview(input: unknown, given?: BranchReading): Promise<boolean> {
    const { store, actor } = this;
    const { projectDir } = this.context;
    const { feature: name, ...asked } = validateInput<FeatureBriefRequest>("feature_brief", featureBriefSchema, input);
    const named = this.requireFeature(name);
    const { review } = asked;
    // A branch that takes no review is the brief's to show, or to refuse a panel on.
    if (review === undefined || !opensReviews(actor) || !takesReview(named)) return false;
    const read = (reading: BranchReading) => {
      const feature = this.requireOpenFeature(name, `it takes no review, so ${REVIEW_NOT_OPENED.notDone}`);
      const dir = featureDir(store, projectDir, feature);
      const tip = reading.tip();
      const ends = panelChangeOf(store, this.baseRule, projectDir, actor, feature, tip, asked, undefined, reading) === null;
      // A panel the call ends has no say in the review it opens.
      return { feature: ends ? { ...feature, panel: null } : feature, dir, tip };
    };
    const checked = (reading: BranchReading) => {
      const { feature, dir, tip } = read(reading);
      // A panel goes on at its own commit, against the base it opened against, wherever the base went since.
      if (review === PANEL_REVIEW && panelAt(feature, tip) !== null) return { feature, dir, tip, base: heldBaseOf(feature, reading, REVIEW_NOT_OPENED.notDone) };
      refuseReviewWithOpenTasks(store, feature, REVIEW_NOT_OPENED.notDone, "opens the review again");
      requireTipTmbMade(store, dir, feature, tip, REVIEW_NOT_OPENED, reading);
      return { feature, dir, tip, base: this.baseRule.require(dir, feature, tip, REVIEW_NOT_OPENED.notDone, reading) };
    };
    const reading = given ?? this.readingOf(named);
    const now = read(reading);
    const strategy = stricterReview(review, reviewPicksOf(store, now.feature).value);
    const base = mergeBaseOf(store, now.dir, now.feature, now.tip, reading);
    const suites = suitesOfReview(store, now.dir, now.feature, strategy, now.tip, reading);
    const contexts = this.prTestContexts(now.feature, now.dir, suites, [now.tip, base]);
    const verified: CleanResult[] = [];
    for (const [index, suite] of suites.entries()) {
      const firstContext = contexts[index]!;
      const clean = firstContext.reuse ? keptCleanResult(suite, now.tip, base, store.folder, reading.isInTip, firstContext.scope) : null;
      if (clean === null) break;
      verified.push(clean);
    }
    if (verified.length === suites.length) {
      for (const [index, result] of verified.entries()) this.acceptSuite(suites[index]!, now.feature, now.tip, base, result);
      return false;
    }
    const before = checked(reading);
    const unchangedBase = before.base === base;
    if (unchangedBase) {
      for (const [index, result] of verified.entries()) this.acceptSuite(suites[index]!, before.feature, before.tip, base, result);
    }
    await this.runPrTests(suites.slice(unchangedBase ? verified.length : 0), before.feature, before.dir, before.tip, before.base, REVIEW_NOT_OPENED, unchangedBase ? contexts[verified.length] : undefined);
    // Read again on purpose: the tip or the base can have moved while the tests ran.
    const after = checked(this.readingOf(named));
    if (after.tip !== before.tip || after.base !== before.base) {
      const what = after.tip !== before.tip ? tipMoved(before.feature, before.tip, after.tip) : baseMoved(before.feature, before.base, after.base);
      throw new HandlerError("refused", `${what} while its tests ran, so ${REVIEW_NOT_OPENED.notDone}. The planner opens the review again`);
    }
    return true;
  }

  /**
   * Reads the brief, and runs no test: openReview does, before. `blockedBy` is the refusal of a repo whose code
   * graph cannot be built: the brief shows the branch with it and hands out no review.
   */
  brief(input: unknown, blockedBy?: string, given?: BranchReading): FeatureBrief {
    const { store, actor } = this;
    const { feature, ...asked } = validateInput<FeatureBriefRequest>("feature_brief", featureBriefSchema, input);
    const recorded = this.requireFeature(feature);
    const featureRepo = featureDir(store, this.context.projectDir, recorded);
    const reading = given ?? this.readingOf(recorded);
    const change = panelChangeOf(store, this.baseRule, this.context.projectDir, actor, recorded, reading.tip(), asked, blockedBy ?? (takesReview(recorded) ? undefined : `it is ${recorded.state}, so it takes no review`), reading);
    // The brief goes by the panel as this call leaves it, whose base is its own.
    const named = change === undefined ? recorded : { ...recorded, panel: change };
    // The hosts of a panel review do not see each other's work, so a reviewer sees its own host's question alone.
    const asker = actor.kind === "agent" && actor.role === "reviewer" ? actor.host : undefined;
    const facts = featureBriefOf(store, this.context.projectDir, named, reading, true);
    const docsOnly = docsOnlyAt(store, featureRepo, named, facts.tip, reading) ? { docsOnly: true as const, docsOnlyMeans: DOCS_ONLY_MEANS } : {};
    const issueIds = store.listFeatureTasks(named.id).filter(({ state }) => state !== ABANDONED).map(({ issueId }) => issueId);
    const lacksBase = facts.base !== null && !facts.holdsBase && takesReview(named) ? this.lacksBaseOf(featureRepo, named, facts.tip, reading) : {};
    const brief = { ...facts, ...lacksBase, ...docsOnly, ...this.tookOf(named, facts.tip, reading), ...openEditsEntry(store, issueIds), ...briefQuestion(store, { featureId: named.id }, this.context.tmbCommand, asker) };
    const opening = asked.review !== undefined && opensReviews(actor) && takesReview(named) && blockedBy === undefined;
    // A reviewer opens nothing, so what it asks for counts for no tests: its brief goes by the recorded strategy.
    const strategy = asked.review !== undefined && opensReviews(actor) ? stricterReview(asked.review, brief.review.value) : brief.review.value;
    const testsOf = (value: AskedReview) => reviewTestsAt(store, featureRepo, named, value, brief.tip, brief.mergeBase, reading, (file, suite) =>
      opening && stricterReview(suite.strategy, strategy) === strategy ? this.acceptedTests.get(file) ?? null : acceptedPrTestResult(file), this.waitingTestsOf(named));
    const reviewTests = opening ? testsOf(strategy) : undefined;
    if (reviewTests?.open === false) {
      throw new HandlerError("refused", `the tests of ${named.name} have no clean result at ${brief.tip}, so ${REVIEW_NOT_OPENED.notDone}. The planner opens the review again`);
    }
    if (change !== undefined) store.updateFeature(actor, named.id, { panel: change });
    const found = change === undefined ? named : store.getFeature(named.id)!;
    // The panel ended, so its reviewers' folders have done their work; the branch's ordinary review opens its own below.
    if (recorded.panel !== null && found.panel === null) removeReviewWorktree(store, this.context.projectDir, found);
    const panel = takesReview(found) ? panelAt(found, brief.tip) : null;
    if (blockedBy !== undefined) {
      const dir = featureDir(store, this.context.projectDir, found);
      const reviewRange = reviewRangeOf(dir, store.listFeatureReviews(found.id), brief.mergeBase, brief.tip, brief.base, reading);
      return { ...brief, ...checksOf(store, found, brief.tip), blockedBy, ...(panel === null ? {} : { panel: panelStatusOf(store, this.baseRule, dir, panelStateOf(store, found, panel), undefined, reading) }), reviewRange, checklist: numbered(ordinaryItemsOf(store, dir, found, brief.tip, reading)), worktree: null, projectFolder: null };
    }
    const { open, tests } = panel === null || strategy === PANEL_REVIEW ? reviewTests ?? testsOf(strategy) : testsOf(PANEL_REVIEW);
    const hostStart = hostStartOf(store, actor, "reviewer", this.context.tmbCommand, this.context.localSession);
    const namer = this.context.spawnName;
    const candidate = { kind: "feature", id: found.id, title: found.name } as const;
    const namedLocally = (hostStart === null || (panel !== null && !readSettings(store).quota_balancer)) && namer !== undefined && takesReview(found);
    if (asked.spawn_alias !== undefined) {
      if (!namedLocally) throw new HandlerError("refused", "spawn_alias applies to a feature ready for a local reviewer launch");
      saveSpawnAlias(store, actor, namer, candidate, asked.spawn_alias);
    }
    const spawnName = namedLocally ? nameSpawn(store, namer, candidate) : undefined;
    const spawnHelp = namedLocally && spawnName === undefined && opensReviews(actor) ? { spawnNameHelp: spawnNameHelp("feature") } : {};
    if (panel !== null) return { ...this.panelBrief(found, open ? brief : unopened(brief), panel, open, tests, reading), ...spawnHelp };
    if (!open && takesReview(found)) {
      const range = reviewRangeOf(featureRepo, store.listFeatureReviews(found.id), brief.mergeBase, brief.tip, brief.base, reading);
      const readingStart = opensReviews(actor) && spawnName !== undefined ? { spawnName } : {};
      return { ...unopened(brief), ...checksOf(store, found, brief.tip), tests, ...readingStart, ...spawnHelp, reviewRange: range, reviewInstructions: "Read the diff and report your findings to the planner without recording a verdict. The planner opens the review with feature_brief and review to get the checklist and worktree.", ...NOTHING_TO_REVIEW };
    }
    // The reviewer reviews in a clean worktree at the tip, never in a folder another session edits; a later brief replaces it.
    const review = takesReview(found) ? openReviewWorktree(store, this.context.projectDir, found, brief.tip) : null;
    if (review === null) removeReviewWorktree(store, this.context.projectDir, found);
    // A reviewer host that already gave a verdict in this session reviews again in a new run.
    if (actor.kind === "agent" && actor.role === "reviewer") ensureHostReviewerRun(store, actor.host, actor.session);
    const dir = featureDir(store, this.context.projectDir, found);
    const reviewRange = reviewRangeOf(dir, store.listFeatureReviews(found.id), brief.mergeBase, brief.tip, brief.base, reading);
    const docs = docReviewOf(store, dir, reviewRange, brief.mergeBase, this.context);
    const start = hostStart !== null && review !== null ? { startOn: hostStart(brief.reviewLine, review.worktree, brief.review.value) } : spawnName === undefined ? {} : { spawnName };
    return { ...brief, ...checksOf(store, found, brief.tip), ...(takesReview(found) ? { tests } : {}), ...start, ...spawnHelp, reviewRange, ...docs, checklist: numbered(ordinaryItemsOf(store, dir, found, brief.tip, reading)), worktree: review?.worktree ?? null, projectFolder: review?.projectFolder ?? null, ...staleNote(review) };
  }

  /** The run of the branch's tests that waits for a place on this machine, as the brief shows it. */
  private waitingTestsOf(feature: Feature): WaitingTests | null {
    const waiting = writtenOrNull(() => waitingForPlace((this.context.testPlaces ?? machineTestPlaces()).folder, feature.id));
    return waiting === null ? null : { since: new Date(waiting.since).toISOString(), waitsFor: waiting.waitsFor };
  }

  /** The `took` of the branch's newest review, for the brief and for the verdict's answer. */
  private tookOf(feature: Feature, tip: string, reading?: BranchReading): Pick<FeatureBrief, "took"> {
    const isAhead = () => holdsOwnCommit(this.store, featureDir(this.store, this.context.projectDir, feature), feature, tip, reading);
    const took = reviewTookOf(this.store, feature, tip, this.context.prTestsTimeoutMs ?? PR_TESTS_TIMEOUT_MS, isAhead);
    return took === null ? {} : { took };
  }

  /** What the brief says of a tip that lacks its base's: whether a review of it holds all the same, and why. */
  private lacksBaseOf(dir: string, feature: Feature, tip: string, reading: BranchReading): Pick<FeatureBrief, "lacksBase"> {
    const standing = this.baseRule.standingOf(dir, feature, tip, reading);
    if (!standing.lacks) return {};
    const { holds: reviewHolds, why } = standing;
    return { lacksBase: { reviewHolds, why: why === "" ? `${hasOrigin(dir) ? `GitHub names no merge queue on ${feature.baseBranch}` : "the repository has no remote named origin, so no merge queue merges the branch"}, so a review takes only a tip that holds the base's` : why } };
  }

  /**
   * The brief at a tip that holds a panel, which judges the whole branch: the reviewer's own part, in its own
   * worktree, or for anyone else the panel as it stands, the starts to make and, once it is open, the ruling's checklist. While its
   * `tests` have no clean result, with `open` false, no reviewer starts or gets its part, and the ruling, which runs them, goes on.
   */
  private panelBrief(found: Feature, brief: UnopenedBrief, panel: Panel, open: boolean, tests: ReviewTests, reading: BranchReading): FeatureBrief {
    const { store, actor, context } = this;
    const dir = featureDir(store, context.projectDir, found);
    const state = panelStateOf(store, found, panel);
    const sharedFor = (judges: keyof typeof PANEL_RANGE_WHY) => {
      const reviewRange = { ...reviewRangeOf(dir, [], brief.mergeBase, brief.tip, brief.base, reading), why: PANEL_RANGE_WHY[judges] };
      return { ...brief, ...checksOf(store, found, brief.tip), tests, reviewRange, ...docReviewOf(store, dir, reviewRange, brief.mergeBase, context) };
    };
    if (actor.kind !== "agent" || actor.role !== "reviewer") {
      const starts = actor.kind === "agent" && open ? panelStartsOf(store, actor, context, state) : undefined;
      const status = panelStatusOf(store, this.baseRule, dir, state, starts, reading);
      const ruling = rulingOpen(state);
      const review = ruling ? openReviewWorktree(store, context.projectDir, found, brief.tip) : null;
      return { ...sharedFor(ruling ? "checklist" : "range"), panel: status, checklist: ruling ? numbered(rulingItemsOf(state)) : [], worktree: review?.worktree ?? null, projectFolder: review?.projectFolder ?? null, ...staleNote(review) };
    }
    const part = partOf(state, actor.host);
    // An earlier verdict names what the hosts of its panel found, so a panel reviewer's brief holds none, nor whether one covers the tip, nor how long one took.
    const waived = brief.coveredBy === "waiver";
    const apart: Partial<FeatureBrief> = { reviews: [], covered: waived, coveredBy: waived ? "waiver" : null, took: undefined };
    if (!open) return { ...sharedFor("range"), ...apart, ...NOTHING_TO_REVIEW };
    const review = openReviewWorktree(store, context.projectDir, found, brief.tip, actor.host);
    if (isReviewerHost(store, actor.host)) {
      ensureHostReviewerRun(store, actor.host, actor.session);
      // Its run names no branch until it hands its part in, so the panel would not see that this host's reviewer still runs.
      const run = panelRunOf(store, found, actor.host);
      if (run?.featureId === null) store.setRunFeature(actor, run.id, found.id);
    }
    return { ...sharedFor(part === "report" ? "range" : "checklist"), ...apart, panel: panelRoleOf(part), checklist: numbered(panelItemsOf(store, dir, state, part, actor.host, reading)), worktree: review.worktree, projectFolder: review.projectFolder, ...staleNote(review) };
  }

  async record(input: unknown): Promise<ReviewRecordResult> {
    const { store, actor } = this;
    const given = validateInput<ReviewRecordInput>("feature_review", reviewRecordSchema, input);
    // The permission table lets only the reviewer, and the planner for its ruling on a panel, record a review: both are agents.
    if (actor.kind !== "agent") {
      throw new HandlerError("refused", `only the reviewer records a review, and the planner its ruling on a panel review; the user waives one instead, with \`${runningName()} feature waive <name> --reason <text>\``);
    }
    const blocking = given.blocking ?? [];
    const notes = given.notes ?? [];
    if (given.verdict === "pass" && blocking.length > 0) throw new HandlerError("invalid_input", "a pass names no blocking finding; with one, the verdict is fail");

    // Every check of the call, made before the suite runs and again after it, since any of them can change meanwhile.
    const ruling = actor.role === PLANNER_ROLE;
    const checked = (before?: { panel: PanelState | null; base: string | null }) => {
      // The planner rules on a panel with no run of its own; only the host whose reviewer is running records a verdict: another host's open run is not this one's.
      if (!ruling && openRunsOf(store, actor.host).length === 0) {
        throw new HandlerError(
          "refused",
          `no reviewer run is open. Ask the planner to start a fresh reviewer with ${reviewLine(given.feature)} in its prompt, or read feature_brief for that branch from the configured reviewer host to open a run`,
        );
      }
      const feature = this.requireOpenFeature(given.feature, "it takes no review");
      const dir = featureDir(store, this.context.projectDir, feature);
      // A new reading at each check, on purpose: the tip or the base can have moved while the tests ran.
      const reading = this.readingOf(feature);
      const tip = reading.tip();
      const panel = panelAt(feature, tip);
      const state = panel === null ? null : panelStateOf(store, feature, panel);
      if (before?.panel != null) refuseHandedInSince(before.panel, state, PASS_NOT_RECORDED.notDone);
      if (ruling) requireRuling(state, feature.name);
      const resolved = runGit(dir, ["rev-parse", "--verify", "--quiet", `${given.commit}^{commit}`]);
      if (!resolved.ok || resolved.stdout !== tip) {
        throw new HandlerError(
          "refused",
          `the feature branch ${feature.name} is at ${tip}, not at the commit reviewed (${given.commit}); read feature_brief again and review the branch at its tip`,
        );
      }
      // At a tip that holds a panel the record says which part this reviewer has, whatever it was told.
      const part: PanelPart | null = state === null || ruling ? null : partOf(state, actor.host);
      // A report or an answer is about its own commit, so neither a task started since nor a base that moved loses it.
      if (part === null) refuseReviewWithOpenTasks(store, feature, "the verdict was not recorded", ruling ? "rules again" : "starts the reviewer again");
      // The reviewer edits nothing (trustmybot/tmb#303): its folder is clean and at the tip, and the tip is the one tmb made.
      const underReview = featureReviewFolder(dir, feature, tip);
      requireUntouchedReview(underReview.folder, underReview.tip, this.context.hostOwnFiles?.(this.context.projectDir));
      // The review worktree feature_brief handed over is where the reviewer ran: it too is clean and at the tip.
      const reviewWorktree = reviewWorktreePath(this.context.projectDir, feature, part === null ? undefined : actor.host);
      if (existsSync(reviewWorktree)) requireUntouchedReview(reviewWorktree, tip, this.context.hostOwnFiles?.(reviewWorktree));
      requireTipTmbMade(store, dir, feature, tip, undefined, reading);
      // A ruling is on the panel's own commit, against the base it opened against, wherever the base went since; the commit the suite compared with stays.
      const heldBase = (): string => before?.base ?? heldBaseOf(feature, reading, "the verdict was not recorded");
      const base = part !== null ? null : ruling ? heldBase() : this.baseRule.require(dir, feature, tip, "the verdict was not recorded", reading);
      if (!ruling) refuseReviewerWhoWrote(store, actor, feature);
      // The review names the run that wrote it: the open run naming this feature branch, else one naming nothing, which then
      // names the branch, since a branch review's start prompt may not name it (trustmybot/tmb#135, trustmybot/tmb#459).
      const run = ruling ? null : part === null ? verdictRunOf(store, actor.host, { featureId: feature.id }) : panelRunOf(store, feature, actor.host);
      if (run === undefined) {
        throw new HandlerError(
          "refused",
          `no open reviewer run of this host names the feature branch ${feature.name} or names nothing: each open one reviews another change${part === null ? "" : " or has handed in its report or answer, and each part of a panel takes a new run"}. Start the reviewer with the ${reviewLine(feature.name)} line in its prompt, so its run names the branch`,
        );
      }
      const items = state === null ? ordinaryItemsOf(store, dir, feature, tip, reading) : part === null ? rulingItemsOf(state) : panelItemsOf(store, dir, state, part, actor.host, reading);
      const range = state === null ? judgedRangeOf(store, dir, feature, tip, reading) : wholeRangeOf(store, dir, feature, tip, reading);
      // A report or an answer settles nothing, so what it left undone refuses no pass of it, as with a fail.
      const marked = checklistFindings(feature.name, part === null ? given.verdict : "fail", items, given.checklist ?? [], range, ruling);
      // A panel's finding marked as holding is one too.
      if (given.verdict === "fail" && blocking.length === 0 && !marked.some((finding) => finding.blocking)) throw new HandlerError("invalid_input", `a fail names at least one blocking finding${part === "answer" ? "; in a panel's answer a finding of another host that holds is none, so with no new fault that blocks the verdict is pass" : ""}`);
      if (state !== null && base !== null) marked.push(panelNote(state, base, reasonsOf(items, given.checklist ?? [])));
      if (part === null && docsOnlyAt(store, dir, feature, tip, reading)) marked.push({ text: DOC_REVIEW_NOTE, blocking: false });
      return { feature, dir, tip, base, run, marked, part, panel: state, reading };
    };
    let state = checked();
    // A ruling settles a panel; any other verdict is on the branch's own strategy, whose tests ran when the review was opened.
    const suitesOf = () => suitesOfReview(store, state.dir, state.feature, state.panel === null ? reviewPicksOf(store, state.feature).value : PANEL_REVIEW, state.tip, state.reading);
    const suites = suitesOf();
    if (state.base !== null && given.verdict === "pass" && (await this.runPrTests(suites, state.feature, state.dir, state.tip, state.base, PASS_NOT_RECORDED))) {
      const compared = state.base;
      state = checked(state);
      requireSameSuites(suites, suitesOf(), PASS_NOT_RECORDED);
      if (state.base !== compared) {
        throw new HandlerError("refused", `${baseMoved(state.feature, compared, state.base!)} while its tests ran, so ${PASS_NOT_RECORDED.notDone}. ${PASS_NOT_RECORDED.remedy}`);
      }
    }
    const { feature, dir, tip, run, marked, part } = state;

    const findings: Finding[] = [...blocking.map((text) => ({ text, blocking: true })), ...notes.map((text) => ({ text, blocking: false })), ...marked];
    const id = store.transaction(() => {
      const written = store.appendReview(actor, { verdict: part === null ? given.verdict : PANEL_REPORT, findings, featureId: feature.id, commitSha: tip, runId: run?.id ?? null });
      if (run !== null && run.featureId === null && run.taskId === null) store.setRunFeature(actor, run.id, feature.id);
      return written;
    });
    // A fail can leave an approved branch's tip uncovered.
    if (part === null && given.verdict === "fail") refreshLocalMerges(store, actor, this.context.projectDir);
    const review = summaryOf(store.getReview(id)!);
    if (run !== null && isReviewerHost(store, actor.host)) endHostReviewerRun(store, actor.host, FINISHED, run.id, actor.session);
    if (part !== null) {
      const problem = removeReviewWorktree(store, this.context.projectDir, feature, actor.host);
      return { review, feature: feature.name, covered: false, next: PART_NEXT[part], localMerge: null, mark: { skipped: `a panel ${part} marks no commit` }, ...(problem === null ? {} : { cleanupProblem: problem }) };
    }
    const mark = markReviewed(store, actor, dir, { featureId: feature.id }, tip, given.verdict, findings.filter((finding) => finding.blocking).length);
    // The verdict is recorded, so the review worktree has done its work.
    const cleanupProblem = removeReviewWorktree(store, this.context.projectDir, feature);
    const covered = given.verdict === "pass";
    // Only a ruling can be on a tip whose base must be merged in; a pass there says so in what it waits for.
    // Read again on purpose, as in afterCoverage: the base can have moved since the verdict was checked.
    const behind = covered || !ruling ? null : this.baseRule.behind(dir, feature, tip);
    const { localMerge, next } = covered
      ? this.afterCoverage(feature, dir, tip)
      : { localMerge: null, next: `the planner reworks each blocking finding as a task on ${feature.name}, then starts the reviewer again${behind?.moved === true ? `. The base moved: ${behind.why}` : ""}` };
    return { review, feature: feature.name, covered, next, localMerge, mark, ...this.tookOf(feature, tip), ...(cleanupProblem === null ? {} : { cleanupProblem }) };
  }

  /**
   * What a pass or a waiver at `tip` allows. In a repo with no remote no pull request opens
   * (trustmybot/tmb#183), so the branch is approved here for the Human to merge locally.
   */
  private afterCoverage(feature: Feature, dir: string, tip: string): { localMerge: LocalMerge | null; next: string } {
    const open = this.store.listFeatureTasks(feature.id).filter((task) => task.state !== DONE && task.state !== ABANDONED);
    // The verdict or waiver is already recorded, so a base that cannot be read is a reason to wait, not a refusal.
    // Read again on purpose: this approves a local merge, and the base can have moved since the review was checked.
    const waits = open.length > 0 ? `${open.length} task(s) on ${feature.name} are not done yet` : (this.baseRule.behind(dir, feature, tip)?.why ?? null);
    if (hasOrigin(dir)) {
      const next = waits === null ? `push ${feature.name} at ${tip} to origin; its pull request into ${feature.baseBranch} may then open, and one already open takes the push` : `the pull request waits: ${waits}`;
      return { localMerge: null, next };
    }
    // The freeze holds here too: approving is this repo's opening of a pull request.
    const notYet = this.store.activeFreeze() === null ? waits : "the project is frozen; once the user unfreezes it, a pass or a waiver recorded again approves it";
    if (notYet !== null) return { localMerge: null, next: `the repository has no remote, and ${feature.name} is not approved yet: ${notYet}` };
    this.store.updateFeature(this.actor, feature.id, { state: APPROVED });
    this.moveIssuesInReview(feature);
    const localMerge = { dir, command: localMergeCommand(feature.baseBranch, feature.name), otherwise: endReadyLine("feature", feature.name) };
    return { localMerge, next: `the repository has no remote, so no pull request opens: ${feature.name} is approved, for the user to merge locally as localMerge says` };
  }

  async waive(input: unknown): Promise<WaiveResult> {
    const { store, actor } = this;
    const given = validateInput<{ feature: string; reason: string }>("feature_waive", featureWaiveSchema, input);
    const checked = () => {
      const feature = this.requireOpenFeature(given.feature, "there is no review to waive");
      const dir = featureDir(store, this.context.projectDir, feature);
      // A new reading at each check, on purpose: the tip or the base can have moved while the tests ran.
      const reading = this.readingOf(feature);
      const commit = reading.tip();
      requireTipTmbMade(store, dir, feature, commit, WAIVER_NOT_RECORDED, reading);
      // A waived review drops what its strategy adds, so only the tests every review runs count; they may compare the tip with the base it holds.
      const suites = suitesOfReview(store, dir, feature, LOWEST_REVIEW, commit, reading);
      const base = suites.length === 0 ? null : this.baseRule.require(dir, feature, commit, WAIVER_NOT_RECORDED.notDone, reading);
      const open = store.listFeatureTasks(feature.id).filter((task) => task.state !== DONE && task.state !== ABANDONED).map((task) => task.id);
      return { feature, dir, commit, suites, base, open };
    };
    const before = checked();
    const { feature, dir, commit } = before;
    if (before.base !== null && (await this.runPrTests(before.suites, feature, dir, commit, before.base, WAIVER_NOT_RECORDED))) {
      const after = checked();
      requireSameSuites(before.suites, after.suites, WAIVER_NOT_RECORDED);
      const started = after.open.filter((id) => !before.open.includes(id));
      if (after.commit !== commit || after.base !== before.base || started.length > 0) {
        const what =
          after.commit !== commit
            ? tipMoved(feature, commit, after.commit)
            : after.base !== before.base
              ? baseMoved(feature, before.base, after.base!)
              : `task ${started.join(", ")} opened on ${feature.name}`;
        throw new HandlerError("refused", `${what} while its tests ran, so ${WAIVER_NOT_RECORDED.notDone}. ${WAIVER_NOT_RECORDED.remedy}`);
      }
    }
    const reason = given.reason.trim();
    const id = store.recordWaiver(actor, { featureId: feature.id, commitSha: commit, reason, detail: { feature: feature.name } });
    const waiver = store.getWaiver(id)!;
    const mark = markReviewed(store, actor, dir, { featureId: feature.id }, commit, "waiver", reason);
    return { id, feature: feature.name, commit, reason, by: waiver.createdBy, at: waiver.createdAt, mark, ...this.afterCoverage(feature, dir, commit) };
  }

  /** The branch was approved for a local merge: the issues the feature's tasks serve are in review. */
  private moveIssuesInReview(feature: Feature): void {
    // An issue whose tasks on the branch are all abandoned has no work in this review and keeps its status.
    const served = this.store.listFeatureTasks(feature.id).filter((task) => task.state !== ABANDONED).map((task) => task.issueId);
    moveIssues(this.store, lifecycleActor(this.actor), served, "in_review", this.context.remoteIssues);
  }

  /**
   * The pr_tests gate, before a review of `tip` opens and before a pass or a waiver of it is recorded: each of `suites`, in order,
   * runs in a throwaway worktree at the tip and, unless that run is clean on its own, in one at the base commit it holds (the
   * outcomes kept for either reused; a command that names both commits starts from the branch's last clean one), and a test that fails on the tip and passed on the base, or is new, refuses
   * the call, so no later suite runs. With a `retry`, the failed tests' files run again first, and the base's whole run is left for what that does not settle. A report tmb cannot read refuses too. Returns false when there is no suite.
   */
  private async runPrTests(suites: readonly ReviewSuite[], feature: Feature, dir: string, tip: string, base: string, refusal: TipRefusal, firstContext?: PrTestRunContext): Promise<boolean> {
    for (const [index, suite] of suites.entries()) await this.runSuite(suite, feature, dir, tip, base, refusal, index === 0 ? firstContext : undefined);
    return suites.length > 0;
  }

  private prTestContexts(feature: Feature, dir: string, suites: readonly TestSuite[], commits: readonly string[], shared: readonly string[] = sharedFoldersOf(readSettings(this.store), feature.repo)) {
    return prTestRunContexts(this.store.folder, dir, shared, this.context.prTestsTimeoutMs ?? PR_TESTS_TIMEOUT_MS, this.context.hostCheckVariables ?? [], suites, commits);
  }

  private acceptSuite(suite: ReviewSuite, feature: Feature, tip: string, base: string, result: CleanResult): void {
    const file = acceptedPrTestFile(this.store.folder, feature.id, tip, base, suite.strategy, suite);
    keepAcceptedPrTestResult(file, result);
    this.acceptedTests.set(file, result);
    writtenOrNull(() => dropPrTestRefusal(refusedPrTestFile(this.store.folder, feature.id, tip, base, suite.strategy, suite)));
  }

  /** Runs one suite at the tip, compares it with the base where that run is not clean on its own, and refuses the call when a test regressed. */
  private async runSuite(suite: ReviewSuite, feature: Feature, dir: string, tip: string, base: string, refusal: TipRefusal, checkedContext?: PrTestRunContext): Promise<void> {
    const setting = suite.strategy === LOWEST_REVIEW ? "pr_tests" : `pr_tests.${suite.strategy}`;
    // A part's own failure is named by its key; the setting's own command needs no word, as every review runs it.
    const which = suite.strategy === LOWEST_REVIEW ? "" : ` (${setting}, which a ${suite.strategy} review adds)`;
    const shared = sharedFoldersOf(readSettings(this.store), feature.repo);
    const limitMs = this.context.prTestsTimeoutMs ?? PR_TESTS_TIMEOUT_MS;
    const context = checkedContext ?? this.prTestContexts(feature, dir, [suite], [tip, base], shared)[0]!;
    if (context.reuse && checkedContext === undefined) {
      const clean = keptCleanResult(suite, tip, base, this.store.folder, pathsAt(dir, tip), context.scope);
      if (clean !== null) {
        this.acceptSuite(suite, feature, tip, base, clean);
        return;
      }
    }
    let changedBefore = false;
    /** Whether the inputs are, or were at an earlier look in this call, others than the context names. */
    const inputsChanged = () => context.reuse && (changedBefore ||= this.prTestContexts(feature, dir, [suite], [tip, base])[0]!.scope !== context.scope);
    const changed = "the test environment or shared dependencies changed during the run";
    /** One run in its place on this machine. The place comes first, so that neither the time limit nor the recorded run holds the wait. */
    const runAt = async (commit: string, named: TestSuite, onWait: (waits: boolean) => void): Promise<SuiteRun> => {
      onWait(true);
      const place = await takeTestPlace(this.context.testPlaces ?? machineTestPlaces(), { project: path.basename(this.context.projectDir), branch: feature.name, feature: feature.id, limitMs });
      try {
        onWait(false);
        return await runInPlace(commit, named, place.holds);
      } finally {
        place.release();
      }
    };
    const runInPlace = async (commit: string, named: TestSuite, onProcesses: HeldPlace["holds"]): Promise<SuiteRun> => {
      const worktree = path.join(this.context.projectDir, PROJECT_DIR_NAME, WORKTREES_DIR, `pr-tests-${shortTaskId(newId())}`);
      const added = addDetachedWorktree(dir, worktree, commit, shared);
      if ("problem" in added) return { problem: `git could not add a worktree at ${commit}: ${added.problem}` };
      try {
        const by = lifecycleActor(this.actor);
        const runId = writtenOrNull(() => this.store.startSuiteRun(by, feature.id, { strategy: suite.strategy, commit, at: commit === tip ? "tip" : "base" }));
        const ended = (problem: string | null) => {
          if (runId !== null) writtenOrNull(() => this.store.endSuiteRun(by, feature.id, runId, problem));
        };
        const ran = await runTestSuite(named, added.projectFolder, limitMs, this.context.hostCheckVariables, onProcesses).catch((error: unknown) => {
          ended(error instanceof Error ? error.message : String(error));
          throw error;
        });
        const missing = stillMissing(added, setting);
        const result = missing !== null
          ? { problem: "problem" in ran ? `${missing}. Also, ${ran.problem}` : missing }
          : !inputsChanged() ? ran : !context.allowsChange ? { problem: changed } : "problem" in ran ? ran : { ...ran, inputsChanged: true as const };
        ended("problem" in result ? result.problem : null);
        return result;
      } finally {
        removeDetachedWorktree(dir, worktree, shared);
      }
    };
    const refusedFile = refusedPrTestFile(this.store.folder, feature.id, tip, base, suite.strategy, suite);
    /** The refusal, with its reason kept for a planner whose call timed out before it read this one. */
    const refused = (why: Omit<PrTestRefusal, "at">, message: string): HandlerError => {
      writtenOrNull(() => keepPrTestRefusal(refusedFile, { at: new Date().toISOString(), ...why }));
      return new HandlerError("refused", message);
    };
    writtenOrNull(() => dropPrTestRefusal(refusedFile));
    const evidence: { clean?: CleanResult } = {};
    const compared = await comparePrTests(suite, tip, base, this.store.folder, runAt, pathsAt(dir, tip), limitMs, () => commitsBefore(dir, tip, base), pathsAt(dir, base), context, (clean) => { evidence.clean = clean; });
    if (!context.allowsChange && !("problem" in compared) && inputsChanged()) {
      throw refused({ problem: changed }, `${refusal.notDone}: ${changed}. Run the review tests again.`);
    }
    if ("problem" in compared) {
      throw refused(
        { problem: `at ${compared.commit} ${compared.problem}` },
        `${refusal.notDone}: tmb cannot compare the tests of ${feature.name}${which}, since at ${compared.commit} ${compared.problem}\nThe planner fixes it in a task on ${feature.name}, or asks the user when the ${setting} command or report is what is wrong.`,
      );
    }
    if (compared.regressions.length > 0) {
      const count = compared.regressions.length;
      throw refused(
        { failed: compared.regressions, ...(compared.missing.length > 0 && { missing: compared.missing }) },
        `${refusal.notDone}: ${count} test${count === 1 ? "" : "s"} fail${count === 1 ? "s" : ""} on the tip ${tip} of ${feature.name} and passed on its base ${feature.baseBranch} at ${base}, or did not exist there${which}: ${regressionsText(compared.regressions)}.${compared.retried ? FAILED_TWICE : ""} ${TRY_FLAKY} The planner fixes them in a task on ${feature.name}.`,
      );
    }
    if (compared.missing.length > 0) {
      const count = compared.missing.length;
      throw refused(
        { missing: compared.missing },
        `${refusal.notDone}: ${count} test${count === 1 ? " is" : "s are"} missing from the tip ${tip}'s report though ${count === 1 ? "it" : "they"} passed on the base ${feature.baseBranch} at ${base} and the file still exists on the tip (a test file that crashes on load drops its tests from the report)${which}: ${regressionsText(compared.missing)}. ${TRY_FLAKY} The planner fixes them in a task on ${feature.name}; the user can unset ${setting} to get past this gate.`,
      );
    }
    if (evidence.clean === undefined) {
      throw refused({ problem: "the tests gave no clean result" }, `${refusal.notDone}: the tests of ${feature.name}${which} have no clean result at ${tip}. Run the review tests again.`);
    }
    this.acceptSuite(suite, feature, tip, base, evidence.clean);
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

/** A brief that hands out no start line, as while the review's tests have no clean result. */
type UnopenedBrief = Omit<ReturnType<typeof featureBriefOf>, "reviewLine"> & { reviewLine?: string };
const unopened = ({ reviewLine: _, ...brief }: ReturnType<typeof featureBriefOf>): UnopenedBrief => brief;
const NOTHING_TO_REVIEW = { checklist: [], worktree: null, projectFolder: null } satisfies Partial<FeatureBrief>;

/** What the review of a branch that changes only docs is, as its brief says it. */
const DOCS_ONLY_MEANS = "This branch changes only docs, prompts, skills or images, so its review is the doc review alone, whatever review was picked: no code review, no system review and no tests.";
/** The note tmb adds to a verdict on such a branch, so the record shows which review it was. */
const DOC_REVIEW_NOTE = "This was a doc review alone: the branch changes only docs, prompts, skills or images.";

/** Why a panel's reviewRange is the whole branch, for a part that judges that range and for one that judges its checklist. */
const PANEL_RANGE_WHY = {
  range: "A panel review judges the whole branch, so this review reads from where the branch leaves its base branch to the tip.",
  checklist: "The panel's reports judged this range, from where the branch leaves its base branch to the tip. It is there to look things up in: an answer, and the planner's ruling, judge their checklist, not the range again.",
};

/** What a panel reviewer is told once its part is recorded. */
const PART_NEXT: Record<PanelPart, string> = {
  report: "your findings are recorded as this host's report to the panel review, which neither passes nor fails the branch: the planner rules once each host answered the others. Your work on it is done",
  answer: "your answer to the other hosts' findings is recorded, which neither passes nor fails the branch: the planner rules on the panel. Your work on it is done",
};

/**
 * Why a test run in `added` does not count: a shared folder withheld from it that the command did not make, so its tests
 * ran without the dependencies and fail alike on the tip and the base. Null when none is missing. The lockfiles are
 * those that differed before the command ran, since the command may change them. A folder counts in the project's folder,
 * where the command runs, or at the worktree's top, where a repo-wide install puts it.
 */
function stillMissing({ worktree, projectFolder, withheld }: DetachedWorktree, setting: string): string | null {
  const folders = (withheld?.folders ?? []).filter((folder) => ![projectFolder, worktree].some((dir) => existsSync(path.join(dir, ...folder.split("/")))));
  if (withheld === undefined || folders.length === 0) return null;
  return `${folders.join(", ")} ${folders.length === 1 ? "is" : "are"} still missing after the command ran, so its tests do not count: tmb linked no shared folder, because ${withheld.lockfiles.join(", ")} differs between the main folder and that commit; the ${setting} command must install the dependencies when the folder is missing`;
}

/** The brief's note of the shared folders left unlinked in the review worktree, when there is one. */
const staleNote = (review: { notLinkedStale?: string } | null): Pick<FeatureBrief, "notLinkedStale"> => (review?.notLinkedStale === undefined ? {} : { notLinkedStale: review.notLinkedStale });

/** What a refusal for a new failure says before who fixes it: a refused result is not kept, so an opening runs the tip's tests again. */
/** Said of the tests a refusal names when their files ran again alone. */
const FAILED_TWICE = " Each failed twice at the tip: tmb ran the failed tests' files again there, and a test skipped or not reported then, or that failed only then, counts as failed twice.";
const TRY_FLAKY = "A failure that looks flaky can be tried by opening the review again, which runs the tests at the tip again.";

/** The planner's opening of a review, as a check of the call or its tests refuse it. */
const REVIEW_NOT_OPENED: TipRefusal = {
  notDone: "the review was not opened",
  remedy: "The planner settles the commit, through a task or by putting the branch back at the tip tmb made, then opens the review again",
};

/** The Human's waiver of a tip tmb did not make: the planner settles the commit first. */
const WAIVER_NOT_RECORDED: TipRefusal = {
  notDone: "the waiver was not recorded",
  remedy: "The planner settles the commit, through a task or by putting the branch back at the tip tmb made, then the user waives the review again",
};

/** The reviewer's pass, as the suite's gate refuses it. */
const PASS_NOT_RECORDED: TipRefusal = { notDone: "the pass was not recorded", remedy: VERDICT_NOT_RECORDED.remedy };

/**
 * Refuses a reviewer acting in a session that ran one of the branch's tasks: a worker run in it, or the
 * task made in it. A reviewer whose session is unknown is not refused. Nor is one in a planner's session:
 * on a host whose subagents share their planner's session, the record cannot tell
 * the reviewer subagent from the worker subagents there, and their runs are each a run of their own.
 */
function refuseReviewerWhoWrote(store: Store, actor: Actor, feature: Feature): void {
  const session = actor.kind === "agent" ? actor.session : undefined;
  if (session === undefined) return;
  if (store.sessions.getFacts(session)?.role === PLANNER_ROLE) return;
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

/** How a refusal says the tip of `feature` moved while its tests ran. */
const tipMoved = (feature: Feature, from: string, to: string): string => `the feature branch ${feature.name} moved from ${from} to ${to}`;

/** Refuses the call when the suites it takes now are not `ran`, those it ran: the setting, or the review the planner opened, changed meanwhile. */
function requireSameSuites(ran: readonly ReviewSuite[], now: readonly ReviewSuite[], { notDone }: TipRefusal): void {
  if (!Bun.deepEquals(ran, now)) throw new HandlerError("refused", `the setting pr_tests changed, or the review the planner opened, while its tests ran, so ${notDone}. Make the call again: it runs the tests that count now`);
}

/** How a refusal says the base of `feature` moved, when the suite compared the tip with `from`. */
function baseMoved(feature: Feature, from: string, to: string): string {
  return `the base branch ${feature.baseBranch} moved from ${from} to ${to}`;
}

// The operations as the operation table and the command line call them.
export const featureBrief = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeatureBrief => {
  const service = new FeatureReviewService(store, actor, context);
  const { feature } = validateInput<FeatureBriefRequest>("feature_brief", featureBriefSchema, input);
  const found = store.findFeature(feature);
  const reading = found === null ? undefined : service.readingOf(found);
  service.keepOpened(input, reading);
  return service.brief(input, undefined, reading);
};

/** feature_brief as its tool runs it: the planner's call with a review runs the review's tests first, the reviewer is refused a branch of a repo whose code graph cannot be built, and with `from` the answer is the rest of the brief's list alone. */
export async function featureBriefOnGraph(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<FeatureBrief | BriefList> {
  const { from, ...asked } = validateInput<FeatureBriefRequest>("feature_brief", featureBriefSchema, input);
  const { feature } = asked;
  if (from !== undefined && (asked.review !== undefined || asked.approval !== undefined || asked.spawn_alias !== undefined)) throw new HandlerError("invalid_input", "from reads on in the brief's list, so it goes with feature alone");
  const found = store.findFeature(feature);
  // An ended branch takes no review, and an unknown one is refused by the brief itself.
  const graphFaultNow = async () => (found === null || !takesReview(found) ? null : await graphFault(context.projectDir, store, repoOfRow(store, context.projectDir, found)));
  let fault = await graphFaultNow();
  if (fault !== null && actor.kind === "agent" && actor.role === "reviewer") throw fault;
  const service = new FeatureReviewService(store, actor, context);
  let reading = found === null ? undefined : service.readingOf(found);
  service.keepOpened(asked, reading);
  if (fault === null && (await service.openReview(asked, reading))) {
    fault = await graphFaultNow();
    // Read again on purpose: the tests and the graph's build take minutes, and a branch can have moved meanwhile.
    reading = found === null ? undefined : service.readingOf(found);
  }
  const brief = service.brief(asked, fault?.message, reading);
  return from === undefined ? brief : briefListOf(brief, from);
}
export const reviewRecord = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<ReviewRecordResult> => new FeatureReviewService(store, actor, context).record(input);
export const featureWaive = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<WaiveResult> => new FeatureReviewService(store, actor, context).waive(input);
