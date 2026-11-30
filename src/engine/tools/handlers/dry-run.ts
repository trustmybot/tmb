// A dry run of the checks: the project's checks, and any commands the planner adds, run on a
// branch tip in a throwaway worktree, before a task is started on it. Nothing is recorded: no
// task, no check run, no close. The worktree goes whatever happens.
import { existsSync, lstatSync, rmSync, unlinkSync } from "node:fs";
import path from "node:path";
import { CHECK_TIMEOUT_MS, runCheck } from "../../gates/index.ts";
import { gitFailure, newId, PROJECT_DIR_NAME, runGit } from "../../platform/index.ts";
import { readSettings, repoChecks, resolveRepo, SharedFolders, sharedFoldersOf } from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { featureDir, featureTip, knownBase, noBaseBranch } from "./feature-branches.ts";
import { type CheckCommandView } from "./trail.ts";
import { projectPrefix, shortTaskId, WORKTREES_DIR } from "./task-brief.ts";

export const checkDryRunSchema: InputSchema = {
  type: "object",
  properties: {
    feature: { type: "string", description: "The feature branch whose tip to check, by its name as feature_list shows it. Leave out to check the base branch.", pattern: NOT_BLANK },
    repo: {
      type: "string",
      description: "In a workspace of several repos, the repo whose base branch to check, by its name in the workspace. Not with feature, which names its own repo.",
      pattern: NOT_BLANK,
    },
    commands: {
      type: "array",
      description: "Commands to run after the project's checks, such as a check you plan to give a task. Each runs in the project folder of the throwaway worktree.",
      items: { type: "string", pattern: NOT_BLANK },
    },
  },
  required: [],
  additionalProperties: false,
};

export type CheckDryRunResult = {
  /** What was checked: the feature branch, or the base branch, and the commit it was at. */
  tip: { feature: string | null; baseBranch: string | null; commit: string };
  /** passed when every command passed. */
  passed: boolean;
  /** Each command in order, the project's checks first; every one runs, whatever the one before did. */
  results: CheckCommandView[];
  /** Why the throwaway worktree could not be removed, naming it; absent when it was. */
  cleanupProblem?: string;
};

/** Where a dry run's worktree goes: beside the tasks' worktrees, under a name no task takes. */
function dryRunPath(projectDir: string): string {
  return path.join(projectDir, PROJECT_DIR_NAME, WORKTREES_DIR, `dry-run-${shortTaskId(newId())}`);
}

/**
 * Removes the worktree, its shared-folder links first, so nothing in the main folder they point to
 * is touched. Returns why it could not, or null.
 */
function removeDryRun(repoDir: string, worktree: string, shared: readonly string[]): string | null {
  for (const folder of shared) {
    const link = path.join(worktree, ...folder.split("/"));
    try {
      if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() === true) unlinkSync(link);
    } catch {
      // The removal below says whether the worktree went.
    }
  }
  const removed = runGit(repoDir, ["worktree", "remove", "--force", worktree]);
  if (!removed.ok && existsSync(worktree)) {
    try {
      rmSync(worktree, { recursive: true, force: true });
    } catch (error) {
      runGit(repoDir, ["worktree", "prune"]);
      return `the dry run's worktree ${worktree} was not removed: ${gitFailure(removed)}; ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  runGit(repoDir, ["worktree", "prune"]);
  return existsSync(worktree) ? `the dry run's worktree ${worktree} was not removed: ${gitFailure(removed)}` : null;
}

export async function checkDryRun(store: Store, _actor: Actor, input: unknown, context: OperationContext): Promise<CheckDryRunResult> {
  const request = validateInput<{ feature?: string; repo?: string; commands?: string[] }>("check_dry_run", checkDryRunSchema, input);
  if (request.feature !== undefined && request.repo !== undefined) {
    throw new HandlerError("invalid_input", "check_dry_run takes feature or repo, not both: a feature branch names its own repo");
  }
  const { projectDir } = context;
  let repoDir: string;
  let repoName: string | null;
  let tip: CheckDryRunResult["tip"];
  if (request.feature !== undefined) {
    const feature = store.findFeature(request.feature);
    if (feature === null) throw new HandlerError("not_found", `no feature branch ${request.feature} in the record; feature_list shows them`);
    repoDir = featureDir(store, projectDir, feature);
    repoName = feature.repo;
    tip = { feature: feature.name, baseBranch: null, commit: featureTip(repoDir, feature) };
  } else {
    const repo = resolveRepo(store, projectDir, request.repo);
    if (repo.baseBranch === null) throw new HandlerError("refused", noBaseBranch(repo.name));
    repoDir = repo.dir;
    repoName = repo.name;
    tip = { feature: null, baseBranch: repo.baseBranch, commit: knownBase(repoDir, repo.baseBranch, "a dry run of the checks") };
  }
  const commands = [...repoChecks(store, repoName), ...(request.commands ?? [])];
  if (commands.length === 0) {
    throw new HandlerError("invalid_input", "there is nothing to run: the project has no checks set and no commands were given; pass commands");
  }

  const worktree = dryRunPath(projectDir);
  const shared = sharedFoldersOf(readSettings(store), repoName);
  const added = runGit(repoDir, ["worktree", "add", "--detach", worktree, tip.commit]);
  if (!added.ok) {
    const problem = removeDryRun(repoDir, worktree, shared);
    throw new HandlerError("refused", `git could not add the dry run's worktree at ${tip.commit}: ${gitFailure(added)}${problem === null ? "" : `; ${problem}`}`);
  }
  const results: CheckCommandView[] = [];
  let cleanupProblem: string | null = null;
  try {
    // The worktree is set up as a task's: the dependency folders are linked from the repo's main folder.
    new SharedFolders().link(repoDir, worktree, shared);
    const prefix = projectPrefix(repoDir);
    const folder = prefix === "" ? worktree : path.join(worktree, ...prefix.split("/").filter((part) => part !== ""));
    for (const command of commands) {
      const result = await runCheck(command, folder, context.checkTimeoutMs ?? CHECK_TIMEOUT_MS);
      results.push({
        command,
        status: result.status,
        exitCode: result.exitCode,
        durationMs: result.startedAt === null || result.endedAt === null ? null : Date.parse(result.endedAt) - Date.parse(result.startedAt),
        outputTail: result.outputTail,
        reason: result.reason ?? null,
      });
    }
  } finally {
    cleanupProblem = removeDryRun(repoDir, worktree, shared);
  }
  const passed = results.every((result) => result.status === "passed");
  return { tip, passed, results, ...(cleanupProblem === null ? {} : { cleanupProblem }) };
}
