// Feature branches: the planner names one for the work of a topic, the engine cuts it
// from the base branch, and each task of that work is cut from its tip and folds back into it.
import { existsSync } from "node:fs";
import { type Git, gitFailure, SYSTEM_GIT } from "../../platform/index.ts";
import { graphDbPath, listAreas, openGraphDb } from "../../graph/index.ts";
import { refreshLocalMerges, refreshPullRequestStates } from "./pull-request-state.ts";
import { closeIssuesIfDone, lifecycleActor } from "./issue-close.ts";
import { moveIssues } from "./issue-status.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { issueRemoteOf, presetOf, readSettings, reviewModeOf } from "../../workspace/index.ts";
import { type Actor, type Feature, sessionOfActor, type Store } from "../../record/index.ts";
import { ABANDONED, APPROVED, CLOSED_UNMERGED, FAILED, FEATURE_OPEN, IN_PROGRESS, IN_REVIEW, MERGED, type OperationContext, PR_OPEN, requireFirstCommit, TASK_BRANCH_PREFIX, TRUEST } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { backupPush, branchRef, isAncestor, moveFeature, type PushOutcome } from "./fold.ts";
import { validateInput } from "../input.ts";
import { namedRepoOf } from "./operations.ts";
import { featureDir, featureTip, fetchedBase, localOnlyBaseWarning, noBaseBranch } from "./feature-branches.ts";
import { removeReviewWorktree } from "./review-brief.ts";
import { type FeatureDropResult, featureDropSchema, featureListSchema, type FeatureStartResult, type FeatureSummary, featureStartSchema, type FeatureUpdateResult, featureUpdateSchema } from "./feature-inputs.ts";

function summaryOf(store: Store, feature: Feature): FeatureSummary {
  return {
    id: feature.id,
    name: feature.name,
    baseBranch: feature.baseBranch,
    baseCommit: feature.baseCommit,
    state: feature.state,
    repo: feature.repo,
    tasks: store.listFeatureTasks(feature.id).map((task) => task.id),
    abandonReason: feature.abandonReason,
    area: feature.area,
  };
}

/**
 * The area rule of feature_start in one repo (decision 01M8ZM09EFGR7EFPDXQRCV1MXR): `required` in a
 * Feature branch repo whose code graph has areas of its own; `known` names every area the graph lists.
 * A Feature branch repo with no graph, or none but the built-in tests area, starts a branch with no
 * area and a `warning`: refusing there would block every project before onboarding writes its areas.
 */
type AreaRule = { required: boolean; known: string[]; warning: string | undefined; where: string };

/** The states in which a feature branch holds its area: open, its pull request open, or approved. */
const HOLDS_AREA: ReadonlySet<string> = new Set([FEATURE_OPEN, PR_OPEN, APPROVED]);

/** What a merge of two commits gives: the merged tree, or the files left in conflict. */
type MergeTree = { kind: "tree"; tree: string } | { kind: "conflicts"; conflicts: string[] };

/** A base merge into a feature branch: its new tip, how it got there, and how to put the branch back. */
type BaseMerge = { to: string; how: FeatureUpdateResult["how"]; undo: () => void };

/** The summary with the warning, when there is one. */
function withWarning(summary: FeatureSummary, warning: string | undefined): FeatureStartResult {
  return warning === undefined ? summary : { ...summary, warning };
}

/** The warnings that exist, joined; undefined when there are none. */
function joinWarnings(...warnings: (string | undefined)[]): string | undefined {
  const present = warnings.filter((warning): warning is string => warning !== undefined);
  return present.length === 0 ? undefined : present.join("\n");
}

/** The states a feature_start on a recorded name reopens: its pull request merged, or closed without a merge. */
const REOPENED_FROM: ReadonlySet<string> = new Set([MERGED, CLOSED_UNMERGED]);

/** Feature branches for one caller: start, update, list and drop. */
export class FeatureService {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly context: OperationContext | undefined,
    private readonly git: Git = SYSTEM_GIT,
  ) {}

  start(input: unknown): FeatureStartResult {
    const { store, actor } = this;
    const { name, repo: named, area: given } = validateInput<{ name: string; repo?: string; area?: string }>("feature_start", featureStartSchema, input);
    const repo = resolveRepo(store, this.projectDir(), named);
    requireFirstCommit(repo);
    const dir = repo.dir;
    this.requireBranchName(dir, name);
    const settings = readSettings(store);
    const baseBranch = repo.baseBranch;
    if (baseBranch === null) throw new HandlerError("refused", noBaseBranch(repo.name));
    if (reviewModeOf(settings, repo.name) === TRUEST) {
      throw new HandlerError(
        "refused",
        `${repo.name === null ? "the project follows" : `the repo ${repo.name} follows`} ${presetOf(settings, repo.name)?.id ?? "a branch per task"}, which has no feature branches: each task is cut from the base branch ${baseBranch}, reviewed on its own and opened as its own pull request. Start the task with task_start.`,
      );
    }
    this.refuseSecondOpen(repo.name);
    const rule = this.areaRule(repo.name, presetOf(settings, repo.name)?.id === "feature-branch");
    const recorded = store.findFeature(name);
    if (recorded !== null) return this.reopen(recorded, repo.name, given, rule);
    const area = this.newBranchArea(given, rule);
    if (area !== null) this.refuseAreaHeld(repo.name, area, null, name);
    const ref = branchRef(name);
    if (this.git.run(dir, ["rev-parse", "--verify", "--quiet", ref]).ok) {
      throw new HandlerError("refused", `the branch ${name} already exists in git; pick another name`);
    }
    const baseCommit = fetchedBase(dir, issueRemoteOf(settings, repo.name), baseBranch, `the feature branch ${name}`);

    // The empty old value makes git refuse when the branch appeared since the check above.
    const created = this.git.run(dir, ["update-ref", "-m", `tmb: feature_start ${name} at ${baseBranch}`, ref, baseCommit, ""]);
    if (!created.ok) throw new HandlerError("refused", `git could not create the branch ${name}, so nothing was recorded: ${gitFailure(created)}`);
    let id: string;
    try {
      id = store.transaction(() => {
        this.refuseRecorded(name);
        if (area !== null) this.refuseAreaHeld(repo.name, area, null, name);
        return store.createFeature(actor, { name, baseBranch, baseCommit, repo: repo.name, area });
      });
    } catch (error) {
      this.git.run(dir, ["update-ref", "-d", ref, baseCommit]);
      throw error;
    }
    return withWarning(summaryOf(store, store.getFeature(id)!), joinWarnings(area === null ? rule.warning : undefined, localOnlyBaseWarning(dir, issueRemoteOf(settings, repo.name), baseBranch)));
  }

  /**
   * Brings the base branch into a feature branch, so its review judges a tip that holds the base and
   * a conflict shows here, before the pull request. Merges, never rebases: the branch is pushed as a
   * backup, and rewriting it would rewrite what was pushed. A conflict changes nothing and names the files.
   */
  update(input: unknown): FeatureUpdateResult {
    const { store, actor } = this;
    const given = validateInput<{ feature: string }>("feature_update", featureUpdateSchema, input);
    // A ready branch the Human already merged locally is merged, not updated (trustmybot/tmb#183).
    refreshLocalMerges(store, actor, this.projectDir());
    const feature = store.findFeature(given.feature);
    if (!feature) throw new HandlerError("not_found", `no feature branch ${given.feature} in the record; feature_list lists them`);
    if (feature.state !== FEATURE_OPEN && feature.state !== PR_OPEN && feature.state !== APPROVED) {
      throw new HandlerError("refused", `the feature branch ${feature.name} is ${feature.state}; only an open one, one whose pull request is open, or one approved for a local merge takes the base branch in`);
    }
    const dir = featureDir(store, this.projectDir(), feature);
    const from = featureTip(dir, feature);
    const base = fetchedBase(dir, issueRemoteOf(readSettings(store), feature.repo), feature.baseBranch, `into the feature branch ${feature.name}`);
    const result = (to: string, how: FeatureUpdateResult["how"], push: PushOutcome | null): FeatureUpdateResult => ({
      feature: feature.name,
      baseBranch: feature.baseBranch,
      base,
      from,
      to,
      how,
      push,
    });
    if (isAncestor(dir, base, from)) return result(from, "none", null);

    const { to, how, undo } = this.mergeBase(
      dir,
      feature,
      from,
      base,
      "feature_update",
      `Settle it in a task on ${feature.name} whose worker runs \`git merge ${base}\` in its worktree, resolves the conflicts and commits, or raise it to the Human; then call feature_update again.`,
    );
    try {
      store.transaction(() => {
        // The base commit brought in is the feature's own column; from, to and how stay in the event (trustmybot/tmb#408).
        // A ready branch's tip moved: it is open again until a pass or a waiver covers the new tip and feature_pr makes it ready.
        store.updateFeature(actor, feature.id, { baseMergedCommit: base, ...(feature.state === APPROVED ? { state: FEATURE_OPEN } : {}) }, { from, to, how });
      });
    } catch (error) {
      undo();
      throw error;
    }
    return result(to, how, backupPush(store, dir, feature.name, actor));
  }

  /**
   * Reopens the recorded feature branch `feature` for a new round on the same branch, so a lane keeps
   * one branch across pull requests: one whose pull request merged or closed without a merge takes the
   * base branch's tip in, as feature_update would, and is open again with that tip as its base commit,
   * the same row. A merged one whose tip is still its merged pull request's head holds no unmerged
   * work: it moves to the base tip instead (how moved_to_base), since after a squash merge the base
   * holds that work as a new commit and a merge would conflict wherever later base commits touched it.
   * A name in another repo, a dropped branch and one still open are refused. A conflict
   * refuses, names the files and changes nothing. The base commit moving is also what keeps the
   * previous round's end from counting again: see settleFeatureByPullRequest and refHolds. The event names
   * the old and new tips as `from` and `to`, as feature_update's does, so lastTipTmbMade counts the reopen's tip.
   */
  private reopen(feature: Feature, repo: string | null, given: string | undefined, rule: AreaRule): FeatureStartResult {
    const { store, actor } = this;
    // Names are unique in the whole record: one in another repo is that repo's branch, never reopened here.
    if (feature.repo !== repo) {
      throw new HandlerError("refused", `the record already holds a feature branch ${feature.name} in ${feature.repo === null ? "the project folder" : `the repo ${feature.repo}`}; pick another name`);
    }
    if (feature.state === ABANDONED) {
      throw new HandlerError("refused", `the feature branch ${feature.name} was abandoned${feature.abandonReason === null ? "" : ` (${feature.abandonReason})`}, and a dropped branch is not reopened; start the work on a new name`);
    }
    if (feature.state === FEATURE_OPEN || feature.state === PR_OPEN || feature.state === APPROVED) {
      throw new HandlerError("refused", `the feature branch ${feature.name} is still ${feature.state}; start its next task on it with task_start, and finish it before starting it again`);
    }
    if (!REOPENED_FROM.has(feature.state)) throw new HandlerError("refused", `the feature branch ${feature.name} is ${feature.state}; only a merged or closed one is started again`);
    const area = this.reopenedArea(feature, given, rule);
    if (area !== null) this.refuseAreaHeld(repo, area, feature.id, null);
    const dir = featureDir(store, this.projectDir(), feature);
    const from = featureTip(dir, feature);
    const base = fetchedBase(dir, issueRemoteOf(readSettings(store), feature.repo), feature.baseBranch, `the feature branch ${feature.name}`);
    const merge: BaseMerge = isAncestor(dir, base, from)
      ? { to: from, how: "none", undo: () => {} }
      : !isAncestor(dir, from, base) && feature.state === MERGED && this.mergedHead(feature) === from
        ? { to: base, how: "moved_to_base", undo: moveFeature(dir, feature.name, from, base, `tmb: feature_start ${feature.name} moved to ${feature.baseBranch} at ${base}`, true) }
        : this.mergeBase(dir, feature, from, base, "feature_start", `Merge ${base} into ${feature.name} by hand and start it again, or start the new work on another name.`);
    try {
      store.transaction(() => {
        const now = store.getFeature(feature.id);
        if (now === null || now.state !== feature.state) throw new HandlerError("refused", `the feature branch ${feature.name} moved to ${now?.state ?? "nothing"} while it was started again; call feature_start again`);
        if (area !== null) this.refuseAreaHeld(repo, area, feature.id, null);
        store.updateFeature(
          actor,
          feature.id,
          // A branch with no area takes the one it is reopened for; one with an area keeps it.
          { state: FEATURE_OPEN, baseCommit: base, baseMergedCommit: base, ...(feature.area === null && area !== null ? { area } : {}) },
          { reopened: true, reopened_from: feature.state, from, to: merge.to, how: merge.how },
        );
      });
    } catch (error) {
      merge.undo();
      throw error;
    }
    return withWarning(summaryOf(store, store.getFeature(feature.id)!), joinWarnings(area === null ? rule.warning : undefined, localOnlyBaseWarning(dir, issueRemoteOf(readSettings(store), feature.repo), feature.baseBranch)));
  }

  /** The head commit of the feature's linked pull request as the record holds it, or null when none is known. */
  private mergedHead(feature: Feature): string | null {
    if (feature.prUrl === null) return null;
    const head = this.store.mirror.pullRequestAt(feature.prUrl)?.head_commit;
    return typeof head === "string" && head !== "" ? head : null;
  }

  /**
   * Moves the feature branch at `from` onto `base`: a fast-forward when `from` is an ancestor of it,
   * else a merge commit. Merges, never rebases: the branch is pushed as a backup, and rewriting it
   * would rewrite what was pushed. A conflict refuses, names the files and changes nothing; `settle`
   * says how to go on. A checkout holding the branch moves with it (moveFeature).
   */
  private mergeBase(dir: string, feature: Feature, from: string, base: string, operation: string, settle: string): BaseMerge {
    let to = base;
    let how: FeatureUpdateResult["how"] = "fast_forward";
    if (!isAncestor(dir, from, base)) {
      const merged = this.mergeTree(dir, from, base);
      if (merged.kind === "conflicts") {
        throw new HandlerError(
          "refused",
          `bringing ${feature.baseBranch} at ${base} into the feature branch ${feature.name} conflicts in:\n${merged.conflicts.join("\n")}\n` +
            `Nothing changed: ${feature.name} stays at ${from}. ${settle}`,
        );
      }
      const message = `Merge ${feature.baseBranch} into ${feature.name}\n\ntmb: ${operation} brought ${feature.baseBranch} at ${base} into ${feature.name}.`;
      const committed = this.git.run(dir, ["commit-tree", merged.tree, "-p", from, "-p", base, "-m", message]);
      if (!committed.ok) throw new HandlerError("refused", `git could not write the merge commit, so ${feature.name} stays at ${from}: ${gitFailure(committed)}`);
      to = committed.stdout;
      how = "merged";
    }
    const undo = moveFeature(dir, feature.name, from, to, `tmb: ${operation} ${feature.name} with ${feature.baseBranch} at ${base}`);
    return { to, how, undo };
  }

  list(input: unknown): FeatureSummary[] {
    const { repo } = validateInput<{ repo?: string }>("feature_list", featureListSchema, input);
    const repoName = repo === undefined ? undefined : namedRepoOf(this.store, this.context?.projectDir, "feature_list", repo);
    // A feature whose pull request merged or closed moves on first (trustmybot/tmb#131); a read that fails changes nothing.
    if (this.context !== undefined) refreshPullRequestStates(this.store, this.actor, this.context.projectDir);
    const features = this.store.listFeatures();
    return (repoName === undefined ? features : features.filter((feature) => feature.repo === repoName)).map((feature) => summaryOf(this.store, feature));
  }

  /**
   * Ends a feature branch without a merge tmb saw, with the reason (trustmybot/tmb#214): one nobody
   * will merge, or one whose work reached the base branch in a way tmb cannot tell. Open, closed and
   * ready branches are dropped; one whose pull request is open is not, since GitHub could still merge
   * it: the Human closes the pull request first. Refused while a task on it is in progress, since its
   * worker may still be running, or in review. A failed task on it is abandoned with the branch, with
   * the same reason, so the session start stops naming it. The branch itself is kept, so nothing
   * committed is lost.
   */
  drop(input: unknown): FeatureDropResult {
    const { store, actor } = this;
    const given = validateInput<{ feature: string; reason: string }>("feature_abandon", featureDropSchema, input);
    // A pull request that merged or closed, or a local merge, is recorded first: a merged branch is not dropped.
    refreshPullRequestStates(store, actor, this.projectDir());
    store.transaction(() => {
      const feature = store.findFeature(given.feature);
      if (!feature) throw new HandlerError("not_found", `no feature branch ${given.feature} in the record; feature_list lists them`);
      if (feature.state === PR_OPEN) {
        throw new HandlerError(
          "refused",
          `the feature branch ${feature.name} has an open pull request${feature.prUrl === null ? "" : ` (${feature.prUrl})`}, which GitHub could still merge; close the pull request first, then abandon the branch once tmb records it closed`,
        );
      }
      if (feature.state !== FEATURE_OPEN && feature.state !== CLOSED_UNMERGED && feature.state !== APPROVED) {
        throw new HandlerError("refused", `the feature branch ${feature.name} is ${feature.state}; only an open one, a closed one or one approved for a local merge is abandoned`);
      }
      const busy = store.listFeatureTasks(feature.id).filter((task) => task.state === IN_PROGRESS || task.state === IN_REVIEW);
      if (busy.length > 0) {
        throw new HandlerError(
          "refused",
          `the feature branch ${feature.name} has tasks still in progress or in review (${busy.map((task) => `${task.id} ${task.state}`).join(", ")}); close or abandon them first`,
        );
      }
      const reason = given.reason.trim();
      store.updateFeature(actor, feature.id, { state: ABANDONED, abandonReason: reason });
      for (const task of store.listFeatureTasks(feature.id).filter((task) => task.state === FAILED)) {
        store.updateTask(actor, task.id, { state: ABANDONED, move: { cause: "abandoned", causeRef: null, note: reason }, abandonReason: reason });
      }
    });
    const feature = store.findFeature(given.feature)!;
    // Abandoning a failed task can leave its issue's work all finished, as task_abandon can.
    const issueIds = [...new Set(store.listFeatureTasks(feature.id).map((task) => task.issueId))];
    void closeIssuesIfDone(store, lifecycleActor(actor), issueIds, this.context?.remoteIssues);
    moveIssues(store, lifecycleActor(actor), issueIds, "backlog", this.context?.remoteIssues);
    const dir = featureDir(store, this.projectDir(), feature);
    const exists = this.git.run(dir, ["rev-parse", "--verify", "--quiet", `${branchRef(feature.name)}^{commit}`]).ok;
    const keptBranch = exists ? `the branch ${feature.name} was kept. Delete it once nothing there is needed: git branch -D ${feature.name}` : null;
    // The branch ended, so its review worktree goes; one that stays is removed at the next refresh, or by doctor.
    removeReviewWorktree(store, this.projectDir(), feature);
    return { feature: summaryOf(store, feature), keptBranch };
  }

  /** The project folder; every operation but a list needs one. */
  private projectDir(): string {
    return this.context!.projectDir;
  }

  /** Refuses a name git would not take as a branch name as written, or one in the task branches' space. */
  private requireBranchName(dir: string, name: string): void {
    const invalid = (why: string) => new HandlerError("invalid_input", `${JSON.stringify(name)} is not a feature branch name: ${why}`);
    if (name.startsWith("-")) throw invalid("it starts with -");
    // --branch would expand @{-1} to another branch's name, so the output must be the name itself.
    const checked = this.git.run(dir, ["check-ref-format", "--branch", name]);
    if (!checked.ok || checked.stdout !== name) throw invalid("git check-ref-format --branch refuses it");
    if (name === TASK_BRANCH_PREFIX.slice(0, -1) || name.startsWith(TASK_BRANCH_PREFIX)) {
      throw invalid(`tmb cuts its task branches under ${TASK_BRANCH_PREFIX}`);
    }
  }

  /**
   * Refuses a second open feature branch from one planner session in one repo: a session works one
   * topic at a time, and a branch's session is the one that created it, or that last reopened it. Only a branch in state open
   * counts: one whose pull request is open, or that is ready to merge locally, has its topic done
   * (decision 01M8TAM7V7). A call with no session is not refused.
   */
  private refuseSecondOpen(repo: string | null): void {
    const session = sessionOfActor(this.actor);
    if (session === null) return;
    const held = this.store.listFeatures().find(
      (feature) =>
        feature.repo === repo &&
        feature.state === FEATURE_OPEN &&
        sessionOfActor(this.store.history(feature.id).findLast((event) => event.type === "created" || (event.type === "updated" && event.data.reopened === true))!.actor) === session,
    );
    if (held === undefined) return;
    throw new HandlerError(
      "refused",
      `this session already has the open feature branch ${held.name} in ${repo ?? "this project"}; add the work to it as its next task, or finish it first. Separate work in parallel goes to another session`,
    );
  }

  /**
   * The area rule in the repo `repo`, from the areas its code graph lists; no graph file lists none.
   * A graph that cannot be read, such as one a newer tmb made or one that stays locked, lists none
   * too, as task_start's mainAreas reads it, and the warning names why: the start must not fail on it.
   */
  private areaRule(repo: string | null, featureBranch: boolean): AreaRule {
    const where = repo === null ? "this project" : `the repo ${repo}`;
    const file = graphDbPath(this.projectDir(), repo);
    let areas: { name: string; builtin: boolean }[] = [];
    let unreadable: string | undefined;
    if (existsSync(file)) {
      try {
        const db = openGraphDb(this.projectDir(), repo);
        try {
          areas = listAreas(db);
        } finally {
          db.close();
        }
      } catch (error) {
        unreadable = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
      }
    }
    const required = featureBranch && areas.some((area) => !area.builtin);
    const warning =
      unreadable !== undefined
        ? `tmb could not read the code graph of ${where} (${unreadable}), so this feature branch has no area and the one-open-branch-per-area rule does not hold it; once the graph can be read, a new branch names one`
        : featureBranch && !required
          ? `${where} has no code graph areas yet, so this feature branch has no area and the one-open-branch-per-area rule does not hold it; once code_graph_area_set writes the areas, a new branch names one`
          : undefined;
    return { required, known: areas.map((area) => area.name), warning, where };
  }

  /** The area a new branch is started for: the one given, checked against the graph's, or null where none is required. */
  private newBranchArea(given: string | undefined, rule: AreaRule): string | null {
    if (given !== undefined) return this.knownArea(given, rule);
    if (rule.required) throw new HandlerError("refused", `a feature branch in ${rule.where} belongs to one code graph area; give area, one of: ${rule.known.join(", ")}`);
    return null;
  }

  /**
   * The area a reopened branch holds: its own, which a given one must match, else the one given; a
   * branch with no area must be given one where areas are required, and the reopen records it.
   */
  private reopenedArea(feature: Feature, given: string | undefined, rule: AreaRule): string | null {
    if (feature.area !== null) {
      if (given !== undefined && given !== feature.area) {
        throw new HandlerError("refused", `the feature branch ${feature.name} belongs to the area ${feature.area}, and keeps it when reopened; reopen it with area ${feature.area} or none, or start the work for ${given} on another name`);
      }
      return feature.area;
    }
    if (given === undefined && rule.required) {
      throw new HandlerError("refused", `the feature branch ${feature.name} has no area, and a reopened branch in ${rule.where} takes one; give area, one of: ${rule.known.join(", ")}`);
    }
    return given === undefined ? null : this.knownArea(given, rule);
  }

  private knownArea(given: string, rule: AreaRule): string {
    if (rule.known.includes(given)) return given;
    const known = rule.known.length === 0 ? `the code graph of ${rule.where} holds no areas; start it with no area, or write the areas first with code_graph_area_set` : `the areas are: ${rule.known.join(", ")}`;
    throw new HandlerError("refused", `${JSON.stringify(given)} is not a code graph area of ${rule.where}; ${known}`);
  }

  /**
   * Refuses a branch for an area another branch holds open (decision 01M8ZJ1YXBZK9Q8H69JS426BA7),
   * naming it. A new name (`newName`) for an area whose newest branch merged or closed is refused too,
   * pointing to reopening that branch, so an area keeps one branch across pull requests.
   */
  private refuseAreaHeld(repo: string | null, area: string, except: string | null, newName: string | null): void {
    const ofArea = this.store.listFeatures().filter((feature) => feature.repo === repo && feature.area === area && feature.id !== except);
    const holder = ofArea.find((feature) => HOLDS_AREA.has(feature.state));
    if (holder !== undefined) {
      throw new HandlerError(
        "refused",
        `the area ${area} already has the feature branch ${holder.name}, ${holder.state}; one open branch per area: add the work to it as its next task, or finish it first`,
      );
    }
    const newest = ofArea.at(-1);
    if (newName !== null && newest !== undefined && REOPENED_FROM.has(newest.state)) {
      throw new HandlerError(
        "refused",
        `the area ${area} has the ${newest.state} feature branch ${newest.name}; an area keeps one branch, so reopen it with feature_start ${newest.name} instead of starting ${newName}`,
      );
    }
  }

  private refuseRecorded(name: string): void {
    if (this.store.findFeature(name)) throw new HandlerError("refused", `the record already holds a feature branch ${name}; pick another name`);
  }

  /** The files a merge of `ours` and `theirs` would leave in conflict, or the merged tree when there are none. */
  private mergeTree(dir: string, ours: string, theirs: string): MergeTree {
    const merged = this.git.run(dir, ["merge-tree", "--write-tree", "--name-only", "--no-messages", ours, theirs]);
    const lines = merged.stdout.split("\n").filter((line) => line !== "");
    // git exits 1 on a conflict, printing the tree and then each conflicted file; any other failure says why.
    if (merged.ok && lines.length > 0) return { kind: "tree", tree: lines[0]! };
    if (merged.status === 1 && lines.length > 1) return { kind: "conflicts", conflicts: [...new Set(lines.slice(1))] };
    throw new HandlerError("refused", `git could not merge ${theirs} into ${ours}: ${gitFailure(merged)}`);
  }
}

// The operations as the operation table and the command line call them.
export const featureStart = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeatureStartResult => new FeatureService(store, actor, context).start(input);
export const featureUpdate = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeatureUpdateResult => new FeatureService(store, actor, context).update(input);
export const featureList = (store: Store, actor: Actor, input: unknown, context?: OperationContext): FeatureSummary[] => new FeatureService(store, actor, context).list(input);
export const featureDrop = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeatureDropResult => new FeatureService(store, actor, context).drop(input);
