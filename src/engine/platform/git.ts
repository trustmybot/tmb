// Runs git for the engine's own steps: cutting feature and task branches, adding worktrees,
// reading a worktree's state, folding a task into its feature branch and pushing it. The
// engine runs these itself so no agent has to follow a git procedure.
import { spawnSync } from "node:child_process";

const GIT_TIMEOUT_MS = 60_000;

/** A git command's outcome: its trimmed output, and on failure what git said. */
export type GitResult = { ok: boolean; stdout: string; stderr: string; /** git's exit code; null when it did not run or was stopped. */ status?: number | null };

/**
 * How one git call runs. `maxOutputBytes` raises the output git may write before the call fails
 * with ENOBUFS; left out, the call keeps spawnSync's default of about 1 MB.
 */
export type GitRunOptions = { maxOutputBytes?: number };

/** Runs git in `cwd`; `env` adds variables to the inherited environment. */
export function runGit(cwd: string, args: readonly string[], env?: Record<string, string>, options?: GitRunOptions): GitResult {
  const maxBuffer = options?.maxOutputBytes === undefined ? {} : { maxBuffer: options.maxOutputBytes };
  const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: GIT_TIMEOUT_MS, ...maxBuffer, env: env === undefined ? undefined : { ...process.env, ...env } });
  if (result.error) return { ok: false, stdout: "", stderr: result.error.message, status: null };
  return { ok: result.status === 0, stdout: result.stdout.trim(), stderr: result.stderr.trim(), status: result.status };
}

/** What a failed git command said, in one line. */
export function gitFailure(result: GitResult): string {
  const said = (result.stderr || result.stdout).replace(/\s+/g, " ").trim();
  return said === "" ? "git failed without saying why" : said;
}

/** How the engine runs git: a service takes one, so a test can pass a fake instead of patching this module. */
export interface Git {
  run(cwd: string, args: readonly string[], env?: Record<string, string>, options?: GitRunOptions): GitResult;
}

/** The git on this machine. */
export const SYSTEM_GIT: Git = { run: runGit };
