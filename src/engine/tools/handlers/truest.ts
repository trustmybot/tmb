// Truest mode: every task is reviewed before its own pull request opens. A task is cut from the base branch, and
// its close runs the checks and leaves it in review at that commit, with its worktree kept. The
// reviewer passes or fails that exact commit; a fail reopens the task for rework. Once a pass or
// a Human waiver covers the commit, the engine pushes the task's branch and opens its own pull
// request into the base branch. When the base branch moved since the task was cut, the engine
// rebases the reviewed commit first: an unchanged patch keeps its review once the checks pass
// again, a changed one needs a new review, and a conflict reopens the task.
// TruestService, the one class here, is what makes this file long; the review coverage, the
// base branch reads and the tool schemas are in the truest-*.ts files beside it.
import { bareIdRefusal, findBareIds, runningName } from "../../platform/index.ts";
import { runGit, SYSTEM_GIT } from "../../platform/index.ts";
import { requireNotFrozen } from "../../gates/index.ts";
import { issueRemoteOf, readSettings, repoOfRow } from "../../workspace/index.ts";
import type { Actor, Run, Store, Task, TaskMove } from "../../record/index.ts";
import { APPROVED, DONE, endReadyLine, IN_PROGRESS, IN_REVIEW, localMergeCommand, type OperationContext, TRUEST } from "./common.ts";
import { endTaskRuns, FINISHED, openRunsOf, verdictRunOf } from "../../team/index.ts";
import { changedFilesOf, reviewGroupsOf, reviewQueueTasks } from "./review-queue.ts";
import { HandlerError } from "../errors.ts";
import { noBaseBranch } from "./feature-branches.ts";
import { hasOrigin, isAncestor, pushFeature, rebaseOnto, undoRebase } from "./fold.ts";
import { removeTaskCheckout } from "./fold-checkout-cleanup.ts";
import { closeIssuesIfDone, lifecycleActor } from "./issue-close.ts";
import { moveIssues } from "./issue-status.ts";
import { validateInput } from "../input.ts";
import { markRequiredOn, markReviewed, trySendPendingMarks, waivedLine } from "./marks.ts";
import { type Finding, summaryOf } from "./review-inputs.ts";
import { requireUntouchedReview } from "./review-tree.ts";
import { GH_PULL_REQUESTS, headRemoteOf, pullRequestHead, pullRequestTargetOf, type PullRequests } from "./review-pull-requests.ts";
import { mergeStyleLine } from "./reviews.ts";
import {
  type CheckRunOutcome,
  checkCommit,
  closeChecks,
  closeFindings,
  closeResult,
  committedHead,
  recordFindings,
  requireHeadAt,
  type TaskCloseResult,
} from "./task-close.ts";
import { requireTask, worktreeReady } from "./task-brief.ts";
import { allTaskWaivers, coveringRecordOf, firstOf, taskReviewLine, truestReviewOf } from "./truest-coverage.ts";
import { movedBase, ORIGIN, patchId, truestBase } from "./truest-base.ts";
import {
  type TaskPrResult,
  taskPrSchema,
  type TaskReviewInput,
  type TaskReviewResult,
  taskReviewSchema,
  type TaskWaiveResult,
  taskWaiveSchema,
} from "./truest-schemas.ts";

/** Truest mode's task operations for one caller: the close into review, the review, the waiver and the pull request. */
export class TruestService {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly context: OperationContext,
    private readonly pullRequests: PullRequests = GH_PULL_REQUESTS,
  ) {}

  /** Runs the checks on the task's commit; on a pass the task waits for the reviewer at that commit, its worktree kept. */
  async close(task: Task): Promise<TaskCloseResult> {
    const { store, actor, context } = this;
    const worktree = task.worktree!;
    const head = committedHead(task, store, context);
    const commands = closeChecks(store, task);
    const runs: CheckRunOutcome[] = [await checkCommit(store, actor, task, head, commands, context)];
    const repo = repoOfRow(store, context.projectDir, task);
    const findings = await closeFindings(store, task, head, repo.dir, context.projectDir);
    const baseCommit = movedBase(task, head, repo.dir, repo.baseBranch);
    store.transaction(() => {
      if (requireTask(store, task.id).state !== IN_PROGRESS) throw new HandlerError("refused", `task ${task.id} was closed while its checks ran`);
      requireHeadAt(worktree, head);
      store.updateTask(actor, task.id, { state: IN_REVIEW, move: { cause: "checks_passed", causeRef: runs[0]!.id }, commitSha: head, ...(baseCommit === null ? {} : { baseCommit }) });
      endTaskRuns(store, actor, task.id, FINISHED);
    });
    recordFindings(task, repo.dir);
    const next = `task ${task.id} is in review at ${head}: start the reviewer with the ${taskReviewLine(task.id)} line in its prompt; once it passes, open the pull request with task_pr`;
    return { ...closeResult(store, context.projectDir, task.id, runs, { fold: null, push: null, cleanupProblems: [], ...findings }), next };
  }

  review(input: unknown): TaskReviewResult {
    const { store, actor } = this;
    const given = validateInput<TaskReviewInput>("task_review", taskReviewSchema, input);
    // The permission table lets only the reviewer, an agent, record a review.
    if (actor.kind !== "agent") {
      throw new HandlerError("refused", `only the reviewer records a review; the Human waives one instead, with \`${runningName()} task waive <id> --reason <text>\``);
    }
    if (store.openRuns("reviewer").length === 0) {
      throw new HandlerError("refused", "no reviewer run is open: a review is recorded only by a reviewer the host started as a subagent, and tmb records that start");
    }
    const blocking = given.blocking ?? [];
    const notes = given.notes ?? [];
    if (given.verdict === "pass" && blocking.length > 0) throw new HandlerError("invalid_input", "a pass names no blocking finding; with one, the verdict is fail");
    if (given.verdict === "fail" && blocking.length === 0) throw new HandlerError("invalid_input", "a fail names at least one blocking finding");

    const task = this.requireInReview(given.id, "it takes no review");
    const dir = repoOfRow(store, this.context.projectDir, task).dir;
    const resolved = runGit(dir, ["rev-parse", "--verify", "--quiet", `${given.commit}^{commit}`]);
    if (!resolved.ok || resolved.stdout !== task.commitSha) {
      throw new HandlerError(
        "refused",
        `task ${task.id} is in review at ${task.commitSha}, not at the commit reviewed (${given.commit}); read task_brief again and review the task at that commit`,
      );
    }
    // The reviewer edits nothing (trustmybot/tmb#303): the task's worktree is clean and at the commit reviewed.
    // With the worktree gone, the repo's folder, where the reviewer runs, must be clean; it holds another branch.
    const ownFiles = this.context.hostOwnFiles?.(this.context.projectDir);
    if (worktreeReady({ ...task, state: IN_PROGRESS })) requireUntouchedReview(task.worktree!, task.commitSha!, ownFiles);
    else requireUntouchedReview(dir, null, ownFiles);
    const findings: Finding[] = [...blocking.map((text) => ({ text, blocking: true })), ...notes.map((text) => ({ text, blocking: false }))];
    // The review names the run that wrote it: this host's open reviewer run naming the task, else one naming nothing; failing those,
    // any host's by the same rule; failing those, this host's group reviewer run on a task in the same review group (trustmybot/tmb#442).
    const target = { taskId: task.id };
    const run = verdictRunOf(store, actor.host, target) ?? verdictRunOf(store, null, target) ?? this.groupRunOf(actor.host, task);
    if (run === undefined) {
      throw new HandlerError(
        "refused",
        `no open reviewer run names task ${task.id}, names nothing, or names a task in its review group: each open one reviews another change. Start the reviewer with the ${taskReviewLine(task.id)} line in its prompt, so its run names the task`,
      );
    }
    const reviewId = store.transaction(() => {
      const id = store.appendReview(actor, { taskId: task.id, verdict: given.verdict, findings, commitSha: task.commitSha!, runId: run.id });
      // A fail sends the work back: the task reopens in the same worktree for its worker.
      if (given.verdict === "fail") store.updateTask(actor, task.id, { state: IN_PROGRESS, move: { cause: "review_failed", causeRef: id } });
      return id;
    });
    const review = summaryOf(store.listTaskReviews(task.id).find((each) => each.id === reviewId)!);
    const mark = markReviewed(store, actor, dir, { taskId: task.id }, task.commitSha!, given.verdict, blocking.length);
    const covered = given.verdict === "pass";
    const next = covered
      ? hasOrigin(dir)
        ? `the pull request may open: the planner calls task_pr for task ${task.id}`
        : `the repository has no remote, so no pull request opens: the planner calls task_pr for task ${task.id}, which records it approved for the Human to merge locally`
      : `task ${task.id} is open again: the planner starts a worker on it with the task_id=${task.id} line to rework each blocking finding, and its close sends it back to review`;
    return { review, task: task.id, state: covered ? IN_REVIEW : IN_PROGRESS, covered, next, mark };
  }

  /**
   * The newest of `host`'s open reviewer runs whose task is in the same review group as `task`
   * (trustmybot/tmb#442): a group reviewer's run names only its group's first task. The groups are
   * computed over the tasks in review plus the run's own task, whatever its state, since a fail in
   * the same run may have reopened it.
   */
  private groupRunOf(host: string, task: Task): Run | undefined {
    const { store } = this;
    const projectDir = this.context.projectDir;
    // Each task's diff runs once, however many runs are tried.
    const files = new Map<string, string[]>();
    const changed = (each: Task) => {
      let changedFiles = files.get(each.id);
      if (changedFiles === undefined) files.set(each.id, (changedFiles = changedFilesOf(store, SYSTEM_GIT, projectDir, each)));
      return { id: each.id, repo: each.repo, changedFiles };
    };
    const queue = reviewQueueTasks(store);
    for (const run of openRunsOf(store, host).reverse()) {
      if (run.taskId === null || run.taskId === task.id) continue;
      const own = store.getTask(run.taskId);
      if (!own) continue;
      const tasks = queue.some((each) => each.id === own.id) ? queue : [...queue, own];
      const groups = reviewGroupsOf(tasks.map(changed));
      if (groups.get(own.id) === groups.get(task.id)) return run;
    }
    return undefined;
  }

  waive(input: unknown): TaskWaiveResult {
    const { store, actor } = this;
    const given = validateInput<{ id: string; reason: string }>("task_waive", taskWaiveSchema, input);
    const task = this.requireInReview(given.id, "there is no review to waive");
    const reason = given.reason.trim();
    const id = store.recordWaiver(actor, { taskId: task.id, commitSha: task.commitSha!, reason });
    const waiver = allTaskWaivers(store).find((each) => each.id === id)!;
    return { ...waiver, mark: markReviewed(store, actor, repoOfRow(store, this.context.projectDir, task).dir, { taskId: task.id }, task.commitSha!, "waiver", reason) };
  }

  async pr(input: unknown): Promise<TaskPrResult> {
    const { store, actor } = this;
    const given = validateInput<{ id: string; title: string; body?: string }>("task_pr", taskPrSchema, input);
    requireNotFrozen(store, "task_pr");
    // GitHub's readers cannot open a record id, so text naming one is refused before anything is pushed.
    const bareIds = findBareIds(`${given.title}\n${given.body ?? ""}`);
    if (bareIds.length > 0) throw new HandlerError("refused", `${bareIdRefusal("the pull request's title or body", bareIds)}. Nothing was pushed and no pull request opened.`);
    // A ready task (a repo with no remote) may ask again: for the merge command, or for its pull request once a remote was added.
    const asked = requireTask(store, given.id);
    const wasReady = asked.state === APPROVED && asked.reviewMode === TRUEST;
    let task = wasReady ? asked : this.requireInReview(given.id, "its pull request does not open");
    const repo = repoOfRow(store, this.context.projectDir, task);
    const dir = repo.dir;
    const baseBranch = repo.baseBranch;
    if (baseBranch === null) throw new HandlerError("refused", noBaseBranch(repo.name));
    if (wasReady && task.branch === null) throw new HandlerError("refused", `task ${task.id} has no branch, so tmb has nothing to bring onto the base branch`);
    if (!wasReady && (!worktreeReady({ ...task, state: IN_PROGRESS }) || task.branch === null)) {
      throw new HandlerError("refused", `task ${task.id}'s worktree ${task.worktree ?? "(none)"} is missing, so tmb cannot bring it onto the base branch`);
    }
    const review = truestReviewOf(store, task);
    if (review.coveredBy === null) {
      const newest = review.reviews.at(-1);
      const why =
        newest === undefined
          ? "no reviewer has reviewed it"
          : newest.commit !== task.commitSha
            ? `its newest review was at ${newest.commit}, and the task has moved to ${task.commitSha} since`
            : `its newest review at ${task.commitSha} is a ${newest.verdict}`;
      throw new HandlerError(
        "refused",
        `the pull request of task ${task.id} opens only after the reviewer passes it at ${task.commitSha}, or the Human waives the review: ${why}. Start the reviewer with the ${taskReviewLine(task.id)} line in its prompt, or ask the Human to run \`${runningName()} task waive ${task.id} --reason <text>\`.`,
      );
    }
    if (!hasOrigin(dir)) {
      if (!wasReady) return this.readyForLocalMerge(task, dir, baseBranch);
      const localMerge = { dir, command: localMergeCommand(baseBranch, task.branch!), otherwise: endReadyLine("task", task.id) };
      return { task: task.id, url: null, localMerge, base: baseBranch, branch: task.branch!, commit: task.commitSha!, coveredBy: review.coveredBy, rebasedOnto: null, push: `skipped: the repository has no remote named ${ORIGIN}`, markRequired: null, cleanupProblems: [], cleanedUp: [] };
    }

    // A branch already on origin is never rebased, so a retry after a pull request that did not open pushes the same commit again.
    // Nor is a ready task's: its worktree went when it became ready, so its reviewed commit is pushed as it is.
    const { commit, onto } = task.pushResult === "pushed" || wasReady ? { commit: task.commitSha!, onto: null } : await this.rebaseIfBaseMoved(task, baseBranch);
    task = requireTask(store, task.id);
    const coveredBy = truestReviewOf(store, task).coveredBy;
    if (coveredBy === null) throw new HandlerError("refused", `task ${task.id} at ${commit} is no longer covered by a pass or a waiver; review it again`);

    // git's pre-push hook lets a task branch go freely; the pull request opens only on a covered commit.
    const push = pushFeature(dir, task.branch!, actor);
    store.updateTask(actor, task.id, { pushResult: push.result, pushDetail: push.detail });
    if (push.result !== "pushed") throw new HandlerError("refused", `the pull request of task ${task.id} needs its branch on origin, and the push did not happen: ${push.detail}`);
    // The push puts the reviewed commit on GitHub, so a mark GitHub refused before can be sent now.
    trySendPendingMarks(store, actor, dir);
    const how =
      coveredBy === "review"
        ? `Reviewed by the tmb reviewer: pass at ${review.to}${onto === null ? "" : `, carried to ${commit} by a rebase onto ${onto} that kept the patch`}.`
        : waivedLine(String(review.to), firstOf(store, review.waivers.filter((waiver) => waiver.commit === review.to).at(-1)));
    const body = [given.body?.trim() ?? "", mergeStyleLine(store, task.repo), how].filter((part) => part !== "").join("\n\n");
    // On a fork the pull request opens on the issue repository, with the head on origin (trustmybot/tmb#411).
    const target = pullRequestTargetOf(dir, issueRemoteOf(readSettings(store), task.repo));
    let opened = this.pullRequests.open(dir, ["--base", baseBranch, "--head", pullRequestHead(task.branch!, target), "--title", given.title, "--body", body], target);
    if (!opened.ok) {
      // An earlier task_pr may have opened it before failing: that pull request is this task's.
      const existing = this.pullRequests.existing(dir, task.branch!, target);
      if (existing !== null) opened = { ok: true, url: existing };
    }
    if (!opened.ok) throw new HandlerError("refused", `${task.branch} was pushed to origin, but its pull request did not open: ${opened.why}`);
    // The task stays in review, with its worktree, while its pull request is open; it closes when the pull request merges (trustmybot/tmb#458).
    store.updateTask(actor, task.id, { prUrl: opened.url, prHeadCommit: commit, prHeadRemote: headRemoteOf(dir, target) });
    moveIssues(store, lifecycleActor(actor), [task.issueId], "in_review", this.context.remoteIssues);
    const markRequired = markRequiredOn(dir, baseBranch);
    return { task: task.id, url: opened.url, localMerge: null, base: baseBranch, branch: task.branch!, commit, coveredBy, rebasedOnto: onto, push: push.detail, cleanupProblems: [], cleanedUp: [], markRequired };
  }

  private requireInReview(id: string, doing: string): Task {
    const task = requireTask(this.store, id);
    if (task.reviewMode !== TRUEST) {
      throw new HandlerError("refused", `task ${id} was started on a feature branch, so it is reviewed with its feature branch, not on its own`);
    }
    if (task.state !== IN_REVIEW) {
      const why = task.state === IN_PROGRESS ? "its work is not closed yet: task_close runs its checks first" : `it is ${task.state}`;
      throw new HandlerError("refused", `task ${id} is not in review, so ${doing}: ${why}`);
    }
    return task;
  }

  /** Reopens the task for its worker, with the move's cause, and refuses with `why`, saying so. */
  private reopenAndRefuse(task: Task, why: string, move: TaskMove): never {
    this.store.updateTask(this.actor, task.id, { state: IN_PROGRESS, move });
    throw new HandlerError("refused", `${why}\nTask ${task.id} is open again for its worker; its close sends it back to review.`);
  }

  /**
   * Brings the reviewed commit onto the base branch's newest commit when it moved. Returns the
   * commit to push and the base it was rebased onto, or null when no rebase was needed. Refuses,
   * recording why, when the rebase conflicts or its checks fail (the task reopens) or the patch
   * changed (the task stays in review at the rebased commit).
   */
  private async rebaseIfBaseMoved(task: Task, baseBranch: string): Promise<{ commit: string; onto: string | null }> {
    const { store, actor, context } = this;
    const worktree = task.worktree!;
    const reviewed = task.commitSha!;
    const dir = repoOfRow(store, context.projectDir, task).dir;
    const tip = truestBase(dir, baseBranch, `task ${task.id}`);
    if (isAncestor(worktree, tip, reviewed)) return { commit: reviewed, onto: null };
    requireHeadAt(worktree, reviewed);
    const what = `the base branch ${baseBranch}`;
    let rebased: string;
    try {
      // Name the commit itself: a truest base comes from origin, which the local base branch may lag.
      rebased = rebaseOnto(worktree, tip, tip, task.id, what);
    } catch (error) {
      if (error instanceof HandlerError) this.reopenAndRefuse(task, error.message, { cause: "rebase_conflict", causeRef: task.baseCommit });
      throw error;
    }
    const undo = (): string => undoRebase(worktree, rebased, reviewed) ?? `The worktree is back at ${reviewed}, as it was.`;
    if (rebased === tip) {
      // Nothing is left to bring: the task is done without a pull request, and its files are free again.
      undo();
      store.updateTask(actor, task.id, { state: DONE, move: { cause: "base_holds_change", causeRef: tip } });
      // The change is on the base branch, so the task's issue may be done (trustmybot/tmb#438).
      void closeIssuesIfDone(store, lifecycleActor(actor), [task.issueId], context.remoteIssues);
      const kept = removeTaskCheckout(store, task, dir, worktree, null).problems.map((problem) => ` Not cleaned up: ${problem}.`).join("");
      throw new HandlerError(
        "refused",
        `the base branch ${baseBranch} at ${tip} already holds the change of task ${task.id}, so its pull request would add nothing. The task is closed with no pull request; its branch ${task.branch} is kept.${kept}`,
      );
    }
    try {
      await checkCommit(store, actor, task, rebased, closeChecks(store, task), context, ` on the task rebased onto ${what} at ${tip}`);
    } catch (error) {
      if (error instanceof HandlerError) {
        const back = undo();
        const checkRun = store.listCheckRuns(task.id).at(-1)?.id ?? null;
        this.reopenAndRefuse(task, `${error.message}\n${back} Rebase it onto ${tip} in its worktree and make the checks pass there.`, { cause: "rebase_checks_failed", causeRef: checkRun });
      }
      throw error;
    }
    const before = patchId(worktree, task.baseCommit!, reviewed);
    const after = patchId(worktree, tip, rebased);
    const stillReviewed = (): void => {
      const now = requireTask(store, task.id);
      if (now.state !== IN_REVIEW || now.commitSha !== reviewed) {
        const back = undo();
        throw new HandlerError("refused", `task ${task.id} changed while task_pr rebased it (it is ${now.state} at ${now.commitSha}), so nothing was recorded. ${back ?? ""}`.trim());
      }
    };
    if (before === null || after === null || before !== after) {
      // The reviewed change is not what would be pushed, so the review does not carry over.
      store.transaction(() => {
        stillReviewed();
        store.updateTask(actor, task.id, { commitSha: rebased, baseCommit: tip });
      });
      throw new HandlerError(
        "refused",
        `rebasing task ${task.id} onto ${what} at ${tip} changed its patch, so the review of ${reviewed} does not carry over. The task stays in review at ${rebased}: start the reviewer again with the ${taskReviewLine(task.id)} line in its prompt.`,
      );
    }
    store.transaction(() => {
      stillReviewed();
      // The review and the waiver of the reviewed commit carry to the rebased one, each as a row naming the one it carries (trustmybot/tmb#408).
      const carry = { from: reviewed, to: rebased, onto: tip };
      const review = store.listTaskReviews(task.id).filter((each) => each.commitSha === reviewed).at(-1);
      if (review !== undefined) {
        store.appendReview(actor, {
          taskId: task.id,
          verdict: review.verdict,
          findings: review.findings,
          commitSha: rebased,
          carriedFrom: review.id,
          detail: carry,
        });
      }
      const waiver = allTaskWaivers(store).filter((each) => each.task === task.id && each.commit === reviewed).at(-1);
      if (waiver !== undefined) store.recordWaiver(actor, { taskId: task.id, commitSha: rebased, reason: waiver.reason, carriedFrom: waiver.id, detail: carry });
      store.updateTask(actor, task.id, { commitSha: rebased, baseCommit: tip });
    });
    // The rebased commit is a new one: the coverage carried to it marks it too.
    const carried = truestReviewOf(store, requireTask(store, task.id));
    if (carried.coveredBy === "waiver") {
      const last = carried.waivers.at(-1);
      markReviewed(store, actor, dir, { taskId: task.id }, rebased, "waiver", last?.reason ?? "", firstOf(store, last)?.by);
    } else if (carried.coveredBy === "review") {
      markReviewed(store, actor, dir, { taskId: task.id }, rebased, "pass");
    }
    return { commit: rebased, onto: tip };
  }

  /**
   * task_pr in a repo with no remote (trustmybot/tmb#183): brings the reviewed commit onto the local
   * base branch as a push would, then records the task ready, nothing pushed and no pull request.
   * The worktree goes and the branch stays, for the Human to merge locally.
   */
  private async readyForLocalMerge(given: Task, dir: string, baseBranch: string): Promise<TaskPrResult> {
    const { store, actor } = this;
    const { commit, onto } = await this.rebaseIfBaseMoved(given, baseBranch);
    const task = requireTask(store, given.id);
    const coveredBy = truestReviewOf(store, task).coveredBy;
    if (coveredBy === null) throw new HandlerError("refused", `task ${task.id} at ${commit} is no longer covered by a pass or a waiver; review it again`);
    store.updateTask(actor, task.id, { state: APPROVED, move: { cause: "passed_no_remote", causeRef: coveringRecordOf(store, task) }, pushResult: "skipped", pushDetail: `the repository has no remote named ${ORIGIN}` });
    moveIssues(store, lifecycleActor(actor), [task.issueId], "in_review", this.context.remoteIssues);
    const cleanup = removeTaskCheckout(store, task, dir, task.worktree!, null);
    return {
      task: task.id,
      url: null,
      localMerge: { dir, command: localMergeCommand(baseBranch, task.branch!), otherwise: endReadyLine("task", task.id) },
      base: baseBranch,
      branch: task.branch!,
      commit,
      coveredBy,
      rebasedOnto: onto,
      push: `skipped: the repository has no remote named ${ORIGIN}`,
      markRequired: null,
      cleanupProblems: cleanup.problems,
      cleanedUp: cleanup.dropped,
    };
  }
}

// The operations as the operation table and task_close call them.
export const truestClose = (store: Store, actor: Actor, task: Task, context: OperationContext): Promise<TaskCloseResult> => new TruestService(store, actor, context).close(task);
export const taskReview = (store: Store, actor: Actor, input: unknown, context: OperationContext): TaskReviewResult => new TruestService(store, actor, context).review(input);
export const taskWaive = (store: Store, actor: Actor, input: unknown, context: OperationContext): TaskWaiveResult => new TruestService(store, actor, context).waive(input);
export const taskPr = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<TaskPrResult> => new TruestService(store, actor, context).pr(input);
