// Feature branches: the planner names one for the work of a topic, the engine cuts it
// from the base branch, and each task of that work is cut from its tip and folds back into it.
import { type Git, gitFailure, SYSTEM_GIT } from "../../platform/index.ts";
import { refreshLocalMerges, refreshPullRequestStates } from "./pull-request-state.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { presetOf, readSettings, reviewModeOf } from "../../workspace/index.ts";
import { type Actor, type Feature, sessionOfActor, type Store } from "../../record/index.ts";
import { ABANDONED, APPROVED, CLOSED_UNMERGED, FEATURE_OPEN, IN_PROGRESS, IN_REVIEW, type OperationContext, PR_OPEN, requireFirstCommit, TASK_BRANCH_PREFIX, TRUEST } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { backupPush, branchRef, isAncestor, moveFeature, type PushOutcome } from "./fold.ts";
import { validateInput } from "../input.ts";
import { featureDir, featureTip, fetchedBase, noBaseBranch } from "./feature-branches.ts";
import { type FeatureDropResult, featureDropSchema, featureListSchema, type FeatureSummary, featureStartSchema, type FeatureUpdateResult, featureUpdateSchema } from "./feature-inputs.ts";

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
  };
}

/** What a merge of two commits gives: the merged tree, or the files left in conflict. */
type MergeTree = { kind: "tree"; tree: string } | { kind: "conflicts"; conflicts: string[] };

/** Feature branches for one caller: start, update, list and drop. */
export class FeatureService {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly context: OperationContext | undefined,
    private readonly git: Git = SYSTEM_GIT,
  ) {}

  start(input: unknown): FeatureSummary {
    const { store, actor } = this;
    const { name, repo: named } = validateInput<{ name: string; repo?: string }>("feature_start", featureStartSchema, input);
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
    this.refuseRecorded(name);
    const ref = branchRef(name);
    if (this.git.run(dir, ["rev-parse", "--verify", "--quiet", ref]).ok) {
      throw new HandlerError("refused", `the branch ${name} already exists in git; pick another name`);
    }
    const baseCommit = fetchedBase(dir, baseBranch, `the feature branch ${name}`);

    // The empty old value makes git refuse when the branch appeared since the check above.
    const created = this.git.run(dir, ["update-ref", "-m", `tmb: feature_start ${name} at ${baseBranch}`, ref, baseCommit, ""]);
    if (!created.ok) throw new HandlerError("refused", `git could not create the branch ${name}, so nothing was recorded: ${gitFailure(created)}`);
    let id: string;
    try {
      id = store.transaction(() => {
        this.refuseRecorded(name);
        return store.createFeature(actor, { name, baseBranch, baseCommit, repo: repo.name });
      });
    } catch (error) {
      this.git.run(dir, ["update-ref", "-d", ref, baseCommit]);
      throw error;
    }
    return summaryOf(store, store.getFeature(id)!);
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
    const base = fetchedBase(dir, feature.baseBranch, `into the feature branch ${feature.name}`);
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

    let to = base;
    let how: FeatureUpdateResult["how"] = "fast_forward";
    if (!isAncestor(dir, from, base)) {
      const merged = this.mergeTree(dir, from, base);
      if (merged.kind === "conflicts") {
        throw new HandlerError(
          "refused",
          `bringing ${feature.baseBranch} at ${base} into the feature branch ${feature.name} conflicts in:\n${merged.conflicts.join("\n")}\n` +
            `Nothing changed: ${feature.name} stays at ${from}. Settle it in a task on ${feature.name} whose worker runs \`git merge ${base}\` in its worktree, resolves the conflicts and commits, or raise it to the Human; then call feature_update again.`,
        );
      }
      const message = `Merge ${feature.baseBranch} into ${feature.name}\n\ntmb: feature_update brought ${feature.baseBranch} at ${base} into ${feature.name}.`;
      const committed = this.git.run(dir, ["commit-tree", merged.tree, "-p", from, "-p", base, "-m", message]);
      if (!committed.ok) throw new HandlerError("refused", `git could not write the merge commit, so ${feature.name} stays at ${from}: ${gitFailure(committed)}`);
      to = committed.stdout;
      how = "merged";
    }
    const why = `tmb: feature_update ${feature.name} with ${feature.baseBranch} at ${base}`;
    const undo = moveFeature(dir, feature.name, from, to, why);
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

  list(input: unknown): FeatureSummary[] {
    validateInput("feature_list", featureListSchema, input);
    // A feature whose pull request merged or closed moves on first (trustmybot/tmb#131); a read that fails changes nothing.
    if (this.context !== undefined) refreshPullRequestStates(this.store, this.actor, this.context.projectDir);
    return this.store.listFeatures().map((feature) => summaryOf(this.store, feature));
  }

  /**
   * Ends a feature branch without a merge tmb saw, with the reason (trustmybot/tmb#214): one nobody
   * will merge, or one whose work reached the base branch in a way tmb cannot tell. Open, closed and
   * ready branches are dropped; one whose pull request is open is not, since GitHub could still merge
   * it: the Human closes the pull request first. Refused while a task on it is in progress or in review. The
   * branch itself is kept, so nothing committed is lost.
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
      store.updateFeature(actor, feature.id, { state: ABANDONED, abandonReason: given.reason.trim() });
    });
    const feature = store.findFeature(given.feature)!;
    const dir = featureDir(store, this.projectDir(), feature);
    const exists = this.git.run(dir, ["rev-parse", "--verify", "--quiet", `${branchRef(feature.name)}^{commit}`]).ok;
    const keptBranch = exists ? `the branch ${feature.name} was kept. Delete it once nothing there is needed: git branch -D ${feature.name}` : null;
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
   * topic at a time, and a branch's session is the one that created it. Only a branch in state open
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
        this.store.history(feature.id).some((event) => event.type === "created" && sessionOfActor(event.actor) === session),
    );
    if (held === undefined) return;
    throw new HandlerError(
      "refused",
      `this session already has the open feature branch ${held.name} in ${repo ?? "this project"}; add the work to it as its next task, or finish it first. Separate work in parallel goes to another session`,
    );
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
export const featureStart = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeatureSummary => new FeatureService(store, actor, context).start(input);
export const featureUpdate = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeatureUpdateResult => new FeatureService(store, actor, context).update(input);
export const featureList = (store: Store, actor: Actor, input: unknown, context?: OperationContext): FeatureSummary[] => new FeatureService(store, actor, context).list(input);
export const featureDrop = (store: Store, actor: Actor, input: unknown, context: OperationContext): FeatureDropResult => new FeatureService(store, actor, context).drop(input);
