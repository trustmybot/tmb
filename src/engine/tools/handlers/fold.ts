// The git steps of a fold: bring a closing task onto its feature branch's tip, move the feature
// branch to the task's commit without losing a concurrent fold, and push the feature branch to
// origin as a backup. Cleaning up the task's branch and worktree is in fold-checkout-cleanup.ts.
import { gitFailure, runGit } from "../../platform/index.ts";
import { pushActorEnv } from "../../gates/index.ts";
import type { Actor, Feature, Store } from "../../record/index.ts";
import { PR_OPEN } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { coveredThisRound } from "./review-coverage.ts";
import { replacedTip } from "./feature-branch-push.ts";

export const PUSH_RESULTS = ["pushed", "failed", "skipped"] as const;
export type PushResult = (typeof PUSH_RESULTS)[number];
export type PushOutcome = { result: PushResult; detail: string };

const ORIGIN = "origin";

/** Whether the repo at `dir` has a remote named origin; with none, nothing is pushed and no pull request opens (trustmybot/tmb#183). */
export function hasOrigin(dir: string): boolean {
  return runGit(dir, ["remote", "get-url", ORIGIN]).ok;
}

export function branchRef(name: string): string {
  return `refs/heads/${name}`;
}

export function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  return runGit(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]).ok;
}

/**
 * Rebases the branch checked out in `worktree` onto `tip` of `featureName` (named in refusals as `what`) and returns the rebased HEAD. On a
 * conflict or any other failure the rebase is aborted, so the worktree is as it was, and the
 * refusal names the conflicting paths or what git said.
 */
export function rebaseOnto(worktree: string, featureName: string, tip: string, taskId: string, what = `the feature branch ${featureName}`): string {
  const rebased = runGit(worktree, ["rebase", "--quiet", tip], { GIT_EDITOR: "true" });
  if (!rebased.ok) {
    const conflicted = runGit(worktree, ["diff", "--name-only", "--diff-filter=U"]).stdout;
    runGit(worktree, ["rebase", "--abort"]);
    const undone = `The rebase was undone, so the worktree is as it was, and task ${taskId} stays in progress.`;
    if (conflicted !== "") {
      throw new HandlerError(
        "refused",
        `rebasing the task onto ${what} at ${tip} conflicts in:\n${conflicted}\n${undone} Bring ${featureName} into the worktree (git rebase ${featureName}), resolve the conflicts, commit, then close again.`,
      );
    }
    throw new HandlerError("refused", `git could not rebase the task onto ${what} at ${tip}: ${gitFailure(rebased)}. ${undone}`);
  }
  const head = runGit(worktree, ["rev-parse", "HEAD"]);
  if (!head.ok) throw new HandlerError("refused", `git could not read the rebased commit in ${worktree}: ${gitFailure(head)}`);
  return head.stdout;
}

/**
 * Puts the worktree's branch back at `original` after a rebase to `rebased`, so a refused close
 * leaves the worktree as it was. Touches nothing when HEAD moved past `rebased` since, and
 * returns a note saying so.
 */
export function undoRebase(worktree: string, rebased: string, original: string): string | null {
  if (rebased === original) return null;
  const head = runGit(worktree, ["rev-parse", "HEAD"]);
  if (!head.ok || head.stdout !== rebased) return `The worktree's HEAD moved after the rebase, so it was left at ${head.stdout || "an unreadable commit"}.`;
  const reset = runGit(worktree, ["reset", "--quiet", "--keep", original]);
  return reset.ok ? null : `The worktree could not be put back at ${original}: ${gitFailure(reset)}.`;
}

/** The worktree that has `ref` checked out, or null when none has. */
export function checkoutOf(projectDir: string, ref: string): string | null {
  const listed = runGit(projectDir, ["worktree", "list", "--porcelain"]);
  if (!listed.ok) throw new HandlerError("refused", `git could not list the worktrees: ${gitFailure(listed)}`);
  let current: string | null = null;
  for (const line of listed.stdout.split("\n")) {
    if (line.startsWith("worktree ")) current = line.slice("worktree ".length);
    else if (line === `branch ${ref}` && current !== null) return current;
  }
  return null;
}

/**
 * Moves the feature branch from `from` to `to`, refusing when it is no longer at `from`, so a
 * concurrent fold is never lost. A checkout of the branch is fast-forwarded in place when clean
 * and refused when dirty, so no checkout is left out of sync; with `replace`, `to` need not descend
 * from `from`, and the clean checkout is reset to it instead. Returns the step that undoes it.
 */
export function moveFeature(projectDir: string, featureName: string, from: string, to: string, why: string, replace = false): () => void {
  const ref = branchRef(featureName);
  const moved = `the feature branch ${featureName} moved from ${from} while the task closed; close again to fold onto its new tip`;
  const holder = checkoutOf(projectDir, ref);
  if (holder === null) {
    const updated = runGit(projectDir, ["update-ref", "-m", why, ref, to, from]);
    if (!updated.ok) throw new HandlerError("refused", `${moved} (${gitFailure(updated)})`);
    return () => void runGit(projectDir, ["update-ref", "-m", `${why}, undone`, ref, from, to]);
  }

  const status = runGit(holder, ["status", "--porcelain", "--untracked-files=no"]);
  if (!status.ok) throw new HandlerError("refused", `git could not read the checkout of ${featureName} at ${holder}: ${gitFailure(status)}`);
  if (status.stdout !== "") {
    throw new HandlerError(
      "refused",
      `the feature branch ${featureName} is checked out at ${holder} with changes that are not committed, and folding would leave that checkout out of sync; commit or remove them there, then close again`,
    );
  }
  const at = runGit(holder, ["rev-parse", "HEAD"]);
  if (!at.ok || at.stdout !== from) throw new HandlerError("refused", moved);
  const merged = runGit(holder, replace ? ["reset", "--quiet", "--keep", to] : ["merge", "--ff-only", "--quiet", to]);
  if (!merged.ok) throw new HandlerError("refused", `git could not ${replace ? "move" : "fast-forward"} the checkout of ${featureName} at ${holder}: ${gitFailure(merged)}`);
  return () => void runGit(holder, ["reset", "--quiet", "--keep", from]);
}

/**
 * Whether a push of `feature`'s tip waits for a pass or a waiver: its pull request is open, or a
 * commit of this round was covered, so one tmb has not read, or cannot, may be open.
 */
export function holdsPush(store: Store, feature: Feature): boolean {
  return feature.state === PR_OPEN || coveredThisRound(store, feature.id);
}

/**
 * Pushes a feature branch to origin as a backup, after a fold. A held one (holdsPush) is not pushed:
 * on GitHub that push would put an unreviewed tip in its pull request (trustmybot/tmb#168).
 */
export function backupPush(store: Store, projectDir: string, featureName: string, actor: Actor): PushOutcome {
  const feature = store.findFeature(featureName);
  if (feature !== null && hasOrigin(projectDir) && holdsPush(store, feature)) {
    const why = feature.state === PR_OPEN ? `the pull request of ${featureName} is open` : `a pass or a waiver covered ${featureName}, so a pull request may hold it`;
    return { result: "skipped", detail: `${why}: push its new tip once it is reviewed or waived` };
  }
  return pushFeature(projectDir, featureName, actor, replacedTip(store, featureName));
}

/**
 * Pushes a branch (a feature branch as a backup, or a truest task's branch) to origin; with no origin, skips.
 * Never forced, but for one case: when a plain push fails and `replaced` names the tip a reopen moved the
 * branch away from (replacedTip), it is pushed again with a lease on that tip, so it replaces origin's copy
 * only while origin still holds the old round, never a commit pushed since.
 * The push names `actor` to git's pre-push hook, so the push gate records it as theirs.
 */
function pushFeature(projectDir: string, featureName: string, actor: Actor, replaced?: string): PushOutcome {
  if (!hasOrigin(projectDir)) return { result: "skipped", detail: `the repository has no remote named ${ORIGIN}` };
  const ref = branchRef(featureName);
  // No terminal prompt: a push that needs credentials fails and says so instead of waiting.
  const env = { GIT_TERMINAL_PROMPT: "0", ...pushActorEnv(actor) };
  const pushed = runGit(projectDir, ["push", "--quiet", ORIGIN, `${ref}:${ref}`], env);
  if (pushed.ok) return { result: "pushed", detail: `pushed ${featureName} to ${ORIGIN}` };
  if (replaced === undefined) return { result: "failed", detail: gitFailure(pushed) };
  const leased = runGit(projectDir, ["push", "--quiet", `--force-with-lease=${ref}:${replaced}`, ORIGIN, `${ref}:${ref}`], env);
  return leased.ok
    ? { result: "pushed", detail: `pushed ${featureName} to ${ORIGIN}, replacing the previous round at ${replaced}` }
    : { result: "failed", detail: gitFailure(leased) };
}
