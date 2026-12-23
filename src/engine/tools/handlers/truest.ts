// Truest mode: every task is reviewed before its own pull request opens. A task is cut from the base branch, and
// its close runs the checks and leaves it in review at that commit, with its worktree kept. The
// reviewer passes or fails that exact commit; a fail reopens the task for rework. Once a pass or
// a Human waiver covers the commit, the planner or the Human pushes the task's branch and opens its
// pull request into the base branch; with no remote the task is approved for a local merge, its
// commit rebased first when the base moved: an unchanged patch keeps its review once the checks pass
// again, a changed one needs a new review, and a conflict reopens the task.
// TruestService, the one class here, is what makes this file long; the review coverage, the
// base branch reads and the tool schemas are in the truest-*.ts files beside it.
import { runGit, runningName } from "../../platform/index.ts";
import { issueRemoteOf, readSettings, repoOfRow } from "../../workspace/index.ts";
import type { Actor, Store, Task, TaskMove } from "../../record/index.ts";
import { APPROVED, DONE, endReadyLine, IN_PROGRESS, IN_REVIEW, type LocalMerge, localMergeCommand, type OperationContext, TRUEST } from "./common.ts";
import { endTaskRuns, FINISHED, openRunsOf, verdictRunOf } from "../../team/index.ts";
import { HandlerError } from "../errors.ts";
import { fetchedBase, noBaseBranch } from "./feature-branches.ts";
import { hasOrigin, isAncestor, rebaseOnto, undoRebase } from "./fold.ts";
import { removeTaskCheckout } from "./fold-checkout-cleanup.ts";
import { closeIssuesIfDone, lifecycleActor } from "./issue-close.ts";
import { moveIssues } from "./issue-status.ts";
import { validateInput } from "../input.ts";
import { markReviewed } from "./marks.ts";
import { type Finding, summaryOf } from "./review-inputs.ts";
import { requireUntouchedReview } from "./review-tree.ts";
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
import { movedBase, ORIGIN, patchId } from "./truest-base.ts";
import {
  type TaskReviewInput,
  type TaskReviewResult,
  taskReviewSchema,
  type TaskWaiveResult,
  taskWaiveSchema,
} from "./truest-schemas.ts";

/** Truest mode's task operations for one caller: the close into review, the review and the waiver. */
export class TruestService {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly context: OperationContext,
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
    const baseCommit = movedBase(task, head, repo.dir, issueRemoteOf(readSettings(store), task.repo), repo.baseBranch);
    store.transaction(() => {
      if (requireTask(store, task.id).state !== IN_PROGRESS) throw new HandlerError("refused", `task ${task.id} was closed while its checks ran`);
      requireHeadAt(worktree, head);
      store.updateTask(actor, task.id, { state: IN_REVIEW, move: { cause: "checks_passed", causeRef: runs[0]!.id }, commitSha: head, ...(baseCommit === null ? {} : { baseCommit }) });
      endTaskRuns(store, actor, task.id, FINISHED);
    });
    recordFindings(task, repo.dir);
    const next = `task ${task.id} is in review at ${head}: start the reviewer with the ${taskReviewLine(task.id)} line in its prompt; once it passes, push ${task.branch} and open its pull request`;
    return { ...closeResult(store, context.projectDir, task.id, runs, { fold: null, push: null, cleanupProblems: [], ...findings }), next };
  }

  async review(input: unknown): Promise<TaskReviewResult> {
    const { store, actor } = this;
    const given = validateInput<TaskReviewInput>("task_review", taskReviewSchema, input);
    if (actor.kind !== "agent" || actor.role !== "reviewer") {
      throw new HandlerError("refused", `only the reviewer records a review; the Human waives one instead, with \`${runningName()} task waive <id> --reason <text>\``);
    }
    if (openRunsOf(store, actor.host).length === 0) {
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
    const reviewId = store.transaction(() => {
      const run = verdictRunOf(store, actor.host, { taskId: task.id });
      if (run === undefined) {
        throw new HandlerError(
          "refused",
          `no open reviewer run on this host is assigned to task ${task.id}. Start the reviewer with the ${taskReviewLine(task.id)} line in its prompt`,
        );
      }
      const id = store.appendReview(actor, { taskId: task.id, verdict: given.verdict, findings, commitSha: task.commitSha!, runId: run.id });
      // A fail sends the work back: the task reopens in the same worktree for its worker.
      if (given.verdict === "fail") store.updateTask(actor, task.id, { state: IN_PROGRESS, move: { cause: "review_failed", causeRef: id } });
      return id;
    });
    const review = summaryOf(store.listTaskReviews(task.id).find((each) => each.id === reviewId)!);
    const mark = markReviewed(store, actor, dir, { taskId: task.id }, task.commitSha!, given.verdict, blocking.length);
    const covered = given.verdict === "pass";
    const { localMerge, next } = covered
      ? await this.afterCoverage(task)
      : { localMerge: null, next: `task ${task.id} is open again: the planner starts a worker on it with the task_id=${task.id} line to rework each blocking finding, and its close sends it back to review` };
    return { review, task: task.id, state: requireTask(store, task.id).state, covered, next, localMerge, mark };
  }

  /**
   * What a pass or a waiver of the task allows. In a repo with no remote no pull request opens
   * (trustmybot/tmb#183), so the task is brought onto the base and approved here; when it cannot be,
   * the review or waiver stands and the answer says why.
   */
  private async afterCoverage(task: Task): Promise<{ localMerge: LocalMerge | null; next: string }> {
    const repo = repoOfRow(this.store, this.context.projectDir, task);
    if (hasOrigin(repo.dir)) return { localMerge: null, next: `push ${task.branch} to origin; its pull request into ${repo.baseBranch} may then open, and one already open takes the push` };
    const notYet = (why: string) => ({ localMerge: null, next: `the repository has no remote, and task ${task.id} is not approved yet: ${why}` });
    // The freeze holds here too: approving is this repo's opening of a pull request.
    if (this.store.activeFreeze() !== null) return notYet("the project is frozen; once the Human unfreezes it, a pass or a waiver recorded again approves it");
    if (repo.baseBranch === null) return notYet(noBaseBranch(repo.name));
    if (task.branch === null || !worktreeReady({ ...task, state: IN_PROGRESS })) return notYet(`its worktree ${task.worktree ?? "(none)"} is missing`);
    try {
      const localMerge = await this.readyForLocalMerge(task, repo.dir, repo.baseBranch);
      return { localMerge, next: `the repository has no remote, so no pull request opens: task ${task.id} is approved, for the Human to merge locally as localMerge says` };
    } catch (error) {
      if (error instanceof HandlerError) return notYet(error.message);
      throw error;
    }
  }

  async waive(input: unknown): Promise<TaskWaiveResult> {
    const { store, actor } = this;
    const given = validateInput<{ id: string; reason: string }>("task_waive", taskWaiveSchema, input);
    const task = this.requireInReview(given.id, "there is no review to waive");
    const reason = given.reason.trim();
    const id = store.recordWaiver(actor, { taskId: task.id, commitSha: task.commitSha!, reason });
    const waiver = allTaskWaivers(store).find((each) => each.id === id)!;
    const mark = markReviewed(store, actor, repoOfRow(store, this.context.projectDir, task).dir, { taskId: task.id }, task.commitSha!, "waiver", reason);
    return { ...waiver, mark, ...(await this.afterCoverage(task)) };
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
   * commit the task is then at. Refuses,
   * recording why, when the rebase conflicts or its checks fail (the task reopens) or the patch
   * changed (the task stays in review at the rebased commit).
   */
  private async rebaseIfBaseMoved(task: Task, baseBranch: string): Promise<string> {
    const { store, actor, context } = this;
    const worktree = task.worktree!;
    const reviewed = task.commitSha!;
    const dir = repoOfRow(store, context.projectDir, task).dir;
    const tip = fetchedBase(dir, issueRemoteOf(readSettings(store), task.repo), baseBranch, `task ${task.id}`);
    if (isAncestor(worktree, tip, reviewed)) return reviewed;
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
        `the base branch ${baseBranch} at ${tip} already holds the change of task ${task.id}, so there is nothing to merge. The task is closed; its branch ${task.branch} is kept.${kept}`,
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
      undo();
      throw error;
    }
    const before = patchId(worktree, task.baseCommit!, reviewed);
    const after = patchId(worktree, tip, rebased);
    const stillReviewed = (): void => {
      const now = requireTask(store, task.id);
      if (now.state !== IN_REVIEW || now.commitSha !== reviewed) {
        const back = undo();
        throw new HandlerError("refused", `task ${task.id} changed while tmb rebased it (it is ${now.state} at ${now.commitSha}), so nothing was recorded. ${back ?? ""}`.trim());
      }
    };
    // A rebase the record does not take is undone, so the call can run again from the reviewed commit.
    const recordRebase = (work: () => void): void => {
      try {
        store.transaction(work);
      } catch (error) {
        undo();
        throw error;
      }
    };
    if (before === null || after === null || before !== after) {
      // The reviewed change is not what would be pushed, so the review does not carry over.
      recordRebase(() => {
        stillReviewed();
        store.updateTask(actor, task.id, { commitSha: rebased, baseCommit: tip });
      });
      throw new HandlerError(
        "refused",
        `rebasing task ${task.id} onto ${what} at ${tip} changed its patch, so the review of ${reviewed} does not carry over. The task stays in review at ${rebased}: start the reviewer again with the ${taskReviewLine(task.id)} line in its prompt.`,
      );
    }
    recordRebase(() => {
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
    return rebased;
  }

  /**
   * In a repo with no remote (trustmybot/tmb#183): brings the reviewed commit onto the local
   * base branch, then records the task ready, nothing pushed and no pull request.
   * The worktree goes and the branch stays, for the Human to merge locally.
   */
  private async readyForLocalMerge(given: Task, dir: string, baseBranch: string): Promise<LocalMerge> {
    const { store, actor } = this;
    const commit = await this.rebaseIfBaseMoved(given, baseBranch);
    const task = requireTask(store, given.id);
    const coveredBy = truestReviewOf(store, task).coveredBy;
    if (coveredBy === null) throw new HandlerError("refused", `task ${task.id} at ${commit} is no longer covered by a pass or a waiver; review it again`);
    store.updateTask(actor, task.id, { state: APPROVED, move: { cause: "passed_no_remote", causeRef: coveringRecordOf(store, task) }, pushResult: "skipped", pushDetail: `the repository has no remote named ${ORIGIN}` });
    moveIssues(store, lifecycleActor(actor), [task.issueId], "in_review", this.context.remoteIssues);
    removeTaskCheckout(store, task, dir, task.worktree!, null);
    return { dir, command: localMergeCommand(baseBranch, task.branch!), otherwise: endReadyLine("task", task.id) };
  }
}

// The operations as the operation table and task_close call them.
export const truestClose = (store: Store, actor: Actor, task: Task, context: OperationContext): Promise<TaskCloseResult> => new TruestService(store, actor, context).close(task);
export const taskReview = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<TaskReviewResult> => new TruestService(store, actor, context).review(input);
export const taskWaive = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<TaskWaiveResult> => new TruestService(store, actor, context).waive(input);
