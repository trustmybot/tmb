// What an allowed push leaves to a process of its own, so the push never waits for it: sending the review
// marks that waited for the pushed commits (`tmb sync marks`).
import path from "node:path";
import { PROJECT_DIR_NAME, runGit, type WaitingMarks } from "../../engine/index.ts";
import { type SpawnListener, spawnDetached } from "../../syncer/index.ts";

/** The process's log, in the project's .tmb folder: its stdout and stderr, so it holds neither of the push's. */
const PUSHED_MARKS_LOG = "review-marks.log";

export type StartPushedMarksOptions = {
  /** The command of the build running the hook. */
  command: readonly string[];
  env: NodeJS.ProcessEnv;
  spawn?: SpawnListener;
};

/**
 * Starts `tmb sync marks` detached, in the project's folder: the push may come from a worktree that is
 * gone seconds later. Never throws, never prints and never waits for it: a mark never costs a push.
 */
export function startPushedMarks(projectDir: string, { dir, commits }: WaitingMarks, { command, env, spawn = spawnDetached }: StartPushedMarksOptions): void {
  try {
    spawn([...command, "sync", "marks", dir, ...commits], { cwd: projectDir, logFile: path.join(projectDir, PROJECT_DIR_NAME, PUSHED_MARKS_LOG), env: withoutRepoVariables(env, projectDir) });
  } catch {
    // The marks stay recorded as not sent, for the next occasion.
  }
}

/** `env` without the variables that tie git to one repo, such as GIT_DIR, which git gives a hook and which would point the process at the worktree pushed from. */
function withoutRepoVariables(env: NodeJS.ProcessEnv, cwd: string): NodeJS.ProcessEnv {
  const names = new Set(runGit(cwd, ["rev-parse", "--local-env-vars"]).stdout.split("\n"));
  return Object.fromEntries(Object.entries(env).filter(([name]) => !names.has(name)));
}
