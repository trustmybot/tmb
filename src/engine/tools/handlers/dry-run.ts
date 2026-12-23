// A dry run of the checks: the project's checks, and any commands the planner adds, run on a
// branch tip in a throwaway worktree, before a task is started on it. Nothing is recorded: no
// task, no check run, no close. The worktree goes whatever happens.
import path from "node:path";
import { CHECK_TIMEOUT_MS, runCheck } from "../../gates/index.ts";
import { newId, PROJECT_DIR_NAME } from "../../platform/index.ts";
import { issueRemoteOf, readSettings, repoChecks, resolveRepo, sharedFoldersOf } from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { featureDir, featureTip, knownBase, noBaseBranch } from "./feature-branches.ts";
import { type CheckCommandView } from "./trail.ts";
import { shortTaskId, WORKTREES_DIR } from "./task-brief.ts";
import { addDetachedWorktree, removeDetachedWorktree } from "./detached-worktree.ts";

export const checkDryRunSchema: InputSchema = {
  type: "object",
  properties: {
    feature: { type: "string", description: "The feature branch whose tip to check; else the base.", pattern: NOT_BLANK },
    repo: {
      type: "string",
      description: "In a workspace, the repo whose base branch to check; not with feature.",
      pattern: NOT_BLANK,
    },
    commands: {
      type: "array",
      description: "Run after the project's checks, as a task's planned check.",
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
  /** One line naming the shared folders left unlinked because a lockfile differs from the main folder's; absent when none. */
  notLinkedStale?: string;
};

/** Where a dry run's worktree goes: beside the tasks' worktrees, under a name no task takes. */
function dryRunPath(projectDir: string): string {
  return path.join(projectDir, PROJECT_DIR_NAME, WORKTREES_DIR, `dry-run-${shortTaskId(newId())}`);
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
    tip = { feature: null, baseBranch: repo.baseBranch, commit: knownBase(repoDir, issueRemoteOf(readSettings(store), repoName), repo.baseBranch, "a dry run of the checks") };
  }
  const commands = [...repoChecks(store, repoName), ...(request.commands ?? [])];
  if (commands.length === 0) {
    throw new HandlerError("invalid_input", "there is nothing to run: the project has no checks set and no commands were given; pass commands");
  }

  const worktree = dryRunPath(projectDir);
  const shared = sharedFoldersOf(readSettings(store), repoName);
  // The worktree is set up as a task's: the dependency folders are linked from the repo's main folder.
  const added = addDetachedWorktree(repoDir, worktree, tip.commit, shared);
  if ("problem" in added) throw new HandlerError("refused", `git could not add the dry run's worktree at ${tip.commit}: ${added.problem}`);
  const results: CheckCommandView[] = [];
  let cleanupProblem: string | null = null;
  try {
    const folder = added.projectFolder;
    for (const command of commands) {
      const result = await runCheck(command, folder, context.checkTimeoutMs ?? CHECK_TIMEOUT_MS, context.hostCheckVariables);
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
    cleanupProblem = removeDetachedWorktree(repoDir, worktree, shared);
  }
  const passed = results.every((result) => result.status === "passed");
  return { tip, passed, results, ...(cleanupProblem === null ? {} : { cleanupProblem }), ...(added.notLinkedStale === undefined ? {} : { notLinkedStale: added.notLinkedStale }) };
}
