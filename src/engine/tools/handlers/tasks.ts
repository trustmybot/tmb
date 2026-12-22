// The task flow: the engine starts a task on its own branch and worktree, cut from its feature
// branch, briefs whoever works on it, and closes it only after the checks pass on its committed
// work, folding it into the feature branch and pushing that as a backup. TaskService makes the file long.
import { existsSync } from "node:fs";
import { type Git, gitFailure, SYSTEM_GIT } from "../../platform/index.ts";
import { requireNotFrozen } from "../../gates/index.ts";
import { newId } from "../../platform/index.ts";
import { graphFault, type Repo, resolveRepo, repoOfRow, workingRepos } from "../../workspace/index.ts";
import { noBranchingStrategy, presetOf, readSettings, type ReviewMode, reviewModeOf, type Settings, sharedFoldersOf } from "../../workspace/index.ts";
import { SharedFolders, type StaleFolders, staleFoldersLine } from "../../workspace/index.ts";
import { type Actor, type Feature, OPEN as ISSUE_OPEN, type Role, type Store, type Task, type TaskMove, clip } from "../../record/index.ts";
import { ABANDONED, APPROVED, CLOSED_UNMERGED, DONE, FAILED, type FailureCause, FEATURE_OPEN, IN_PROGRESS, IN_REVIEW, type OperationContext, PR_OPEN, requireFirstCommit, TASK_BRANCH_PREFIX, TRUEST } from "./common.ts";
import { endTaskRuns, FINISHED, STOPPED } from "../../team/index.ts";
import { HandlerError } from "../errors.ts";
import { graphDbPath, mainAreasOfPaths, openGraphDb, TESTS_AREA } from "../../graph/index.ts";
import { featureForTask, featureTip, noBaseBranch } from "./feature-branches.ts";
import { backupPush, isAncestor, moveFeature, rebaseOnto } from "./fold.ts";
import { branchHoldsWork, checkoutLeftAlone, removeTaskCheckout } from "./fold-checkout-cleanup.ts";
import { validateInput } from "../input.ts";
import { namedRepoOf, resolveIssueRef } from "./operations.ts";
import { dropMainFolderSnapshot, snapshotMainFolder } from "./main-folder.ts";
import { refreshLocalMerges } from "./pull-request-state.ts";
import { closeIssuesIfDone, lifecycleActor } from "./issue-close.ts";
import { moveIssues } from "./issue-status.ts";
import { truestClose } from "./truest.ts";
import { truestBase } from "./truest-base.ts";
import { changedFilesOf, reviewGroupsOf, reviewQueueTasks } from "./review-queue.ts";
import { briefOf, featureName, normalizeSpecPath, pathsOverlap, requireTask, type SharedFile, shortTaskId, specOf, taskDir, type TaskBrief, type TaskSpec, taskWorktreePath, withSpawnNames, worktreeReady } from "./task-brief.ts";
import { type CheckRunOutcome, checkCommit, closeChecks, closeFindings, type CloseFindings, closeResult, committedHead, recordFindings, requireHeadAt, type TaskCloseResult, undoRebaseAndRethrow } from "./task-close.ts";
import { type AreaWarning, type TaskDropResult, type TaskFailResult, type TaskKind, type TaskStartCause, type TaskListState, type TaskStartResult, type TaskSummary, NEW_TASK_FIELDS, NOT_ON_REOPEN, taskBriefSchema, taskCloseSchema, taskDropSchema, taskListSchema, taskStartSchema } from "./task-inputs.ts";

export { type OperationContext, TASK_BRANCH_PREFIX } from "./common.ts";

/** The review mode a close records when the project has none set: agile is the default. */
const DEFAULT_REVIEW_MODE = "agile";
/** The feature branch states that hold their area, as feature_start counts them. */
const HOLDS_AREA: ReadonlySet<string> = new Set([FEATURE_OPEN, PR_OPEN, APPROVED]);
/** The role whose close of a task needs a reason. */
const PLANNER = "planner";

/** The title a task is listed under: the intent's first line, cut short. */
/** The repo a call names, or the only one; null when resolveRepo would refuse, which the start then does in its own words. */
function repoIfOne(store: Store, projectDir: string, named: string | undefined): Repo | null {
  try {
    return resolveRepo(store, projectDir, named);
  } catch (error) {
    if (error instanceof HandlerError) return null;
    throw error;
  }
}

/**
 * The repo a start would work in, read without writing anything; null when the input names none that
 * can be told, which the start then refuses in its own words.
 */
function repoToStartIn(store: Store, projectDir: string, input: unknown): Repo | null {
  try {
    const { reopen, feature, repo } = validateInput<TaskStartRequest>("task_start", taskStartSchema, input);
    if (reopen !== undefined) return repoOfRow(store, projectDir, requireTask(store, reopen));
    if (feature !== undefined) {
      const found = store.findFeature(feature);
      return found === null ? null : repoOfRow(store, projectDir, found);
    }
    return repoIfOne(store, projectDir, repo) ?? repoOfRow(store, projectDir, featureForTask(store, undefined, undefined));
  } catch (error) {
    if (error instanceof HandlerError) return null;
    throw error;
  }
}

function titleOf(intent: string): string {
  return clip(intent.trim().split("\n")[0]!);
}

/** task_start's input: a new task's fields, or a reopen of an existing task with its note and any spec fields that replace its own. */
type TaskStartRequest = {
  issue_id?: string;
  kind?: TaskKind;
  feature?: string;
  repo?: string;
  intent?: string;
  files?: string[];
  criteria?: string[];
  checks?: string[];
  replaces?: string;
  doc?: string;
  reopen?: string;
  note?: string;
  cause?: TaskStartCause;
  cause_ref?: string;
};
type NewTaskRequest = TaskStartRequest & { issue_id: string; kind: TaskKind; intent: string; files: string[]; criteria: string[] };

function isNewTaskRequest(request: TaskStartRequest): request is NewTaskRequest {
  return NEW_TASK_FIELDS.every((field) => request[field] !== undefined);
}

/** Refuses a reopen of a task that is not in review, failed or open, naming its state. */
function requireReopenable(task: Task): void {
  if (task.state !== IN_REVIEW && task.state !== FAILED && task.state !== IN_PROGRESS) {
    throw new HandlerError("refused", `task ${task.id} is ${task.state}; only a task in review, failed or open is reopened`);
  }
}

function explicitMove(store: Store, request: TaskStartRequest, owner: { featureId: string | null; taskId: string | null; issueId: string; repo: string | null }): TaskMove | undefined {
  const { cause, cause_ref: ref } = request;
  if (cause === undefined && ref === undefined) return undefined;
  if (cause === undefined || ref === undefined) throw new HandlerError("invalid_input", "cause and cause_ref must be given together");
  const check = cause === "failed_check" ? store.getFailedPullRequestCheck(ref) : null;
  const comment = cause === "review_comment" ? store.mirror.rowOf("comment", ref) : null;
  if (cause === "review_comment" && comment?.kind !== "comment") throw new HandlerError("invalid_input", "cause_ref must identify a pull request comment");
  const prId = cause === "failed_check" ? check?.pullRequestId : cause === "review_comment" ? comment?.pull_request_id : ref;
  const pr = typeof prId === "string" ? store.mirror.rowOf("pull_request", prId) : null;
  if (pr === null) throw new HandlerError("invalid_input", `cause_ref does not identify recorded evidence for ${cause}`);
  const opener = store.mirror.openerOf(String(pr.url));
  const otherTask = opener.taskId === null ? null : store.getTask(opener.taskId);
  const matches = owner.taskId !== null && opener.taskId === owner.taskId ? true :
    owner.featureId !== null ? opener.featureId === owner.featureId :
      owner.taskId !== null ? false :
      otherTask !== null && otherTask.issueId === owner.issueId && otherTask.repo === owner.repo;
  if (!matches) throw new HandlerError("invalid_input", "cause_ref belongs to an unrelated pull request");
  return { cause, causeRef: ref, ...(request.note === undefined ? {} : { note: request.note }) };
}

/** The task flow for one caller: start, brief, list, close and drop. */
export class TaskService {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly context: OperationContext | undefined,
    private readonly git: Git = SYSTEM_GIT,
  ) {}

  start(input: unknown): TaskStartResult {
    const { store, actor } = this;
    const projectDir = this.projectDir();
    const named = validateInput<TaskStartRequest>("task_start", taskStartSchema, input);
    const request: TaskStartRequest = named.issue_id === undefined ? named : { ...named, issue_id: resolveIssueRef(store, named.issue_id) };
    // Before the reopen branch, so a reopen is refused while frozen too (trustmybot/tmb#64).
    requireNotFrozen(store, "task_start");
    if (request.reopen !== undefined) return this.reopen(request, request.reopen);
    if (request.note !== undefined) throw new HandlerError("invalid_input", "note says why a task is reopened: pass it with reopen, or leave it out to start a new task");
    if (!isNewTaskRequest(request)) {
      const missing = NEW_TASK_FIELDS.filter((field) => request[field] === undefined);
      throw new HandlerError("invalid_input", `task_start needs ${missing.join(", ")}, or reopen naming a task to reopen`);
    }
    const spec: TaskSpec = {
      intent: request.intent,
      files: [...new Set(request.files.map(normalizeSpecPath))],
      checks: (request.checks ?? []).map((check) => check.trim()),
      criteria: request.criteria,
    };
    this.requireOpenIssue(request.issue_id);
    if (request.replaces !== undefined) this.requireDropped(request.replaces);
    if (request.doc !== undefined) this.requireCurrentDoc(request.doc);
    const settings = readSettings(store);
    // The branching strategy decides how many tokens the project uses, so no task starts until it is set.
    // In a workspace each repo follows its own strategy, or the workspace's (trustmybot/tmb#216).
    const mode = this.reviewModeFor(settings, request.repo, request.feature);
    const truest = mode.reviewMode === TRUEST;
    if (truest && request.feature !== undefined) {
      const base = resolveRepo(store, projectDir, request.repo).baseBranch ?? "base branch";
      throw new HandlerError(
        "refused",
        `${mode.repo === null ? "the project follows" : `the repo ${mode.repo} follows`} ${presetOf(settings, mode.repo)?.id ?? "a branch per task"}, which has no feature branches: each task is cut from the base branch ${base} and reaches it through its own pull request. Start the task without feature.`,
      );
    }
    // A repo with no commit refuses before anything is recorded (trustmybot/tmb#464). With several repos and
    // none named, the repo is the feature branch's, which feature_start cut from a commit.
    const target = repoIfOne(store, projectDir, request.repo);
    if (target !== null) requireFirstCommit(target);
    let feature: Feature | null = null;
    let repo;
    if (truest || mode.reviewMode === null) {
      repo = resolveRepo(store, projectDir, request.repo);
    } else {
      // The repo named, when it is registered, narrows which open feature branch is meant.
      const named = request.repo === undefined ? undefined : resolveRepo(store, projectDir, request.repo).name ?? undefined;
      // A ready branch the Human already merged locally is merged, and takes no task (trustmybot/tmb#183).
      refreshLocalMerges(store, actor, projectDir);
      feature = featureForTask(store, request.feature, named);
      repo = repoOfRow(store, projectDir, feature);
      if (named !== undefined && feature.repo !== named) {
        throw new HandlerError("refused", `the feature branch ${feature.name} is in the repo ${feature.repo ?? "(the project folder)"}, not ${named}; a task works in its feature branch's repo`);
      }
    }
    const move = explicitMove(store, request, { featureId: feature?.id ?? null, taskId: null, issueId: request.issue_id, repo: repo.name });
    const baseBranch = repo.baseBranch;
    if (baseBranch === null) throw new HandlerError("refused", noBaseBranch(repo.name));
    if (mode.reviewMode === null) throw new HandlerError("refused", noBranchingStrategy());
    const dir = repo.dir;

    const id = newId();
    const branch = `${TASK_BRANCH_PREFIX}${shortTaskId(id)}`;
    const worktree = taskWorktreePath(projectDir, id);
    const baseCommit = feature === null ? truestBase(dir, baseBranch, `task ${id}`) : featureTip(dir, feature);
    this.addWorktree(dir, branch, worktree, baseCommit);
    // The worktree is handed over ready: the repo's dependency folders are linked from its main folder.
    const { missing: notLinked, stale } = new SharedFolders(this.git).link(dir, worktree, sharedFoldersOf(settings, repo.name));
    const mainSnapshot = snapshotMainFolder(dir, id);
    let shared: SharedFile[] = [];
    try {
      store.transaction(() => {
        this.requireOpenIssue(request.issue_id);
        if (request.replaces !== undefined) this.requireDropped(request.replaces);
        shared = this.sharedFiles(spec.files, repo.name);
        // Rework on a branch whose pull request closed reopens it, so review and a new pull request run as before (trustmybot/tmb#152).
        // So does a fix task on a branch ready for a local merge: its tip will move, so it is not ready until covered again (trustmybot/tmb#183).
        if (feature !== null && (feature.state === CLOSED_UNMERGED || feature.state === APPROVED)) store.updateFeature(actor, feature.id, { state: FEATURE_OPEN });
        store.appendTask(actor, {
          id,
          ...(move === undefined ? {} : { move }),
          issueId: request.issue_id,
          title: titleOf(spec.intent),
          spec: JSON.stringify(spec),
          state: IN_PROGRESS,
          branch,
          worktree,
          baseCommit,
          featureId: feature?.id ?? null,
          kind: request.kind,
          mainSnapshot,
          repo: repo.name,
          replaces: request.replaces ?? null,
          docId: request.doc ?? null,
        });
        // A task keeps the mode of its start, so a mode change cannot strand it halfway.
        store.updateTask(actor, id, { reviewMode: truest ? TRUEST : DEFAULT_REVIEW_MODE });
      });
    } catch (error) {
      this.removeWorktree(dir, branch, worktree);
      dropMainFolderSnapshot(dir, id);
      throw error;
    }
    moveIssues(store, lifecycleActor(actor), [request.issue_id], "in_progress", this.context?.remoteIssues);
    const warnings = this.areaWarnings(spec.files, repo.name, feature?.id ?? null);
    return { id, branch, worktree, brief: withSpawnNames(briefOf(store, requireTask(store, id), projectDir), this.context?.spawnName), sharedFiles: shared, ...(notLinked.length === 0 ? {} : { notLinked }), ...(stale === null ? {} : { notLinkedStale: staleFoldersLine(stale) }), ...warnings };
  }

  /**
   * Reopens a task in review, failed or open on its own branch (trustmybot/tmb#458, trustmybot/tmb#438): it moves to
   * open with its cause and the note, or stays open with the reopen still recorded. Spec fields given
   * replace the old ones, which stay in the task's events. A missing worktree is added again from the task's branch.
   */
  private reopen(request: TaskStartRequest, id: string): TaskStartResult {
    const { store, actor } = this;
    const projectDir = this.projectDir();
    const notTaken = NOT_ON_REOPEN.filter((field) => request[field] !== undefined);
    if (notTaken.length > 0) throw new HandlerError("invalid_input", `a reopen keeps the task's own ${notTaken.join(", ")}: leave ${notTaken.length === 1 ? "it" : "them"} out`);
    const note = request.note?.trim() ?? "";
    if (note === "") throw new HandlerError("invalid_input", `a reopen needs note: say why you reopen task ${id}`);
    const task = requireTask(store, id);
    requireReopenable(task);
    if (task.branch === null) throw new HandlerError("refused", `task ${id} has no branch in the record, so there is nothing to reopen it on; abandon it and start a new task`);
    const move = explicitMove(store, request, { featureId: task.reviewMode === TRUEST ? null : task.featureId, taskId: task.id, issueId: task.issueId, repo: task.repo });
    const branch = task.branch;
    const old = specOf(task);
    const spec: TaskSpec = {
      intent: request.intent ?? old.intent,
      files: request.files === undefined ? old.files : [...new Set(request.files.map(normalizeSpecPath))],
      checks: request.checks === undefined ? old.checks : request.checks.map((check) => check.trim()),
      criteria: request.criteria ?? old.criteria,
    };
    const amended = request.intent !== undefined || request.files !== undefined || request.checks !== undefined || request.criteria !== undefined;
    const dir = taskDir(store, projectDir, task);
    const worktree = task.worktree ?? taskWorktreePath(projectDir, id);
    const readded = !existsSync(worktree);
    let notLinked: string[] = [];
    let stale: StaleFolders | null = null;
    if (readded) {
      if (!this.git.run(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).ok) {
        throw new HandlerError("refused", `task ${id}'s worktree ${worktree} and its branch ${branch} are both gone, so it cannot be reopened; abandon it and start a new task`);
      }
      // A worktree deleted by hand stays registered in git until pruned, which would block adding it again.
      this.git.run(dir, ["worktree", "prune"]);
      const added = this.git.run(dir, ["worktree", "add", worktree, branch]);
      if (!added.ok) throw new HandlerError("refused", `git could not add task ${id}'s worktree ${worktree} again from its branch ${branch}, so it stays ${task.state}: ${gitFailure(added)}`);
      ({ missing: notLinked, stale } = new SharedFolders(this.git).link(dir, worktree, sharedFoldersOf(readSettings(store), task.repo)));
    }
    let shared: SharedFile[] = [];
    try {
      store.transaction(() => {
        requireReopenable(requireTask(store, id));
        shared = this.sharedFiles(spec.files, task.repo).filter((file) => file.task !== id);
        // An open task on a feature branch whose pull request closed, or that waits for a local merge, reopens it, as a new task does (trustmybot/tmb#152, trustmybot/tmb#183).
        const feature = task.featureId === null ? null : store.getFeature(task.featureId);
        if (feature !== null && (feature.state === CLOSED_UNMERGED || feature.state === APPROVED)) store.updateFeature(actor, feature.id, { state: FEATURE_OPEN });
        store.updateTask(actor, id, {
          state: IN_PROGRESS,
          move: { ...(move ?? { cause: "reopened" as const, causeRef: id }), note },
          ...(amended ? { spec: JSON.stringify(spec), title: titleOf(spec.intent) } : {}),
          ...(worktree === task.worktree ? {} : { worktree }),
        });
      });
    } catch (error) {
      // Only the worktree goes: the branch holds the task's work.
      if (readded) {
        this.git.run(dir, ["worktree", "remove", "--force", worktree]);
        this.git.run(dir, ["worktree", "prune"]);
      }
      throw error;
    }
    moveIssues(store, lifecycleActor(actor), [task.issueId], "in_progress", this.context?.remoteIssues);
    const warnings = this.areaWarnings(spec.files, task.repo, task.featureId);
    return { id, branch, worktree, brief: withSpawnNames(briefOf(store, requireTask(store, id), projectDir), this.context?.spawnName), sharedFiles: shared, ...(notLinked.length === 0 ? {} : { notLinked }), ...(stale === null ? {} : { notLinkedStale: staleFoldersLine(stale) }), ...warnings };
  }

  brief(input: unknown): TaskBrief {
    const { id } = validateInput<{ id: string }>("task_brief", taskBriefSchema, input);
    return withSpawnNames(briefOf(this.store, requireTask(this.store, id), this.projectDir()), this.context?.spawnName);
  }

  list(input: unknown): TaskSummary[] {
    const { store } = this;
    const { state = IN_PROGRESS, repo } = validateInput<{ state?: TaskListState; repo?: string }>("task_list", taskListSchema, input);
    const repoName = repo === undefined ? undefined : namedRepoOf(store, this.context?.projectDir, "task_list", repo);
    // A ready task the Human merged locally moves on first (trustmybot/tmb#183).
    if (this.context !== undefined) refreshLocalMerges(store, this.actor, this.context.projectDir);
    // Over every task in review, whatever the state asked for, so a task's group number never depends on the filter;
    // its git diffs run only when the filter can show a task in review.
    const queue = state === IN_REVIEW || state === "all" ? this.reviewQueue() : new Map<string, { changedFiles: string[]; reviewGroup: number }>();
    const listed = store.listTasks(state === "all" ? undefined : state);
    return (repoName === undefined ? listed : listed.filter((task) => task.repo === repoName)).map((task) => ({
      id: task.id,
      issueId: task.issueId,
      state: task.state,
      title: task.title,
      feature: featureName(store, task),
      repo: task.repo,
      kind: task.kind,
      branch: task.branch,
      worktree: task.worktree,
      commitSha: task.commitSha,
      files: specOf(task).files,
      prUrl: task.prUrl,
      abandonReason: task.abandonReason,
      replaces: task.replaces,
      ...queue.get(task.id),
    }));
  }

  /**
   * The review queue (trustmybot/tmb#442): each truest task in review with the files its commit
   * changed and its review group. Git never fails the list: a task git cannot read has no changed
   * files, so it shares no file and stands in a group of its own.
   */
  private reviewQueue(): Map<string, { changedFiles: string[]; reviewGroup: number }> {
    const projectDir = this.context?.projectDir;
    const changed = reviewQueueTasks(this.store).map((task) => ({
      id: task.id,
      repo: task.repo,
      changedFiles: projectDir === undefined ? [] : changedFilesOf(this.store, this.git, projectDir, task),
    }));
    const groups = reviewGroupsOf(changed);
    return new Map(changed.map((task) => [task.id, { changedFiles: task.changedFiles, reviewGroup: groups.get(task.id)! }]));
  }

  /**
   * Closes a task; the record names who closed it. A docs task is the planner's own work, as a
   * code task is its worker's. The planner closes a code task too, as a recovery, only with a
   * reason, which is kept as a note on the task's issue once the close is recorded.
   */
  async close(input: unknown): Promise<TaskCloseResult> {
    const { store, actor } = this;
    const { id, reason, failed, detail } = validateInput<{ id: string; reason?: string; failed?: FailureCause; detail?: string }>("task_close", taskCloseSchema, input);
    requireNotFrozen(store, "task_close");
    if (failed !== undefined || detail !== undefined) throw new HandlerError("invalid_input", "failed and detail mark the task failed, which closes nothing: call task_close through its tool");
    const recovery = actor.kind === "agent" && actor.role === PLANNER && store.getTask(id)?.kind !== "docs";
    if (recovery && (reason === undefined || reason.trim() === "")) {
      throw new HandlerError("refused", `the planner closes a worker's task only with a reason: pass reason, saying why you close task ${id} and not its worker; tmb keeps it as a note on the task's issue`);
    }
    const closed = await this.closeTask(id);
    const result = { ...closed, brief: withSpawnNames(closed.brief, this.context?.spawnName) };
    if (recovery) store.appendComment(actor, { issueId: result.brief.issueId, kind: "note", body: `The planner closed task ${id}: ${reason!.trim()}` });
    return result;
  }

  private async closeTask(id: string): Promise<TaskCloseResult> {
    const { store, actor } = this;
    const context = this.context!;
    const task = requireTask(store, id);
    if (task.state !== IN_PROGRESS) throw new HandlerError("refused", `task ${id} is ${task.state}; only a task in progress closes`);
    if (!worktreeReady(task)) throw new HandlerError("refused", `task ${id}'s worktree ${task.worktree ?? "(none)"} is missing, so there is nothing to check`);
    const worktree = task.worktree!;

    if (task.reviewMode === TRUEST) return truestClose(store, actor, task, context);

    const dir = taskDir(store, context.projectDir, task);
    const head = committedHead(task, store, context);
    const commands = closeChecks(store, task);
    // A task with no mode recorded was started before tasks kept one, when agile was the only mode.
    const reviewMode = task.reviewMode ?? DEFAULT_REVIEW_MODE;

    const feature = task.featureId === null ? null : store.getFeature(task.featureId);
    if (feature === null) {
      // A task started before feature branches has nothing to fold into: it closes where it is.
      const runs = [await checkCommit(store, actor, task, head, commands, context)];
      const findings = await closeFindings(store, task, head, dir, context.projectDir);
      store.transaction(() => {
        if (requireTask(store, id).state !== IN_PROGRESS) throw new HandlerError("refused", `task ${id} was closed while its checks ran`);
        requireHeadAt(worktree, head);
        store.updateTask(actor, id, { state: DONE, move: { cause: "folded", causeRef: runs.at(-1)!.id }, commitSha: head, reviewMode });
        endTaskRuns(store, actor, id, FINISHED);
      });
      recordFindings(task, dir);
      return closeResult(store, context.projectDir, id, runs, { fold: null, push: null, cleanupProblems: [], ...findings });
    }

    // Before the fold, which can move the main folder's branch, and on the task's own commit, before any rebase.
    const findings = await closeFindings(store, task, head, dir, context.projectDir);

    // Fold: fast-forward the feature branch to the task's commit. When the feature moved past the task's
    // base, the task is rebased onto its tip first, so the checks run once, on the commit the fold adds.
    requireHeadAt(worktree, head);
    const from = featureTip(dir, feature);
    const rebased = !isAncestor(worktree, from, head);
    // A fold that adds no commit would record the feature's tip, another task's commit, as this task's.
    const alreadyOnFeature = () =>
      new HandlerError("refused", `the task's work is already on the feature branch ${feature.name} at ${from}, so folding it would add no commit of the task's own, and task ${id} stays in progress`);
    if (head === from) {
      // The tip is this task's own commit when an earlier close moved the feature branch and stopped before
      // it recorded the task closed. Only another task recording the commit makes it not the task's own.
      const runs = [await checkCommit(store, actor, task, head, commands, context)];
      if (store.listTasks().some((other) => other.id !== id && other.commitSha === head)) throw alreadyOnFeature();
      return this.finishFold(task, head, reviewMode, feature.name, runs, findings);
    }
    let folded = head;
    const runs: CheckRunOutcome[] = [];
    if (rebased) {
      folded = rebaseOnto(worktree, feature.name, from, id);
      try {
        // git drops a commit whose change the tip already holds, so the rebase can leave nothing of the task's own.
        if (folded === from) throw alreadyOnFeature();
        runs.push(await checkCommit(store, actor, task, folded, commands, context, ` on the task rebased onto the feature branch ${feature.name} at ${from}`));
      } catch (error) {
        undoRebaseAndRethrow(error, worktree, folded, head);
      }
    } else {
      runs.push(await checkCommit(store, actor, task, head, commands, context));
    }

    const moved: { undo?: () => void } = {};
    try {
      store.transaction(() => {
        if (requireTask(store, id).state !== IN_PROGRESS) throw new HandlerError("refused", `task ${id} was closed while its checks ran`);
        requireHeadAt(worktree, folded);
        store.updateTask(actor, id, { state: DONE, move: { cause: "folded", causeRef: runs.at(-1)!.id }, commitSha: folded, reviewMode });
        endTaskRuns(store, actor, id, FINISHED);
        // Last, so a refused move rolls the close back; undone below if the close cannot be written.
        moved.undo = moveFeature(dir, feature.name, from, folded, `tmb: fold task ${id} into ${feature.name}`);
      });
    } catch (error) {
      moved.undo?.();
      if (rebased) undoRebaseAndRethrow(error, worktree, folded, head);
      throw error;
    }

    recordFindings(task, dir);
    const cleanup = task.branch === null ? { problems: [], dropped: [] } : removeTaskCheckout(store, task, dir, worktree, task.branch);
    const push = backupPush(store, dir, feature.name, actor);
    store.updateTask(actor, id, { pushResult: push.result, pushDetail: push.detail });
    return closeResult(store, context.projectDir, id, runs, { fold: { feature: feature.name, from, to: folded, rebased }, push, cleanupProblems: cleanup.problems, cleanedUp: cleanup.dropped, ...findings });
  }

  /**
   * Ends a task in progress or failed, or a truest task in review or approved, without its work, with the reason as its note. The task's
   * worktree goes as a closed task's does, unless it holds work nobody committed; its branch stays
   * while it holds commits past the task's base, so nothing committed is lost. A migrated task, or
   * one in a repo tmb does no work in, only ends in the record: its branch and worktree are left alone.
   */
  drop(input: unknown): TaskDropResult {
    const { store, actor } = this;
    const { id, reason } = validateInput<{ id: string; reason: string }>("task_abandon", taskDropSchema, input);
    store.transaction(() => {
      const task = requireTask(store, id);
      if (actor.kind === "agent" && actor.role === "worker" && (task.state !== IN_PROGRESS || this.callerRunOn(id) === null)) {
        throw new HandlerError("refused", `no open worker run of yours names active task ${id}; a worker abandons only its own active task`);
      }
      // A ready task the Human will not merge as it is (a squash, say, which tmb cannot see) is ended here too (trustmybot/tmb#183).
      if (task.state !== IN_PROGRESS && task.state !== IN_REVIEW && task.state !== APPROVED && task.state !== FAILED) {
        throw new HandlerError("refused", `task ${id} is ${task.state}; only a task in progress, in review, approved or failed is abandoned`);
      }
      store.updateTask(actor, id, { state: ABANDONED, move: { cause: "abandoned", causeRef: null, note: reason.trim() }, abandonReason: reason.trim() });
      // The drop kills the task's runs, and its reason says why (trustmybot/tmb#256).
      endTaskRuns(store, actor, id, STOPPED, { cause: "canceled", detail: reason.trim() });
    });
    const task = requireTask(store, id);
    // Abandoning the issue's last unfinished task can leave its work all merged. A mirrored issue
    // closes on the remote through this entry point's writer, in the background, so the drop never waits on it.
    void closeIssuesIfDone(store, lifecycleActor(actor), [task.issueId], this.context?.remoteIssues);
    moveIssues(store, lifecycleActor(actor), [task.issueId], "backlog", this.context?.remoteIssues);
    const leftAlone = checkoutLeftAlone(store, task);
    if (leftAlone !== null) return { brief: briefOf(store, task, this.projectDir()), cleanupProblems: [], cleanedUp: [], keptBranch: null, leftAlone };
    const dir = taskDir(store, this.projectDir(), task);
    dropMainFolderSnapshot(dir, id);
    const holdsWork = branchHoldsWork(dir, task);
    const keptBranch = holdsWork
      ? `the branch ${task.branch} was kept: it holds the abandoned task's commits. Delete it once nothing there is needed: git branch -D ${task.branch}`
      : null;
    const cleanup = task.worktree === null ? { problems: [], dropped: [] } : removeTaskCheckout(store, task, dir, task.worktree, holdsWork ? null : task.branch);
    return { brief: briefOf(store, task, this.projectDir()), cleanupProblems: cleanup.problems, cleanedUp: cleanup.dropped, keptBranch, leftAlone: null };
  }

  /**
   * Marks an open task failed (trustmybot/tmb#438): its worker stopped on a broken environment or a
   * contradictory spec. No check runs, nothing folds and the worktree stays, for the planner to reopen
   * or drop it. A worker fails only its own task: one its open run names.
   */
  fail(input: unknown): TaskFailResult {
    const { store, actor } = this;
    const { id, failed: cause, detail } = validateInput<{ id: string; reason?: string; failed?: FailureCause; detail?: string }>("task_close", taskCloseSchema, input);
    if (cause === undefined) throw new HandlerError("invalid_input", "detail goes with failed: pass failed, environment_broken or spec_contradictory, to mark the task failed");
    const note = detail?.trim() ?? "";
    if (note === "") throw new HandlerError("invalid_input", `failed needs detail: say what is broken or which parts of the spec contradict each other, for the planner to act on`);
    store.transaction(() => {
      const task = requireTask(store, id);
      const run = this.callerRunOn(id);
      if (actor.kind === "agent" && actor.role !== PLANNER && run === null) {
        throw new HandlerError("refused", `no open ${actor.role} run of yours names task ${id}; a ${actor.role} marks only its own task failed`);
      }
      if (task.state !== IN_PROGRESS) throw new HandlerError("refused", `task ${id} is ${task.state}; only a task in progress is marked failed`);
      store.updateTask(actor, id, { state: FAILED, move: { cause, causeRef: run, note } });
      // The worker hands the task back to the planner: its run ends escalated, with the same words.
      endTaskRuns(store, actor, id, STOPPED, { cause: "escalated", detail: note });
    });
    return { brief: briefOf(store, requireTask(store, id), this.projectDir()), failed: cause, detail: note };
  }

  /** The caller's newest open run on the task, by its role and host; null when it has none. */
  private callerRunOn(id: string): string | null {
    const { actor } = this;
    if (actor.kind !== "agent") return null;
    const runs = this.store.openRuns(actor.role as Role, id).filter((run) => run.host === null || run.host === actor.host);
    return runs.at(-1)?.id ?? null;
  }

  /** The project folder; every operation but a list needs one. */
  private projectDir(): string {
    return this.context!.projectDir;
  }

  private requireOpenIssue(issueId: string): void {
    const issue = this.store.getIssue(issueId);
    if (!issue) throw new HandlerError("not_found", `no issue ${issueId} in the record`);
    if (issue.state !== ISSUE_OPEN) throw new HandlerError("refused", `issue ${issueId} is closed; reopen it before starting a task on it`);
  }

  /** Refuses a `replaces` that names no abandoned task: a task replaces one only once that one is abandoned, with its reason. */
  private requireDropped(id: string): void {
    const old = this.store.getTask(id);
    if (!old) throw new HandlerError("not_found", `no task ${id} in the record, so the new task cannot replace it`);
    if (old.state !== ABANDONED) {
      throw new HandlerError("refused", `task ${id} is ${old.state}, not abandoned; abandon it with task_abandon and the reason first, then start the task that replaces it`);
    }
  }

  /** A task names only a current doc as its design; the record refuses any other, and this names the fix first. */
  private requireCurrentDoc(id: string): void {
    const doc = this.store.getDoc(id);
    if (doc === null) throw new HandlerError("not_found", `no doc ${id} in the record; doc list lists the current docs, and doc add records a new one`);
    if (doc.state !== "current") throw new HandlerError("refused", `doc ${id} is ${doc.state}, so a task cannot name it as its design; name a current doc from doc list, or start the task without doc`);
  }

  /**
   * The open tasks that hold one of these files. Two tasks may share a file: each works on its
   * own branch, git merges changes to different lines, and a clash on the same lines stops the
   * later merge, which reopens that task to settle it.
   */
  private sharedFiles(files: readonly string[], repo: string | null): SharedFile[] {
    const shared: SharedFile[] = [];
    // Paths are relative to a repo, so only tasks in the same repo can share one.
    for (const task of [...this.store.listTasks(IN_PROGRESS), ...this.store.listTasks(IN_REVIEW)].filter((other) => other.repo === repo)) {
      for (const theirs of specOf(task).files) {
        const mine = files.find((file) => pathsOverlap(file, theirs));
        if (mine !== undefined) shared.push({ task: task.id, title: task.title, file: mine, theirs });
      }
    }
    return shared;
  }

  /**
   * The main areas of the task's files that another feature branch of the repo holds (open, pr_open
   * or approved), each naming that branch; empty answers add no field. It only warns, never refuses
   * (decision 01M8ZM09EFGR7EFPDXQRCV1MXR), so no graph, or one that cannot be read, adds nothing.
   * Tests go with every branch, so their area never warns.
   */
  private areaWarnings(files: readonly string[], repo: string | null, ownFeature: string | null): { areaWarnings?: AreaWarning[] } {
    const areas = this.mainAreas(files, repo).filter((area) => area !== TESTS_AREA);
    if (areas.length === 0) return {};
    const holders = this.store.listFeatures().filter((feature) => feature.repo === repo && feature.id !== ownFeature && feature.area !== null && HOLDS_AREA.has(feature.state));
    const warnings = areas.flatMap((area) =>
      holders
        .filter((feature) => feature.area === area)
        .map((feature) => ({
          area,
          feature: feature.name,
          message: `files of this task are in the area ${area}, which the feature branch ${feature.name} holds (${feature.state}): that work belongs on ${feature.name}, or split it into a task there; this task started anyway`,
        })),
    );
    return warnings.length === 0 ? {} : { areaWarnings: warnings };
  }

  /** The main area of each of `files` in the repo's code graph; none when there is no graph or it cannot be read. */
  private mainAreas(files: readonly string[], repo: string | null): string[] {
    try {
      if (!existsSync(graphDbPath(this.projectDir(), repo))) return [];
      const db = openGraphDb(this.projectDir(), repo);
      try {
        return mainAreasOfPaths(db, files);
      } finally {
        db.close();
      }
    } catch {
      // A warning is best effort: a graph that cannot be read must never fail task_start.
      return [];
    }
  }

  /**
   * The review mode a task start follows, and the repo it is that repo's mode for. A repo named, or
   * the named feature branch's repo, gives its own mode. With neither, every repo the task may be cut
   * in must follow the same mode; when they differ the start is refused until it names its repo, as
   * tmb never picks a repo, or a mode, for the planner.
   */
  private reviewModeFor(settings: Settings, repo: string | undefined, feature: string | undefined): { repo: string | null; reviewMode: ReviewMode | null } {
    if (settings.repos === null) return { repo: null, reviewMode: reviewModeOf(settings, null) };
    if (repo !== undefined) {
      const name = resolveRepo(this.store, this.projectDir(), repo).name;
      return { repo: name, reviewMode: reviewModeOf(settings, name) };
    }
    const named = feature === undefined ? undefined : this.store.findFeature(feature);
    if (named) return { repo: named.repo, reviewMode: reviewModeOf(settings, named.repo) };
    const working = workingRepos(settings.repos);
    const modes = new Set(working.map((name) => reviewModeOf(settings, name)));
    if (modes.size > 1) {
      const each = working.map((name) => `${name} ${presetOf(settings, name)?.id ?? "(no branching strategy chosen)"}`).join(", ");
      throw new HandlerError("refused", `the repos of this workspace follow different branching strategies (${each}); name the repo this task works in with repo`);
    }
    return { repo: working.length === 1 ? working[0]! : null, reviewMode: working.length === 0 ? reviewModeOf(settings, null) : [...modes][0]! };
  }

  /** Cuts the task's branch from `baseCommit` into a new worktree; on failure removes what it made and says why. */
  private addWorktree(dir: string, branch: string, worktree: string, baseCommit: string): void {
    if (this.git.run(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).ok) {
      throw new HandlerError("refused", `branch ${branch} already exists; remove it or start the task again for a new id`);
    }
    if (existsSync(worktree)) throw new HandlerError("refused", `${worktree} already exists; move it away and start the task again`);
    const added = this.git.run(dir, ["worktree", "add", "-b", branch, worktree, baseCommit]);
    if (!added.ok) {
      this.removeWorktree(dir, branch, worktree);
      throw new HandlerError("refused", `git could not add the task's worktree, so nothing was recorded: ${gitFailure(added)}`);
    }
  }

  /** Undoes addWorktree as far as it got. */
  private removeWorktree(dir: string, branch: string, worktree: string): void {
    this.git.run(dir, ["worktree", "remove", "--force", worktree]);
    this.git.run(dir, ["worktree", "prune"]);
    this.git.run(dir, ["branch", "-D", branch]);
  }

  /**
   * Closes a task whose commit the feature branch already holds at its tip, folded by an earlier close that
   * stopped before it recorded the task closed: records the close, then cleans up and pushes as a fold does.
   */
  private finishFold(task: Task, head: string, reviewMode: string, featureName: string, runs: CheckRunOutcome[], findings: CloseFindings): TaskCloseResult {
    const { store, actor } = this;
    const projectDir = this.projectDir();
    const id = task.id;
    const worktree = task.worktree!;
    store.transaction(() => {
      if (requireTask(store, id).state !== IN_PROGRESS) throw new HandlerError("refused", `task ${id} was closed while its checks ran`);
      requireHeadAt(worktree, head);
      store.updateTask(actor, id, { state: DONE, move: { cause: "folded", causeRef: runs.at(-1)!.id }, commitSha: head, reviewMode });
      endTaskRuns(store, actor, id, FINISHED);
    });
    const dir = taskDir(store, projectDir, task);
    recordFindings(task, dir);
    const cleanup = task.branch === null ? { problems: [], dropped: [] } : removeTaskCheckout(store, task, dir, worktree, task.branch);
    const push = backupPush(store, dir, featureName, actor);
    store.updateTask(actor, id, { pushResult: push.result, pushDetail: push.detail });
    return closeResult(store, projectDir, id, runs, { fold: { feature: featureName, from: head, to: head, rebased: false }, push, cleanupProblems: cleanup.problems, cleanedUp: cleanup.dropped, ...findings });
  }
}

// The operations as the operation table and the command line call them.
export const taskStart = (store: Store, actor: Actor, input: unknown, context: OperationContext): TaskStartResult => new TaskService(store, actor, context).start(input);
/** task_start as its tool runs it: refused, before anything is written, for a repo whose code graph cannot be built. */
export async function taskStartOnGraph(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<TaskStartResult> {
  requireNotFrozen(store, "task_start");
  const repo = repoToStartIn(store, context.projectDir, input);
  const fault = repo === null ? null : await graphFault(context.projectDir, store, repo);
  if (fault !== null) throw fault;
  return taskStart(store, actor, input, context);
}
export const taskBrief = (store: Store, actor: Actor, input: unknown, context: OperationContext): TaskBrief => new TaskService(store, actor, context).brief(input);
/** task_brief as its tool runs it: a reviewer starting on a task in review is refused as task_start is. */
export function taskBriefOnGraph(store: Store, actor: Actor, input: unknown, context: OperationContext): TaskBrief | Promise<TaskBrief> {
  const brief = taskBrief(store, actor, input, context);
  if (actor.kind !== "agent" || actor.role !== "reviewer" || brief.state !== IN_REVIEW) return brief;
  return graphFault(context.projectDir, store, repoOfRow(store, context.projectDir, brief)).then((fault) => {
    if (fault !== null) throw fault;
    return brief;
  });
}
export const taskList = (store: Store, actor: Actor, input: unknown, context?: OperationContext): TaskSummary[] => new TaskService(store, actor, context).list(input);
export const taskClose = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<TaskCloseResult> => new TaskService(store, actor, context).close(input);
export const taskFail = (store: Store, actor: Actor, input: unknown, context: OperationContext): TaskFailResult => new TaskService(store, actor, context).fail(input);
/** task_close as its tool takes it: with failed or detail it marks the task failed (trustmybot/tmb#438), otherwise it closes the task. */
export const taskCloseOrFail = async (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<TaskCloseResult | TaskFailResult> => {
  const given = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  return "failed" in given || "detail" in given ? taskFail(store, actor, input, context) : taskClose(store, actor, input, context);
};
export const taskDrop = (store: Store, actor: Actor, input: unknown, context: OperationContext): TaskDropResult => new TaskService(store, actor, context).drop(input);
