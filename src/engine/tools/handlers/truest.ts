// Truest mode: every task is reviewed before its push. A task is cut from the base branch, and
// its close runs the checks and leaves it in review at that commit, with its worktree kept. The
// reviewer passes or fails that exact commit; a fail reopens the task for rework. Once a pass or
// a Human waiver covers the commit, the engine pushes the task's branch and opens its own pull
// request into the base branch. When the base branch moved since the task was cut, the engine
// rebases the reviewed commit first: an unchanged patch keeps its review once the checks pass
// again, a changed one needs a new review, and a conflict reopens the task.
import { runningName } from "../../platform/index.ts";
import { spawnSync } from "node:child_process";
import { gitFailure, runGit } from "../../platform/index.ts";
import { repoOfRow } from "../../workspace/index.ts";
import type { Actor, Review, Store, Task } from "../../record/index.ts";
import { CLOSED, endReadyLine, IN_REVIEW, type LocalMerge, localMergeCommand, OPEN, type OperationContext, READY, TRUEST } from "./common.ts";
import { openRunsOf } from "../../team/index.ts";
import { HandlerError } from "../errors.ts";
import { baseBranchTip, noBaseBranch } from "./features.ts";
import { hasOrigin, isAncestor, pushFeature, rebaseOnto, removeTaskCheckout, undoRebase } from "./fold.ts";
import { type InputSchema, NOT_BLANK, RECORD_ID, validateInput } from "../input.ts";
import { markRequiredOn, type MarkResult, markReviewed, trySendPendingMarks, waivedLine } from "./marks.ts";
import { type Finding, GH_PULL_REQUESTS, type PullRequests, type ReviewSummary, summaryOf, type Verdict } from "./reviews.ts";
import {
  type CheckRunOutcome,
  checkCommit,
  closeChecks,
  closeFindings,
  closeResult,
  committedHead,
  recordFindings,
  requireHeadAt,
  requireTask,
  type TaskCloseResult,
  worktreeReady,
} from "./tasks.ts";

const ORIGIN = "origin";
const PATCH_ID_TIMEOUT_MS = 60_000;
/** A Human waiver of one task's review at a commit; `carriedFrom` names the waiver a rebase carried to it. */
/** A waiver of a truest task's review; `by` is who waived it: the Human, the planner on the Human's ask, or tmb carrying one over a rebase. */
export type TaskWaiver = { id: string; task: string; commit: string; reason: string; by: Actor; at: string; carriedFrom: string | null };
/** A rebase that kept the patch, so the review of `from` holds for `to`. */
export type ReviewCarry = { id: string; task: string; from: string; to: string; at: string };

export type TruestReview = {
  /** The diff to review: from the commit the task was cut from to the task's commit. */
  from: string | null;
  to: string | null;
  reviews: ReviewSummary[];
  waivers: TaskWaiver[];
  carries: ReviewCarry[];
  /** Whether a pass or a waiver covers the task's commit, so its pull request may open. */
  covered: boolean;
  coveredBy: "review" | "waiver" | null;
  prUrl: string | null;
  /** The line a reviewer's start prompt carries for this task. */
  reviewLine: string;
};

/** The line that names a truest task to the reviewer. */
export function taskReviewLine(id: string): string {
  return `review_task=${id}`;
}

/**
 * The waiver a carried one came from, through every rebase it was carried over, so the reason and
 * who waived are the original's; a waiver carried by no rebase is its own.
 */
function firstOf(store: Store, waiver: TaskWaiver | undefined): TaskWaiver | undefined {
  const all = allTaskWaivers(store);
  let first = waiver;
  while (first?.carriedFrom != null) {
    const from: string = first.carriedFrom;
    const earlier = all.find((each) => each.id === from);
    if (earlier === undefined) break;
    first = earlier;
  }
  return first;
}

function allTaskWaivers(store: Store): TaskWaiver[] {
  return store
    .listWaivers()
    .filter((waiver) => waiver.taskId !== null)
    .map((waiver) => ({ id: waiver.id, task: waiver.taskId!, commit: waiver.commitSha, reason: waiver.reason, by: waiver.createdBy, at: waiver.createdAt, carriedFrom: waiver.carriedFrom }));
}

/** The carries over rebases: each review or waiver a rebase carried, from the commit it was on to the rebased one. */
function carriesOf(taskId: string, reviews: readonly Review[], waivers: readonly TaskWaiver[]): ReviewCarry[] {
  const reviewCommits = new Map(reviews.map((review) => [review.id, review.commitSha]));
  const waiverCommits = new Map(waivers.map((waiver) => [waiver.id, waiver.commit]));
  const carries = new Map<string, ReviewCarry>();
  for (const review of reviews) {
    const from = review.carriedFrom === null ? undefined : reviewCommits.get(review.carriedFrom);
    if (from && review.commitSha !== null) carries.set(`${from} ${review.commitSha}`, { id: review.id, task: taskId, from, to: review.commitSha, at: review.createdAt });
  }
  for (const waiver of waivers) {
    const from = waiver.carriedFrom === null ? undefined : waiverCommits.get(waiver.carriedFrom);
    const key = `${from} ${waiver.commit}`;
    if (from && !carries.has(key)) carries.set(key, { id: waiver.id, task: taskId, from, to: waiver.commit, at: waiver.at });
  }
  return [...carries.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

type TaskCoverage = { reviews: Review[]; waivers: TaskWaiver[]; carries: ReviewCarry[] };

/** Every task waiver in the record, read once for many tasks. */
type AuditCoverage = { waivers: TaskWaiver[] };

function auditCoverage(store: Store): AuditCoverage {
  return { waivers: allTaskWaivers(store) };
}

function coverageRecords(store: Store, taskId: string, audits: AuditCoverage = auditCoverage(store)): TaskCoverage {
  const reviews = store.listTaskReviews(taskId);
  const waivers = audits.waivers.filter((waiver) => waiver.task === taskId);
  return { reviews, waivers, carries: carriesOf(taskId, reviews, waivers) };
}

/**
 * What lets one task's `commit` through: a Human waiver on it, the newest review on it being a
 * pass, or a waiver or a review a rebase carried to it. A waiver is the Human's call, so a later
 * fail does not undo it; a fail on a commit undoes a pass or a waiver carried to it.
 */
function coverageAt(records: TaskCoverage, commit: string): "review" | "waiver" | null {
  const onCommit = (carried: boolean) => ({
    waived: records.waivers.some((waiver) => waiver.commit === commit && (waiver.carriedFrom !== null) === carried),
    newest: records.reviews.filter((review) => review.commitSha === commit && (review.carriedFrom !== null) === carried).at(-1),
  });
  const own = onCommit(false);
  if (own.waived) return "waiver";
  if (own.newest !== undefined) return own.newest.verdict === "pass" ? "review" : null;
  const carried = onCommit(true);
  if (carried.waived) return "waiver";
  if (carried.newest !== undefined) return carried.newest.verdict === "pass" ? "review" : null;
  return null;
}

export function truestReviewOf(store: Store, task: Task): TruestReview {
  const records = coverageRecords(store, task.id);
  const coveredBy = task.commitSha === null || task.state === OPEN ? null : coverageAt(records, task.commitSha);
  return {
    from: task.baseCommit,
    to: task.state === OPEN ? null : task.commitSha,
    reviews: records.reviews.map(summaryOf),
    waivers: records.waivers,
    carries: records.carries,
    covered: coveredBy !== null,
    coveredBy,
    prUrl: task.prUrl,
    reviewLine: taskReviewLine(task.id),
  };
}

/** Every commit of a truest task that a pass, a waiver or a carried pass covers: the push gate lets these through. */
export function truestCoveredCommits(store: Store): string[] {
  const commits = new Set<string>();
  const audits = auditCoverage(store);
  for (const task of store.listTasks()) {
    if (task.reviewMode !== TRUEST) continue;
    const records = coverageRecords(store, task.id, audits);
    const candidates = new Set([
      ...records.reviews.map((review) => review.commitSha).filter((sha): sha is string => sha !== null),
      ...records.waivers.map((waiver) => waiver.commit),
      ...records.carries.map((carry) => carry.to),
    ]);
    for (const commit of candidates) if (coverageAt(records, commit) !== null) commits.add(commit);
  }
  return [...commits];
}

/**
 * Every commit that is a truest task's work: from the commit the task was cut from to its
 * branch and to each commit of it the record names (a rebase leaves the reviewed one behind).
 * The push gate holds these to review on any branch; a commit of no task it lets through.
 */
export function truestTaskCommits(store: Store, projectDir: string, repo: string | null = null): Set<string> {
  const commits = new Set<string>();
  const audits = auditCoverage(store);
  // Only the tasks cut in the repo at projectDir: another repo's commits are not in its git.
  for (const task of store.listTasks().filter((each) => each.repo === repo)) {
    // A closed task's branch is on origin with its pull request, its commits covered, so only live tasks are listed.
    if (task.reviewMode !== TRUEST || task.baseCommit === null || task.state === CLOSED) continue;
    const records = coverageRecords(store, task.id, audits);
    const tips = [
      task.branch === null ? null : `refs/heads/${task.branch}`,
      task.commitSha,
      ...records.reviews.map((review) => review.commitSha),
      ...records.waivers.map((waiver) => waiver.commit),
      ...records.carries.flatMap((carry) => [carry.from, carry.to]),
    ].filter((tip): tip is string => tip !== null && runGit(projectDir, ["rev-parse", "--verify", "--quiet", `${tip}^{commit}`]).ok);
    if (tips.length === 0) continue;
    const listed = runGit(projectDir, ["rev-list", "--no-merges", ...new Set(tips), "--not", task.baseCommit]);
    if (listed.ok) for (const sha of listed.stdout.split("\n")) if (sha !== "") commits.add(sha);
  }
  return commits;
}

/**
 * The commit a truest task is cut from: the base branch as origin holds it, fetched first, so
 * the task's pull request carries only the task's own work. The local base branch when there is
 * no origin, or origin does not have it.
 */
export function truestBase(projectDir: string, baseBranch: string, cutting: string): string {
  if (baseBranch.startsWith("-")) return baseBranchTip(projectDir, baseBranch, cutting);
  if (runGit(projectDir, ["remote", "get-url", ORIGIN]).ok) {
    const remoteRef = `refs/remotes/${ORIGIN}/${baseBranch}`;
    // A failed fetch, offline say, leaves the copy as it was; the engine works with no network.
    runGit(projectDir, ["fetch", "--quiet", ORIGIN, `+refs/heads/${baseBranch}:${remoteRef}`], { GIT_TERMINAL_PROMPT: "0" });
    const remote = runGit(projectDir, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`]);
    if (remote.ok) return remote.stdout;
  }
  return baseBranchTip(projectDir, baseBranch, cutting);
}

// --- task_review --------------------------------------------------------------------------

const FINDING_ITEM = { type: "string", pattern: NOT_BLANK } as const;

export const taskReviewSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The id of the task you reviewed, from the review_task=<id> line of your prompt.", pattern: RECORD_ID },
    commit: {
      type: "string",
      description: "The commit you reviewed the task at: the one its brief shows. A review counts only for that commit.",
      pattern: "^[0-9a-fA-F]{7,64}$",
    },
    verdict: { type: "string", description: "pass when no finding blocks, fail when one does.", enum: ["pass", "fail"] },
    blocking: {
      type: "array",
      description: "Each blocking finding: file and line and the concrete failure scenario. A fail names at least one; a pass names none.",
      items: FINDING_ITEM,
    },
    notes: { type: "array", description: "Each finding that does not block, or that was already on the base, in the same form.", items: FINDING_ITEM },
  },
  required: ["id", "commit", "verdict"],
  additionalProperties: false,
};

export type TaskReviewResult = { review: ReviewSummary; task: string; state: string; covered: boolean; next: string; mark: MarkResult };
/** A waiver as task_waive records it, with what became of its mark on GitHub. */
export type TaskWaiveResult = TaskWaiver & { mark: MarkResult };

type TaskReviewInput = { id: string; commit: string; verdict: Verdict; blocking?: string[]; notes?: string[] };

// --- task_waive ---------------------------------------------------------------------------

export const taskWaiveSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The task's id.", pattern: RECORD_ID },
    reason: { type: "string", description: "Why the review is waived, kept in the record.", pattern: NOT_BLANK },
  },
  required: ["id", "reason"],
  additionalProperties: false,
};

// --- task_pr ------------------------------------------------------------------------------

export const taskPrSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The task's id.", pattern: RECORD_ID },
    title: { type: "string", description: "The pull request's title.", pattern: NOT_BLANK },
    body: { type: "string", description: "The pull request's description; tmb adds how the review went." },
  },
  required: ["id", "title"],
  additionalProperties: false,
};

export type TaskPrResult = {
  task: string;
  /** The pull request's address; null in a repo with no remote, where none opens. */
  url: string | null;
  /** Set in a repo with no remote: the task is ready, and the Human merges its branch locally with these commands, in `dir`. */
  localMerge: LocalMerge | null;
  base: string;
  branch: string;
  commit: string;
  coveredBy: "review" | "waiver";
  /** Set when the base branch had moved: the commit the task was rebased onto, with its review carried over. */
  rebasedOnto: string | null;
  push: string;
  /** Whether the base branch's protection requires the mark; null when not known or origin is no GitHub repository. */
  markRequired: boolean | null;
  cleanupProblems: string[];
  /** What the cleanup dropped with the task's worktree: files git ignores, one line. */
  cleanedUp: string[];
};

/** The stable patch id of the change from `from` to `to`, which a rebase that only moves the change keeps. */
function patchId(cwd: string, from: string, to: string): string | null {
  const diff = runGit(cwd, ["diff", "--binary", "--no-color", from, to]);
  if (!diff.ok) return null;
  if (diff.stdout === "") return "";
  const result = spawnSync("git", ["patch-id", "--stable"], { cwd, input: `${diff.stdout}\n`, encoding: "utf8", timeout: PATCH_ID_TIMEOUT_MS });
  if (result.error || result.status !== 0) return null;
  return result.stdout.trim().split(/\s+/)[0] ?? null;
}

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
    const head = committedHead(task, store);
    const commands = closeChecks(store, task);
    const runs: CheckRunOutcome[] = [await checkCommit(store, actor, task, head, commands, context)];
    const repo = repoOfRow(store, context.projectDir, task);
    const findings = closeFindings(task, head, repo.dir);
    const baseCommit = movedBase(task, head, repo.dir, repo.baseBranch);
    store.transaction(() => {
      if (requireTask(store, task.id).state !== OPEN) throw new HandlerError("refused", `task ${task.id} was closed while its checks ran`);
      requireHeadAt(worktree, head);
      store.updateTask(actor, task.id, { state: IN_REVIEW, commitSha: head, ...(baseCommit === null ? {} : { baseCommit }) });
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
    const findings: Finding[] = [...blocking.map((text) => ({ text, blocking: true })), ...notes.map((text) => ({ text, blocking: false }))];
    const reviewId = store.transaction(() => {
      // The review names the run that wrote it: this host's oldest open reviewer run, or any open one.
      const run = openRunsOf(store, actor.host)[0] ?? store.openRuns("reviewer")[0]!;
      const id = store.appendReview(actor, { target: { kind: "commit", ref: task.id }, verdict: given.verdict, findings, commitSha: task.commitSha, runId: run.id });
      // A fail sends the work back: the task reopens in the same worktree for its worker.
      if (given.verdict === "fail") store.updateTask(actor, task.id, { state: OPEN });
      return id;
    });
    const review = summaryOf(store.listTaskReviews(task.id).find((each) => each.id === reviewId)!);
    const mark = markReviewed(store, actor, dir, { taskId: task.id }, task.commitSha!, given.verdict, blocking.length);
    const covered = given.verdict === "pass";
    const next = covered
      ? hasOrigin(dir)
        ? `the pull request may open: the planner calls task_pr for task ${task.id}`
        : `the repository has no remote, so no pull request opens: the planner calls task_pr for task ${task.id}, which records it ready for the Human to merge locally`
      : `task ${task.id} is open again: the planner starts a worker on it with the task_id=${task.id} line to rework each blocking finding, and its close sends it back to review`;
    return { review, task: task.id, state: covered ? IN_REVIEW : OPEN, covered, next, mark };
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
    // A ready task (a repo with no remote) may ask again: for the merge command, or for its pull request once a remote was added.
    const asked = requireTask(store, given.id);
    const wasReady = asked.state === READY && asked.reviewMode === TRUEST;
    let task = wasReady ? asked : this.requireInReview(given.id, "its pull request does not open");
    const repo = repoOfRow(store, this.context.projectDir, task);
    const dir = repo.dir;
    const baseBranch = repo.baseBranch;
    if (baseBranch === null) throw new HandlerError("refused", noBaseBranch(repo.name));
    if (wasReady && task.branch === null) throw new HandlerError("refused", `task ${task.id} has no branch, so tmb has nothing to bring onto the base branch`);
    if (!wasReady && (!worktreeReady({ ...task, state: OPEN }) || task.branch === null)) {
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

    // git's pre-push hook judges this push like any other, so the record must already cover the commit.
    const push = pushFeature(dir, task.branch!, actor);
    store.updateTask(actor, task.id, { pushResult: push.result, pushDetail: push.detail });
    if (push.result !== "pushed") throw new HandlerError("refused", `the pull request of task ${task.id} needs its branch on origin, and the push did not happen: ${push.detail}`);
    // The push puts the reviewed commit on GitHub, so a mark GitHub refused before can be sent now.
    trySendPendingMarks(store, actor, dir);
    const how =
      coveredBy === "review"
        ? `Reviewed by the tmb reviewer: pass at ${review.to}${onto === null ? "" : `, carried to ${commit} by a rebase onto ${onto} that kept the patch`}.`
        : waivedLine(String(review.to), firstOf(store, review.waivers.filter((waiver) => waiver.commit === review.to).at(-1)));
    const body = [given.body?.trim() ?? "", how].filter((part) => part !== "").join("\n\n");
    let opened = this.pullRequests.open(dir, ["--base", baseBranch, "--head", task.branch!, "--title", given.title, "--body", body]);
    if (!opened.ok) {
      // An earlier task_pr may have opened it before failing: that pull request is this task's.
      const existing = this.pullRequests.existing(dir, task.branch!);
      if (existing !== null) opened = { ok: true, url: existing };
    }
    if (!opened.ok) throw new HandlerError("refused", `${task.branch} was pushed to origin, but its pull request did not open: ${opened.why}`);
    store.updateTask(actor, task.id, { state: CLOSED, prUrl: opened.url });

    // The branch stays, on origin and here, for the pull request; only the worktree goes (a ready task's went already).
    const cleanup = wasReady || task.worktree === null ? { problems: [], dropped: [] } : removeTaskCheckout(dir, task.worktree, null);
    const markRequired = markRequiredOn(dir, baseBranch);
    return { task: task.id, url: opened.url, localMerge: null, base: baseBranch, branch: task.branch!, commit, coveredBy, rebasedOnto: onto, push: push.detail, cleanupProblems: cleanup.problems, cleanedUp: cleanup.dropped, markRequired };
  }

  private requireInReview(id: string, doing: string): Task {
    const task = requireTask(this.store, id);
    if (task.reviewMode !== TRUEST) {
      throw new HandlerError("refused", `task ${id} was started in agile mode, so it is reviewed with its feature branch, not on its own`);
    }
    if (task.state !== IN_REVIEW) {
      const why = task.state === OPEN ? "its work is not closed yet: task_close runs its checks first" : `it is ${task.state}`;
      throw new HandlerError("refused", `task ${id} is not in review, so ${doing}: ${why}`);
    }
    return task;
  }

  /** Reopens the task for its worker and refuses with `why`, saying so. */
  private reopenAndRefuse(task: Task, why: string): never {
    this.store.updateTask(this.actor, task.id, { state: OPEN });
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
      if (error instanceof HandlerError) this.reopenAndRefuse(task, error.message);
      throw error;
    }
    const undo = (): string => undoRebase(worktree, rebased, reviewed) ?? `The worktree is back at ${reviewed}, as it was.`;
    if (rebased === tip) {
      // Nothing is left to bring: the task is done without a pull request, and its files are free again.
      undo();
      store.updateTask(actor, task.id, { state: CLOSED });
      const kept = removeTaskCheckout(dir, worktree, null).problems.map((problem) => ` Not cleaned up: ${problem}.`).join("");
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
        this.reopenAndRefuse(task, `${error.message}\n${back} Rebase it onto ${tip} in its worktree and make the checks pass there.`);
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
          target: { kind: "commit", ref: task.id },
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
    store.updateTask(actor, task.id, { state: READY, pushResult: "skipped", pushDetail: `the repository has no remote named ${ORIGIN}` });
    const cleanup = removeTaskCheckout(dir, task.worktree!, null);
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

/**
 * The newer base a worker rebased the task onto, so the reviewer's diff holds the task's own work
 * only: where the task's commit leaves the base branch's newest commit, when that is past the
 * commit the task was cut from. Null when the task still leaves the base where it was cut.
 */
function movedBase(task: Task, head: string, projectDir: string, baseBranch: string | null): string | null {
  if (baseBranch === null || task.baseCommit === null) return null;
  const tip = truestBase(projectDir, baseBranch, `task ${task.id}`);
  const meet = runGit(projectDir, ["merge-base", head, tip]);
  if (!meet.ok || meet.stdout === task.baseCommit) return null;
  return isAncestor(projectDir, task.baseCommit, meet.stdout) ? meet.stdout : null;
}

// The operations as the operation table and task_close call them.
export const truestClose = (store: Store, actor: Actor, task: Task, context: OperationContext): Promise<TaskCloseResult> => new TruestService(store, actor, context).close(task);
export const taskReview = (store: Store, actor: Actor, input: unknown, context: OperationContext): TaskReviewResult => new TruestService(store, actor, context).review(input);
export const taskWaive = (store: Store, actor: Actor, input: unknown, context: OperationContext): TaskWaiveResult => new TruestService(store, actor, context).waive(input);
export const taskPr = (store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<TaskPrResult> => new TruestService(store, actor, context).pr(input);
