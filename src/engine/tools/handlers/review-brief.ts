// A feature branch's review brief: where it leaves the base branch, its tip, each task's commits
// as the groups to review in, its reviews and waivers, and whether one covers the tip. The reviewer
// reviews in a worktree of its own, detached at the tip, which feature_brief hands it.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { gitFailure, PROJECT_DIR_NAME, runGit } from "../../platform/index.ts";
import { type Feature, type Review, type Store, featureDependencies } from "../../record/index.ts";
import { keepOnChangedLines, reviewChange } from "../../rules/index.ts";
import { isProseOrImage, issueRemoteOf, readSettings, sharedFoldersOf } from "../../workspace/index.ts";
import { holdsPush } from "./fold.ts";
import { ABANDONED, APPROVED, docOf, DONE, FEATURE_OPEN, type OperationContext, PR_OPEN, REVIEW_STRATEGIES } from "./common.ts";
import { SharedFolders } from "../../workspace/index.ts";
import { addDetachedWorktree, cleanDetachedWorktreeAt, type DetachedWorktree, removeDetachedWorktree } from "./detached-worktree.ts";
import { shortTaskId, specOf, WORKTREES_DIR } from "./task-brief.ts";
import type { CheckCommandResult } from "../../gates/index.ts";
import { HandlerError } from "../errors.ts";
import { featureDir, featureTip, knownBase } from "./feature-branches.ts";
import { isAncestor } from "./fold.ts";
import { type BaseMerge, type BriefCheck, type FeatureBrief, type FeatureReviewRange, type ReviewGroup, summaryOf } from "./review-inputs.ts";
import { answersOf } from "./questions.ts";
import { rulesRecordOf, toolCatalogOf } from "./rules-record.ts";
import { allWaivers, coverageAt } from "./review-coverage.ts";

/** The line that names a feature branch to the reviewer. */
export function reviewLine(name: string): string {
  return `feature=${name}`;
}

/**
 * The feature branch name a reviewer's start prompt names with its reviewLine, or null when it
 * names none. A name runs to the next space; a trailing full stop is the sentence's, since git
 * refuses a branch name that ends in one.
 */
export function featureNameInPrompt(prompt: string): string | null {
  const match = /(?<![0-9A-Za-z_])feature=(\S+)/u.exec(prompt);
  const name = match ? match[1]!.replace(/\.+$/u, "") : "";
  return name === "" ? null : name;
}

/**
 * Each closed task's commits on the branch, in the order they landed: along the branch's own line
 * of commits from where it leaves the base branch. A merge of the base branch starts the next
 * group after it, so no group shows the base's changes as the task's.
 */
function groupsOf(store: Store, projectDir: string, feature: Feature, mergeBase: string, tip: string): ReviewGroup[] {
  const listed = runGit(projectDir, ["rev-list", "--reverse", "--first-parent", "--parents", `${mergeBase}..${tip}`]);
  const lines = listed.ok ? listed.stdout.split("\n").filter((line) => line !== "").map((line) => line.split(" ")) : [];
  const tasks = new Map(
    store
      .listFeatureTasks(feature.id)
      .filter((task) => task.commitSha !== null)
      .map((task) => [task.commitSha!, task]),
  );
  const landed = lines.flatMap(([sha]) => tasks.get(sha!)?.id ?? []);
  const answers = answersOf(store, landed);
  let from = lines[0]?.[1] ?? mergeBase;
  const groups: ReviewGroup[] = [];
  for (const [sha, ...parents] of lines) {
    const task = tasks.get(sha!);
    if (task !== undefined) {
      groups.push({ task: task.id, title: task.title, kind: task.kind, from, to: sha!, ...docOf(store, task), ...answers.get(task.id) });
      from = sha!;
    } else if (parents.length > 1) {
      // A merge of the base branch: what came in with it is the base's, not the next task's.
      from = sha!;
    }
  }
  return groups;
}

/** The branch's review strategy, the stricter of the one the planner last opened and the strictest its tasks pick, with that opening and each pick; an abandoned task's counts for nothing. */
export function reviewPicksOf(store: Store, feature: Feature): FeatureBrief["review"] {
  const tasks = store
    .listFeatureTasks(feature.id)
    .filter((task) => task.state !== ABANDONED)
    .flatMap((task) => {
      const { review } = specOf(task);
      return review === undefined ? [] : [{ task: task.id, ...review }];
    });
  const value = feature.openedReview;
  const strictest = Math.max(0, ...[...tasks.map((pick) => pick.value), value ?? ""].map((each) => (REVIEW_STRATEGIES as readonly string[]).indexOf(each)));
  const opened = value === null ? {} : { opened: { value, why: `the planner opened a ${value} review of this branch last; it holds at each later tip until the planner opens another, and never lowers a task's pick` } };
  return { value: REVIEW_STRATEGIES[strictest]!, ...opened, tasks };
}

/** The most check rows feature_brief lists, so they stay within the tool's answer cap. */
export const BRIEF_CHECKS_CAP = 30;

/**
 * Each distinct command's newest ended run over the branch's closed tasks, not the abandoned ones:
 * rows at the tip first, then newest first, at most BRIEF_CHECKS_CAP. uncheckedTip reads every run,
 * not only the rows listed.
 */
export function checksOf(store: Store, feature: Feature, tip: string): Pick<FeatureBrief, "checks" | "checksLeftOut" | "uncheckedTip"> {
  // Oldest end first, a tie by id, so a command's later run replaces its earlier one.
  const runs = store
    .listFeatureTasks(feature.id)
    .filter((task) => task.commitSha !== null && task.state !== ABANDONED)
    .flatMap((task) => store.listCheckRuns(task.id))
    .filter((run) => run.endedAt !== null)
    .sort((a, b) => a.endedAt!.localeCompare(b.endedAt!) || a.id.localeCompare(b.id));
  const newest = new Map<string, BriefCheck>();
  for (const run of runs) {
    for (const { command, status } of run.commands as CheckCommandResult[]) {
      // Deleted first, so the map's order stays oldest to newest.
      newest.delete(command);
      newest.set(command, { command, result: status, commit: run.commitSha, atTip: run.commitSha === tip });
    }
  }
  const rows = [...newest.values()].reverse().sort((a, b) => Number(b.atTip) - Number(a.atTip));
  const leftOut = rows.length - BRIEF_CHECKS_CAP;
  return {
    checks: rows.slice(0, BRIEF_CHECKS_CAP),
    ...(leftOut > 0 ? { checksLeftOut: leftOut } : {}),
    ...(runs.some((run) => run.commitSha === tip) ? {} : { uncheckedTip: `The commit under review, ${tip}, is not a checked one: no recorded check run of the branch's closed tasks ran on it.` }),
  };
}

/** The tip of the feature's base branch (knownBase), without fetching. */
function baseOf(store: Store, dir: string, feature: Feature): string {
  return knownBase(dir, issueRemoteOf(readSettings(store), feature.repo), feature.baseBranch, `the feature branch ${feature.name}`);
}

/**
 * Where the branch leaves its base branch (baseOf), so a commit made on the local base branch and
 * never pushed is part of the diff the reviewer sees; the commit it was cut at when that cannot be read.
 */
export function mergeBaseOf(store: Store, dir: string, feature: Feature, tip: string): string {
  try {
    return heldBaseOf(store, dir, feature, tip, "its merge base is not known");
  } catch {
    return feature.baseCommit;
  }
}

/** The commit of its base branch that `tip` holds, wherever the base went since. `doing` names what was refused. A base git cannot read refuses with why. */
export function heldBaseOf(store: Store, dir: string, feature: Feature, tip: string, doing: string): string {
  const base = baseOf(store, dir, feature);
  const merged = runGit(dir, ["merge-base", base, tip]);
  if (merged.ok) return merged.stdout;
  throw new HandlerError("refused", `git finds no commit that the feature branch ${feature.name} at ${tip} shares with its base branch ${feature.baseBranch} (${base}), so ${doing}: ${gitFailure(merged)}`);
}

/**
 * The tip of the feature's base branch, refusing when `tip` does not hold it; the brief's holdsBase
 * reads it the same way. `doing` names what was refused. A base git cannot read refuses with why.
 */
export function requireTipHoldsBase(store: Store, dir: string, feature: Feature, tip: string, doing: string): string {
  const base = baseOf(store, dir, feature);
  if (isAncestor(dir, base, tip)) return base;
  throw new HandlerError(
    "refused",
    `the feature branch ${feature.name} at ${tip} does not hold the tip of its base branch ${feature.baseBranch} (${base}), so ${doing}. Merge ${feature.baseBranch} into ${feature.name}${holdsPush(store, feature) ? ", and push it only once a pass or a waiver covers the new tip" : " and push it"}, then the branch is reviewed at its new tip`,
  );
}

/** That `tip` does not hold the tip of the feature's base branch, and what that asks before the pull request, or, with `moved` false, why git cannot say; null when it holds it. */
export function behindBase(store: Store, dir: string, feature: Feature, tip: string): { moved: boolean; why: string } | null {
  try {
    const base = baseOf(store, dir, feature);
    if (isAncestor(dir, base, tip)) return null;
    return { moved: true, why: `${tip} does not hold the tip of the base branch ${feature.baseBranch} (${base}): fetch ${feature.baseBranch}, merge it into ${feature.name}, and open the pull request only once the new tip is reviewed` };
  } catch (error) {
    if (error instanceof HandlerError) return { moved: false, why: error.message };
    throw error;
  }
}

/**
 * Refuses a review of `feature` while a task on it is not done or abandoned: the reviewer reads the
 * whole branch once, when its work is done, never mid-way. `doing` names what was refused, and `then` what the planner does after.
 */
export function refuseReviewWithOpenTasks(store: Store, feature: Feature, doing: string, then: string): void {
  const open = store.listFeatureTasks(feature.id).filter((task) => task.state !== DONE && task.state !== ABANDONED);
  if (open.length === 0) return;
  throw new HandlerError(
    "refused",
    `${open.length} task(s) on ${feature.name} are not done or abandoned (${open.map((task) => `${task.id} ${task.state}`).join(", ")}), so ${doing}: the branch is reviewed once its work is done, never mid-way. The planner closes or abandons each one, then ${then}`,
  );
}

/**
 * The merges of the base branch on the branch's first-parent line in `from`..`to`, oldest first: a
 * merge whose other parent `base` holds, the base branch's tip, or `mergeBase` when it is unknown.
 */
function baseMergesIn(dir: string, from: string, to: string, base: string): BaseMerge[] {
  const listed = runGit(dir, ["rev-list", "--reverse", "--first-parent", "--parents", `${from}..${to}`]);
  if (!listed.ok) return [];
  return listed.stdout
    .split("\n")
    .map((line) => line.split(" "))
    .filter((commits) => commits.length > 2)
    .flatMap(([commit, , ...others]) => others.filter((other) => isAncestor(dir, other, base)).map((other) => ({ commit: commit!, base: other })));
}

/** What keeps a list of changed files whole whatever git settings the repo or the user has, as one that hides submodules. */
const WHOLE_LIST = ["--no-renames", "--ignore-submodules=none", "--no-relative", "-z"];

/** Git's file modes of a path that does not exist on a side, and the start of an ordinary file's; a symlink's or a submodule's is neither. */
const [NO_FILE_MODE, ORDINARY_FILE_MODE] = ["000000", "100"];

/** The paths `from`..`to` changes, a rename as its two paths, each with whether it is an ordinary file on each side it exists; empty when git cannot say. */
function entriesChanged(dir: string, from: string, to: string): { file: string; isOrdinary: boolean }[] {
  const diff = runGit(dir, ["diff", "--raw", ...WHOLE_LIST, from, to, "--"]);
  if (!diff.ok) return [];
  // Each entry is two fields: ":<old mode> <new mode> <old id> <new id> <status>", then the path.
  return [...diff.stdout.matchAll(/:(\d+) (\d+) [^\0]*\0([^\0]+)\0/gu)].map(([, before, after, file]) => ({
    file: file!,
    isOrdinary: [before!, after!].every((mode) => mode === NO_FILE_MODE || mode.startsWith(ORDINARY_FILE_MODE)),
  }));
}

/** The paths of entriesChanged. */
function filesChanged(dir: string, from: string, to: string): string[] {
  return entriesChanged(dir, from, to).map(({ file }) => file);
}

/**
 * Whether `feature` changes only docs at `tip`: its diff from the base commit it holds is not empty, and every path in it
 * is prose or an image and an ordinary file, never a symlink or a submodule. Its review is then the doc review alone. False when git cannot say what changed.
 */
export function docsOnlyAt(store: Store, dir: string, feature: Feature, tip: string): boolean {
  let base: string;
  try {
    base = heldBaseOf(store, dir, feature, tip, "what it changes is not known");
  } catch (error) {
    if (error instanceof HandlerError) return false;
    throw error;
  }
  const entries = entriesChanged(dir, base, tip);
  return entries.length > 0 && entries.every(({ file, isOrdinary }) => isOrdinary && isProseOrImage(file));
}

/**
 * The paths a merge changed itself: where it differs from the automatic merge of its parents, which
 * is every conflict resolution and every edit made in the merge. When git cannot show that (an
 * octopus merge, or a git before 2.36), every path the merge brought to its first parent.
 */
function mergeOwnFiles(dir: string, merge: string): string[] {
  const octopus = runGit(dir, ["rev-parse", "--verify", "--quiet", `${merge}^3`]).ok;
  const shown = octopus ? null : runGit(dir, ["show", "--remerge-diff", "--name-only", ...WHOLE_LIST, "--format=", merge]);
  return shown?.ok ? shown.stdout.split("\0").filter((file) => file !== "") : filesChanged(dir, `${merge}^1`, merge);
}

/** The newest recorded review, pass or fail, whose commit is an ancestor of the tip and not the tip itself; with one, a review at `tip` is a later round. */
export function lastReviewBefore(dir: string, reviews: readonly Review[], tip: string): Review | undefined {
  return reviews.filter((review) => review.commitSha !== "" && review.commitSha !== tip && isAncestor(dir, review.commitSha, tip)).at(-1);
}

/**
 * What a review of the branch at `tip` judges. A later review reads from the commit of
 * lastReviewBefore; with none, the first review reads from `mergeBase`. A review whose commit left the tip's history, as after a
 * rebase, is ignored. A waiver is no review, so it never moves the start. The branch's own change
 * is what both from..to and mergeBase..to change: `files` holds the paths both change and what each
 * base merge changed itself (mergeOwnFiles), which either diff alone can miss, and
 * `baseMerges` the merges of the base branch (`base`, its tip, or null when unknown) whose commits are left out.
 */
export function reviewRangeOf(dir: string, reviews: readonly Review[], mergeBase: string, tip: string, base: string | null): FeatureReviewRange {
  const last = lastReviewBefore(dir, reviews, tip);
  if (last !== undefined) {
    const from = last.commitSha;
    const baseMerges = baseMergesIn(dir, from, tip, base ?? mergeBase);
    const ownFiles = new Set(filesChanged(dir, mergeBase, tip));
    const files = [...new Set([...filesChanged(dir, from, tip).filter((file) => ownFiles.has(file)), ...baseMerges.flatMap((merge) => mergeOwnFiles(dir, merge.commit))])].sort();
    const merged =
      baseMerges.length === 0
        ? ""
        : ` ${baseMerges.length === 1 ? "A merge" : `${baseMerges.length} merges`} of the base branch (${baseMerges.map((merge) => merge.commit.slice(0, 12)).join(", ")}) lie in that range: the base's own commits it brought in are not the branch's work, so the files leave out those only the base changed, and keep each merge's own changes: its conflict resolutions and any edit made in it.`;
    return {
      from,
      to: tip,
      round: "later",
      why: `A ${last.verdict} was recorded at ${from.slice(0, 12)}, an ancestor of the tip, so this later review reads the commits since that verdict, and what a carried checklist item names.${merged}`,
      baseMerges,
      files,
    };
  }
  const why =
    !reviews.some((review) => review.commitSha !== "" && review.commitSha !== tip)
      ? "No earlier review of this branch is recorded, so this first review reads from where the branch leaves its base branch to the tip."
      : "No recorded review's commit is an ancestor of the tip, as after a rebase, so this review reads from where the branch leaves its base branch to the tip, as a first one does.";
  return { from: mergeBase, to: tip, round: "first", why, baseMerges: [], files: filesChanged(dir, mergeBase, tip) };
}

/**
 * The doc review of the lines `range` changed, as task_close runs it on a task's commit, with the
 * same tool catalog and record; with a base merge in the range, only on lines mergeBase..to changed too. Information for the reviewer: never a refusal. A review that cannot
 * run leaves the findings empty and says why.
 */
export function docReviewOf(store: Store, dir: string, range: FeatureReviewRange, mergeBase: string, context: OperationContext): Pick<FeatureBrief, "docFindings" | "docReviewProblem"> {
  try {
    const findings = reviewChange({ dir, base: range.from, head: range.to, tools: () => toolCatalogOf(context, "feature_brief's doc review"), record: rulesRecordOf(store) }) ?? [];
    // A base merge in the range brings the base's lines in: only lines the branch itself changed since mergeBase are its own.
    return { docFindings: range.baseMerges.length === 0 ? findings : keepOnChangedLines(findings, dir, mergeBase, range.to) };
  } catch (error) {
    return { docFindings: [], docReviewProblem: `the doc review of ${range.from.slice(0, 12)}..${range.to.slice(0, 12)} could not run: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * The brief of a feature branch less its review range and check results, which only feature_brief
 * reads, so a session start never pays for their git and record lookups; `projectDir` is the project's folder, and git runs in the feature's repo.
 */
export function featureBriefOf(store: Store, projectDir: string, feature: Feature): Omit<FeatureBrief, "reviewRange" | "checks" | "checksLeftOut" | "uncheckedTip" | "tests" | "reviewLine"> & { reviewLine: string } {
  const dir = featureDir(store, projectDir, feature);
  const tip = featureTip(dir, feature);
  const reviews = store.listFeatureReviews(feature.id);
  const waivers = allWaivers(store).filter((waiver) => waiver.featureId === feature.id);
  const mergeBase = mergeBaseOf(store, dir, feature, tip);
  let base: string | null = null;
  try {
    base = baseOf(store, dir, feature);
  } catch {
    // A base branch git cannot read leaves the brief without it.
  }
  const coveredBy = coverageAt(reviews, waivers, tip);
  return {
    name: feature.name,
    state: feature.state,
    repo: feature.repo,
    baseBranch: feature.baseBranch,
    baseCommit: feature.baseCommit,
    mergeBase,
    tip,
    base,
    holdsBase: base !== null && isAncestor(dir, base, tip),
    review: reviewPicksOf(store, feature),
    groups: groupsOf(store, dir, feature, mergeBase, tip),
    reviews: reviews.map(summaryOf),
    waivers: waivers.map(({ featureId: _, ...waiver }) => waiver),
    covered: coveredBy !== null,
    coveredBy,
    prUrl: feature.prUrl,
    reviewLine: reviewLine(feature.name),
    dependsOn: featureDependencies(store, feature),
  };
}

/** The start of a review worktree's folder name, beside the tasks' worktrees, which no task's name takes. */
export const REVIEW_WORKTREE_PREFIX = "review-";

/**
 * Where a review worktree of a feature branch goes: one per branch, named by the end of its id, and
 * beside it one per host that reports to a panel review, `reportHost`, named by the host too.
 */
export function reviewWorktreePath(projectDir: string, feature: Feature, reportHost?: string): string {
  return path.join(projectDir, PROJECT_DIR_NAME, WORKTREES_DIR, `${REVIEW_WORKTREE_PREFIX}${shortTaskId(feature.id)}${reportHost === undefined ? "" : `-${reportHost}`}`);
}

/** The review worktrees of a feature branch on disk, its ordinary one and its panel reviewers', whichever panel they are of. */
export function reviewWorktreesOf(projectDir: string, feature: Feature): string[] {
  const ordinary = reviewWorktreePath(projectDir, feature);
  const folder = path.dirname(ordinary);
  const name = path.basename(ordinary);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((each) => each === name || each.startsWith(`${name}-`)).sort().map((each) => path.join(folder, each));
}

/** Whether a feature branch takes a review, so a review worktree of it may stand: open, with its pull request open, or approved. */
export function takesReview(feature: Feature): boolean {
  return feature.state === FEATURE_OPEN || feature.state === PR_OPEN || feature.state === APPROVED;
}

/**
 * Hands the reviewer a clean worktree of the feature branch, detached at `tip`, with the repo's
 * dependency folders linked as a task's are. An earlier review worktree of the branch is kept when it is
 * clean at `tip`, so a later brief never deletes the folder under a reviewer running tests there; one
 * at another commit or with an uncommitted change is removed and added again. Refuses with git's reason
 * when the worktree cannot be added. `reportHost` is the host of a panel reviewer who reports, which has a worktree of its own.
 */
export function openReviewWorktree(store: Store, projectDir: string, feature: Feature, tip: string, reportHost?: string): DetachedWorktree {
  const repoDir = featureDir(store, projectDir, feature);
  const worktree = reviewWorktreePath(projectDir, feature, reportHost);
  const shared = sharedFoldersOf(readSettings(store), feature.repo);
  const kept = cleanDetachedWorktreeAt(repoDir, worktree, tip);
  if (kept !== null) {
    const stale = new SharedFolders().staleLine(repoDir, worktree, shared);
    return stale === null ? kept : { ...kept, notLinkedStale: stale };
  }
  const old = removeDetachedWorktree(repoDir, worktree, shared);
  if (old !== null) throw new HandlerError("refused", `the review worktree of ${feature.name} from an earlier feature_brief could not be replaced: ${old}`);
  const added = addDetachedWorktree(repoDir, worktree, tip, shared);
  if ("problem" in added) throw new HandlerError("refused", `git could not add the review worktree of ${feature.name} at ${tip}: ${added.problem}`);
  return added;
}

/**
 * The removal of one review worktree of a feature branch, read from the record now and run later, when
 * the record may be closed, as doctor's fix is. It removes the worktree when it is on disk, and
 * returns why it could not, or null.
 */
export function reviewWorktreeRemoval(store: Store, projectDir: string, feature: Feature, worktree: string): () => string | null {
  const repoDir = featureDir(store, projectDir, feature);
  const shared = sharedFoldersOf(readSettings(store), feature.repo);
  return () => (existsSync(worktree) ? removeDetachedWorktree(repoDir, worktree, shared) : null);
}

/** Removes a panel reviewer's own worktree, the one of `reportHost`, or with none every review worktree of the feature branch on disk. Returns why one could not go, or null. */
export function removeReviewWorktree(store: Store, projectDir: string, feature: Feature, reportHost?: string): string | null {
  const worktrees = reportHost === undefined ? reviewWorktreesOf(projectDir, feature) : [reviewWorktreePath(projectDir, feature, reportHost)];
  const problems = worktrees.flatMap((worktree) => reviewWorktreeRemoval(store, projectDir, feature, worktree)() ?? []);
  return problems.length === 0 ? null : problems.join("; ");
}

/** The review worktrees still on disk of each feature branch that ended, merged, closed or abandoned. */
export function endedReviewWorktrees(store: Store, projectDir: string): { feature: Feature; worktree: string }[] {
  return store.listFeatures().filter((feature) => !takesReview(feature)).flatMap((feature) => reviewWorktreesOf(projectDir, feature).map((worktree) => ({ feature, worktree })));
}

/** Removes the review worktrees of each feature branch that ended. Returns why each one that stays could not go. */
export function removeEndedReviewWorktrees(store: Store, projectDir: string): string[] {
  return endedReviewWorktrees(store, projectDir).flatMap(({ feature, worktree }) => reviewWorktreeRemoval(store, projectDir, feature, worktree)() ?? []);
}
