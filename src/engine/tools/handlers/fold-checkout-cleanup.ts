// Cleaning up after closed tasks: remove a task's worktree and branch unless they hold work or tmb
// must leave them alone, find what closed tasks left on disk, and retry removing it at a session start.
import { existsSync, readdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { ancestry, gitFailure, PROJECT_DIR_NAME, runGit } from "../../platform/index.ts";
import { isManaged, workspaceRepos } from "../../workspace/index.ts";
import type { Store, Task } from "../../record/index.ts";
import { PLUGIN_IMPORT } from "../../workspace/index.ts";
import { shellWord } from "../../team/index.ts";
import { ABANDONED, DONE } from "./common.ts";
import { ownsBranch } from "./old-tasks.ts";
import { branchRef } from "./fold.ts";
import { WORKTREES_DIR } from "./task-brief.ts";

/** Why tmb will not remove a task's checkout, and what settles it. */
export type CheckoutBlocker = { reason: string; settle: string };

/** What cleaning up a closed task's checkout did: what it kept and why, and what it dropped. */
export type CheckoutCleanup = {
  /** What could not be removed and why, one line each; the task stays closed. */
  problems: string[];
  /** Files git ignores that went with a removed worktree, one line; empty when none did. */
  dropped: string[];
  /** Why tmb left the branch and worktree as they are, with no git run; absent when it was tmb's to clean up. */
  leftAlone?: string;
};

const FILES_NAMED = 5;

/** The files a worktree holds besides its commit, from `git status`, by what git makes of them. */
type WorktreeFiles = { changed: string[]; untracked: string[]; ignored: string[] };

function worktreeFiles(worktree: string): WorktreeFiles | null {
  // Version 2 starts every line with its kind, so trimming the output loses nothing.
  const status = runGit(worktree, ["status", "--porcelain=v2", "--ignored"]);
  if (!status.ok) return null;
  const files: WorktreeFiles = { changed: [], untracked: [], ignored: [] };
  for (const line of status.stdout.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const fields = line.split(" ");
    if (line.startsWith("? ")) files.untracked.push(line.slice(2));
    else if (line.startsWith("! ")) files.ignored.push(line.slice(2));
    else if (line.startsWith("1 ")) files.changed.push(fields.slice(8).join(" "));
    else if (line.startsWith("2 ")) files.changed.push(fields.slice(9).join(" ").split("\t")[0]!);
    else if (line.startsWith("u ")) files.changed.push(fields.slice(10).join(" "));
  }
  return files;
}

function named(files: string[]): string {
  const more = files.length > FILES_NAMED ? ` and ${files.length - FILES_NAMED} more` : "";
  return `${files.slice(0, FILES_NAMED).join(", ")}${more}`;
}

function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/** The worktrees git lists for the repository at `projectDir`, by real path, with whether the host locked each and the ref of the branch checked out there. */
export function listedWorktrees(projectDir: string): Map<string, { locked: boolean; ref: string | null }> {
  const listed = new Map<string, { locked: boolean; ref: string | null }>();
  const result = runGit(projectDir, ["worktree", "list", "--porcelain"]);
  if (!result.ok) return listed;
  let current: string | null = null;
  for (const line of result.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      current = realPath(line.slice("worktree ".length));
      listed.set(current, { locked: false, ref: null });
    } else if (current !== null && (line === "locked" || line.startsWith("locked "))) {
      listed.get(current)!.locked = true;
    } else if (current !== null && line.startsWith("branch ")) {
      listed.get(current)!.ref = line.slice("branch ".length);
    }
  }
  return listed;
}

/** A git command on the repository at `projectDir`, for the Human to paste in a shell in any folder. */
function gitCommand(projectDir: string, ...args: string[]): string {
  return ["git", "-C", projectDir, ...args].map(shellWord).join(" ");
}

/** The command that deletes `branch` of the repository at `projectDir`, with the commits only it holds. */
function deleteBranchCommand(projectDir: string, branch: string): string {
  return gitCommand(projectDir, "branch", "-D", branch);
}

function forceRemoveCommand(projectDir: string, worktree: string, branch: string | null): string {
  const remove = gitCommand(projectDir, "worktree", "remove", "--force", worktree);
  return branch === null ? remove : `${remove} && ${deleteBranchCommand(projectDir, branch)}`;
}

/**
 * The step before the commands that delete `branch`, ending in "then ", when a folder other than the
 * worktree they remove has it checked out, since git deletes no such branch; empty when none does.
 */
function switchFirst(projectDir: string, branch: string | null, removed: string | null): string {
  if (branch === null) return "";
  for (const [folder, { ref }] of listedWorktrees(projectDir)) {
    if (ref === branchRef(branch) && (removed === null || folder !== realPath(removed))) return `switch the folder ${folder} to another branch first, then `;
  }
  return "";
}

/** How to delete `branch` once nothing there is needed, for the note on a branch an abandon kept. */
export function deleteBranchStep(projectDir: string, branch: string): string {
  const before = switchFirst(projectDir, branch, null);
  return `${before === "" ? "" : `${before}run: `}${deleteBranchCommand(projectDir, branch)}`;
}

/** Why the worktree stays, or how to remove it: with `force` when files git ignores are left in it. */
function keepOrRemove(projectDir: string, worktree: string, branch: string | null): { kept: string; blocker: CheckoutBlocker } | { force: boolean; ignored: string[] } {
  if (realPath(worktree) === realPath(projectDir)) {
    const reason = `the worktree ${worktree} is the project's main folder, which tmb never removes`;
    const settle = branch === null ? "leave the main folder as it is" : `keep the main folder; ${switchFirst(projectDir, branch, null)}delete the branch, and for good any commit only it holds, with: ${deleteBranchCommand(projectDir, branch)}`;
    return { kept: reason, blocker: { reason, settle } };
  }
  const listed = listedWorktrees(projectDir).get(realPath(worktree));
  if (listed === undefined) return { force: false, ignored: [] };
  const withBranch = branch === null ? "" : ` and the branch ${branch}`;
  const before = switchFirst(projectDir, branch, worktree);
  if (listed.locked) {
    return {
      kept: `the worktree ${worktree}${withBranch} were kept: the host locked the worktree, so it may still be in use; tmb tries again at a session start with no task open`,
      blocker: {
        reason: "the host locked the worktree, so it may still be in use",
        settle: `unlock it with \`${gitCommand(projectDir, "worktree", "unlock", worktree)}\` or wait for a session start with no task open`,
      },
    };
  }
  const files = worktreeFiles(worktree);
  if (files === null) return { force: false, ignored: [] };
  if (files.changed.length > 0) {
    const command = forceRemoveCommand(projectDir, worktree, branch);
    return {
      kept: `the worktree ${worktree}${withBranch} were kept: it has changes that are not committed: ${named(files.changed)}`,
      blocker: {
        reason: `it has changes that are not committed: ${named(files.changed)}`,
        settle: `commit or discard them in ${worktree}, or ${before}remove the worktree, which deletes its uncommitted changes and files for good, with: ${command}`,
      },
    };
  }
  if (files.untracked.length > 0) {
    const command = forceRemoveCommand(projectDir, worktree, branch);
    const branchNote = branch === null ? "" : `. A commit made in that worktree stays on the branch ${branch} and is not merged into the feature branch`;
    return {
      kept:
        `the worktree ${worktree}${withBranch} were kept: it holds files git does not ignore, which may be work nobody committed: ${named(files.untracked)}. ` +
        `Ignore them or remove them, or ${before}remove the worktree, which deletes those files for good, with: ${command}${branchNote}`,
      blocker: {
        reason: `it holds files git does not ignore, which may be work nobody committed: ${named(files.untracked)}`,
        settle: `ignore or remove them, or ${before}remove the worktree, which deletes those files for good, with: ${command}${branchNote}`,
      },
    };
  }
  return { force: files.ignored.length > 0, ignored: files.ignored };
}

/**
 * Read-only pre-check for `removeTaskCheckout`: returns what blocks removal and what settles it,
 * or null when `removeTaskCheckout` would remove the checkout.
 */
export function taskCheckoutBlocker(store: Store, task: Task, projectDir: string, worktree: string, branch: string | null): CheckoutBlocker | null {
  const leftAlone = checkoutLeftAlone(store, task);
  if (leftAlone !== null) return { reason: leftAlone, settle: "remove it by hand if you no longer need it" };
  const heldPastFold = branch !== null && task.state === DONE ? heldPastCommit(projectDir, branch, task.commitSha) : 0;
  if (heldPastFold !== 0) {
    const { held, discard } = pastFoldParts(projectDir, worktree, branch!, task, heldPastFold);
    return {
      reason: `the branch holds ${held}, not merged into the feature branch`,
      settle: `carry them into a task, or ${discard}`,
    };
  }
  const decision = keepOrRemove(projectDir, worktree, branch);
  return "blocker" in decision ? decision.blocker : null;
}

/**
 * Removes task `task`'s worktree, then its branch unless `branch` is null (an old task's branch
 * stays for its pull request), in the repository at `projectDir`. The one way tmb removes a task's
 * checkout: a task whose checkout tmb leaves alone (checkoutLeftAlone: migrated, or in a repo tmb does
 * no work in) keeps both, runs no git and says why in `leftAlone` (trustmybot/tmb#551). Otherwise
 * keeps both when the worktree has uncommitted changes, holds files git does not ignore, or its host
 * locked it, or when a done task's branch holds commits past the task's commit, made after its close
 * and never folded; drops files git ignores with the worktree and names them.
 */
export function removeTaskCheckout(store: Store, task: Task, projectDir: string, worktree: string, branch: string | null): CheckoutCleanup {
  const leftAlone = checkoutLeftAlone(store, task);
  if (leftAlone !== null) return { problems: [], dropped: [], leftAlone };
  const heldPastFold = branch !== null && task.state === DONE ? heldPastCommit(projectDir, branch, task.commitSha) : 0;
  if (heldPastFold !== 0) return { problems: [keptPastFold(projectDir, worktree, branch!, task, heldPastFold)], dropped: [] };
  return removeCheckout(projectDir, worktree, branch);
}

/**
 * How many commits `branch` holds that `commit` lacks: 0 when none or the branch is gone, null when
 * tmb cannot tell (no commit recorded, or git fails), which counts as holding work.
 */
function heldPastCommit(projectDir: string, branch: string, commit: string | null): number | null {
  const ref = branchRef(branch);
  if (!runGit(projectDir, ["rev-parse", "--verify", "--quiet", ref]).ok) return 0;
  if (commit === null) return null;
  const ahead = runGit(projectDir, ["rev-list", "--count", `${commit}..${ref}`]);
  if (!ahead.ok) return null;
  const count = Number.parseInt(ahead.stdout, 10);
  return Number.isNaN(count) ? null : count;
}

function pastFoldParts(projectDir: string, worktree: string, branch: string, task: Task, count: number | null): { held: string; listed: boolean; discard: string } {
  const held =
    count === null
      ? `commits tmb cannot compare with the task's commit ${task.commitSha ?? "(none recorded)"}`
      : `${count} commit${count === 1 ? "" : "s"} past the task's commit ${task.commitSha}`;
  const found = listedWorktrees(projectDir).get(realPath(worktree));
  const listed = found !== undefined;
  // git never removes the main folder, so there only the branch goes.
  const removable = listed && realPath(worktree) !== realPath(projectDir);
  const unlock = removable && found.locked ? `unlock the worktree, which the host locked as it may still be in use, with \`${gitCommand(projectDir, "worktree", "unlock", worktree)}\`, then ` : "";
  const before = `${unlock}${switchFirst(projectDir, branch, removable ? worktree : null)}`;
  const discard = removable
    ? `${before}delete them for good, with any uncommitted changes and files in the worktree: ${forceRemoveCommand(projectDir, worktree, branch)}`
    : `${before}delete them for good with: ${deleteBranchCommand(projectDir, branch)}`;
  return { held, listed, discard };
}

/** Why a done task's branch and worktree stay: commits made there after the close, which no fold carried. */
function keptPastFold(projectDir: string, worktree: string, branch: string, task: Task, count: number | null): string {
  const { held, listed, discard } = pastFoldParts(projectDir, worktree, branch, task, count);
  const what = listed ? `the worktree ${worktree} and the branch ${branch} were` : `the branch ${branch} was`;
  return `${what} kept: the branch holds ${held}, not merged into the feature branch. Carry them into a task, or ${discard}`;
}

function removeCheckout(projectDir: string, worktree: string, branch: string | null): CheckoutCleanup {
  const problems: string[] = [];
  const dropped: string[] = [];
  const decision = keepOrRemove(projectDir, worktree, branch);
  if ("kept" in decision) return { problems: [decision.kept], dropped };
  if (existsSync(worktree) || listedWorktrees(projectDir).has(realPath(worktree))) {
    const removed = runGit(projectDir, ["worktree", "remove", ...(decision.force ? ["--force"] : []), worktree]);
    if (!removed.ok) {
      const withBranch = branch === null ? "" : `; the branch ${branch} was kept with it`;
      return { problems: [`the worktree ${worktree} was not removed: ${gitFailure(removed)}${withBranch}`], dropped };
    }
    if (decision.ignored.length > 0) dropped.push(`Removed the worktree ${worktree} with the files git ignores in it: ${named(decision.ignored)}`);
  } else {
    // The folder is gone already: forget it, so the branch is free to delete.
    runGit(projectDir, ["worktree", "prune"]);
  }
  if (branch !== null && runGit(projectDir, ["rev-parse", "--verify", "--quiet", branchRef(branch)]).ok) {
    const deleted = runGit(projectDir, ["branch", "-D", branch]);
    if (!deleted.ok) problems.push(`the branch ${branch} was not deleted: ${gitFailure(deleted)}`);
  }
  return { problems, dropped };
}

/** The tasks a migration copied into the record, by id: each import keeps the ids it gave. */
function migratedTasks(store: Store): Set<string> {
  const ids = new Set<string>();
  for (const entry of store.listImports(PLUGIN_IMPORT)) {
    const detail = (entry.detail ?? {}) as { ids?: { tasks?: Record<string, string> } };
    for (const id of Object.values(detail.ids?.tasks ?? {})) ids.add(id);
  }
  return ids;
}

/**
 * Why tmb leaves a task's branch and worktree as they are; null when they are tmb's to clean up.
 * A migrated task is history: tmb did not make its branch or its worktree, so it never removes
 * them, in any repo. And tmb runs no git in a repo that is exempt or a folder that is no repo.
 */
export function checkoutLeftAlone(store: Store, task: Task, migrated: ReadonlySet<string> = migratedTasks(store)): string | null {
  if (migrated.has(task.id)) return `task ${task.id} was migrated from the plugin, so tmb did not make its branch or its worktree and leaves them as they are`;
  const policy = task.repo === null ? undefined : workspaceRepos(store)?.[task.repo];
  if (policy === undefined || isManaged(policy)) return null;
  return policy.git === false ? `the folder ${task.repo} is not a repo, so tmb does no work in it` : `the repo ${task.repo} is exempt, so tmb does no work in it`;
}

/** The tasks whose branch and worktree are tmb's to clean up: those it leaves alone are taken out. */
export function tasksToCleanUp(store: Store, tasks: readonly Task[]): Task[] {
  const migrated = migratedTasks(store);
  return tasks.filter((task) => checkoutLeftAlone(store, task, migrated) === null);
}

/**
 * Tries again to remove what closed tasks kept: each worktree git still lists, and each folded task's
 * branch still here. Run at a session start with no task open; returns what it removed, one line each.
 */
export function retryKeptCheckouts(store: Store, projectDir: string, tasks: readonly Task[]): string[] {
  const removed: string[] = [];
  for (const { task, worktree, branch } of keptCheckouts(projectDir, tasks)) {
    const cleanup = removeTaskCheckout(store, task, projectDir, worktree, branch);
    if (cleanup.problems.length === 0 && cleanup.leftAlone === undefined) removed.push(`task ${task.id}: ${[worktree, branch].filter((part) => part !== null).join(" and ")}`);
  }
  return removed;
}

/**
 * What closed tasks left on disk: each worktree git still lists, and each folded task's branch still
 * here, with the worktree to remove and the branch to delete (null for an old task's, which stays
 * for its pull request). Reads only.
 */
export function keptCheckouts(projectDir: string, tasks: readonly Task[]): { task: Task; worktree: string; branch: string | null; listed: boolean }[] {
  const listed = listedWorktrees(projectDir);
  const refs = runGit(projectDir, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
  const branches = new Set(refs.ok ? refs.stdout.split("\n") : []);
  // Asked together: a project keeps the branch of each dropped task that holds work, and every session start comes here.
  const dropped = tasks.filter((task) => task.state === ABANDONED && task.worktree !== null && task.branch !== null && branches.has(task.branch));
  const based = dropped.filter((task) => task.baseCommit !== null);
  const holdsNothing = ancestry(based.map((task) => ({ dir: projectDir, ancestor: branchRef(task.branch!), descendant: task.baseCommit! })));
  const withoutWork = new Set(based.filter((_, at) => holdsNothing[at] === true).map((task) => task.id));
  const kept: { task: Task; worktree: string; branch: string | null; listed: boolean }[] = [];
  for (const task of tasks) {
    if (task.worktree === null) continue;
    // An old task's branch stays for its pull request, and a dropped task's while it holds commits; only the worktree goes.
    const keepBranch = task.state === ABANDONED ? !withoutWork.has(task.id) : ownsBranch(task);
    const branch = keepBranch || task.branch === null || !branches.has(task.branch) ? null : task.branch;
    const isListed = listed.has(realPath(task.worktree));
    if (!isListed && branch === null) continue;
    kept.push({ task, worktree: task.worktree, branch, listed: isListed });
  }
  return kept;
}

/**
 * Whether a task's branch holds commits past the commit it was cut from: a dropped task's work,
 * which tmb keeps on its branch. A branch whose base tmb cannot tell is kept too.
 */
export function branchHoldsWork(projectDir: string, task: Task): boolean {
  if (task.branch === null) return false;
  const ref = branchRef(task.branch);
  if (!runGit(projectDir, ["rev-parse", "--verify", "--quiet", ref]).ok) return false;
  if (task.baseCommit === null) return true;
  const ahead = runGit(projectDir, ["rev-list", "--count", `${task.baseCommit}..${ref}`]);
  return !ahead.ok || ahead.stdout !== "0";
}

/** Whether `folder` holds one of the host's write markers and no file outside them; empty folders count as nothing. */
function holdsOnlyHostMarkers(folder: string, markers: readonly string[]): boolean {
  const normalized = markers.map((marker) => path.normalize(marker));
  if (!normalized.some((marker) => existsSync(path.join(folder, marker)))) return false;
  const inMarker = (relative: string): boolean => normalized.some((marker) => relative === marker || relative.startsWith(marker + path.sep));
  const outside = (dir: string): boolean =>
    readdirSync(dir, { withFileTypes: true }).some((entry) => {
      const full = path.join(dir, entry.name);
      if (inMarker(path.relative(folder, full))) return false;
      // A link is a file here, never followed: a shared folder's link is not tmb's to drop.
      return entry.isDirectory() ? outside(full) : true;
    });
  return !outside(folder);
}

/**
 * Removes each folder under the project's worktrees folder that git lists in none of `repoDirs`,
 * that is no open task's worktree, and that holds only the host's write markers `markers`, each a
 * path relative to the folder (the adapter's `writeMarkers`): what is left of a worktree once git
 * removed it and the host wrote its marker again. A folder with any other file, tracked or
 * untracked, stays; with no markers nothing is swept. Run at a session start with no task open;
 * returns the folders it removed.
 */
export function sweepMarkerOnlyFolders(store: Store, recordDir: string, repoDirs: readonly string[], markers: readonly string[]): string[] {
  const root = path.join(recordDir, PROJECT_DIR_NAME, WORKTREES_DIR);
  if (markers.length === 0 || !existsSync(root)) return [];
  const listed = new Set(repoDirs.flatMap((dir) => [...listedWorktrees(dir).keys()]));
  const open = new Set(
    store
      .listTasks()
      .filter((task) => task.worktree !== null && task.state !== DONE && task.state !== ABANDONED)
      .map((task) => realPath(task.worktree!)),
  );
  const removed: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(root, entry.name);
    const real = realPath(folder);
    if (listed.has(real) || open.has(real) || !holdsOnlyHostMarkers(folder, markers)) continue;
    rmSync(folder, { recursive: true, force: true });
    removed.push(folder);
  }
  return removed;
}
