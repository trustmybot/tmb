// Runs git for the engine's own steps: cutting feature and task branches, adding worktrees,
// reading a worktree's state, folding a task into its feature branch and pushing it. The
// engine runs these itself so no agent has to follow a git procedure.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withoutCredentials } from "./key-shapes.ts";

export const GIT_TIMEOUT_MS = 60_000;
/** git asks no one for a password: a call that would, fails. */
export const GIT_ENV = { GIT_TERMINAL_PROMPT: "0" };

/** A git command's outcome: its trimmed output, and on failure what git said. */
export type GitResult = { ok: boolean; stdout: string; stderr: string; /** git's exit code; null when it did not run or was stopped. */ status?: number | null };

/**
 * How one git call runs. `maxOutputBytes` raises the output git may write before the call fails
 * with ENOBUFS; left out, the call keeps spawnSync's default of about 1 MB. `input` is what git reads on its standard input.
 */
export type GitRunOptions = { maxOutputBytes?: number; input?: string };

/** Set on a call the installed tmb hands over to a kept build, so it is handed over only once. */
export const HANDED_OVER_VARIABLE = "TMB_HANDED_OVER";
/** The installed file, for a kept build serving a handed-over call. */
export const INSTALLED_FILE_VARIABLE = "TMB_INSTALLED_FILE";
/** Set by a front for the engine it starts in place of an older build's: the version it moved from. */
export const MOVED_FROM_VARIABLE = "TMB_MOVED_FROM";
/** tmb's own variables between its processes, for a handed-over call or a move to another build: a program the engine starts never inherits them. */
export const HAND_OVER_VARIABLES = [HANDED_OVER_VARIABLE, INSTALLED_FILE_VARIABLE, MOVED_FROM_VARIABLE] as const;

/** The variables this process set for its own use, each with the value it set: name to value. */
const processOnlyVariables = new Map<string, string>();

/**
 * Marks `name`, which this process set to `value` in its own environment, as one no program the
 * engine starts inherits: CODE_GRAPH_ADDON, which code-graph reads as it loads, would make a child tmb
 * of another build load this build's addon.
 */
export function keepFromChildren(name: string, value: string): void {
  processOnlyVariables.set(name, value);
}

/**
 * A copy of `env` without the hand-over variables, so a tmb that a subprocess starts, such as
 * git's pre-push hook, runs as the installed build like any other call instead of
 * acting as the build that marked the call; and without the variables keepFromChildren marked,
 * while they hold the value marked (one the Human set is theirs, and kept). On Windows a name
 * matches whatever its case.
 */
export function withoutHandOverVariables(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const key = (name: string) => (platform === "win32" ? name.toUpperCase() : name);
  const hidden = new Set(HAND_OVER_VARIABLES.map(key));
  const processOnly = new Map([...processOnlyVariables].map(([name, value]) => [key(name), value]));
  const kept = { ...env };
  for (const name of Object.keys(kept)) if (hidden.has(key(name)) || (processOnly.has(key(name)) && processOnly.get(key(name)) === kept[name])) delete kept[name];
  return kept;
}

/** Runs git in `cwd` with the inherited environment less the hand-over variables; `env` adds variables. */
export function runGit(cwd: string, args: readonly string[], env?: Record<string, string>, options?: GitRunOptions): GitResult {
  const maxBuffer = options?.maxOutputBytes === undefined ? {} : { maxBuffer: options.maxOutputBytes };
  const input = options?.input === undefined ? {} : { input: options.input };
  const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: GIT_TIMEOUT_MS, ...maxBuffer, ...input, env: { ...withoutHandOverVariables(process.env), ...env } });
  if (result.error) return { ok: false, stdout: "", stderr: result.error.message, status: null };
  return { ok: result.status === 0, stdout: result.stdout.trim(), stderr: result.stderr.trim(), status: result.status };
}

/** How long the merge of one text may take: it holds up a write to the record. */
const MERGE_TIMEOUT_MS = 5_000;
/** The most conflicts `git merge-file` counts in its exit code; a higher one is an error. */
const MERGE_CONFLICTS_MAX = 127;

/**
 * Merges three versions of a text line by line, with `git merge-file`: the merged text, untrimmed, each conflict in it as diff3 shows it,
 * between markers of `markerSize` characters labelled mine, base and theirs. Null when git did not run or failed.
 */
export function mergeFile(texts: { base: string; mine: string; theirs: string }, markerSize: number): { text: string; isClean: boolean } | null {
  let dir: string | null = null;
  try {
    dir = mkdtempSync(join(tmpdir(), "tmb-merge-"));
    for (const [name, text] of Object.entries(texts)) writeFileSync(join(dir, name), text);
    const args = ["merge-file", "-p", "--diff3", `--marker-size=${markerSize}`, "-L", "mine", "-L", "base", "-L", "theirs", "mine", "base", "theirs"];
    const { error, status, stdout } = spawnSync("git", args, { cwd: dir, encoding: "utf8", timeout: MERGE_TIMEOUT_MS, maxBuffer: Infinity, env: withoutHandOverVariables(process.env) });
    return error || status === null || status > MERGE_CONFLICTS_MAX ? null : { text: stdout, isClean: status === 0 };
  } catch {
    return null;
  } finally {
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
  }
}

/** What a failed git command said, in one line, with no credentials of a remote's address: it is recorded and printed. */
export function gitFailure(result: GitResult): string {
  const said = withoutCredentials(result.stderr || result.stdout).replace(/\s+/g, " ").trim();
  return said === "" ? "git failed without saying why" : said;
}

/**
 * The root commit of the repo checked out in `dir`: the lexicographically smallest sha of the commits
 * with no parent that HEAD reaches, so a history with several roots still names one. Null when the
 * folder has no commit yet, or git cannot read it. A rename or a move of the folder keeps it, so it
 * tells a renamed repo from a new one.
 */
export function rootCommit(dir: string): string | null {
  const result = runGit(dir, ["rev-list", "--max-parents=0", "HEAD", "--"]);
  if (!result.ok) return null;
  const roots = result.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "").sort();
  return roots[0] ?? null;
}

/**
 * The commit a ref names in the repo at `repoDir`, or null when it names none. tmb's own reader, the
 * same as code-graph's, so tmb's work reads git without code-graph.
 */
export function resolveCommit(repoDir: string, ref: string): string | null {
  const result = runGit(repoDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.ok && result.stdout !== "" ? result.stdout : null;
}

/**
 * Whether the git repository at `repoDir` has no commit yet: HEAD names none (trustmybot/tmb#464).
 * False for a folder that is no git repository, which keeps its own refusal: there git says so,
 * while in a repo with no commit the quiet check fails without a word.
 */
export function hasNoCommit(repoDir: string): boolean {
  const result = runGit(repoDir, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  return !result.ok && typeof result.status === "number" && result.stderr === "";
}

/**
 * The newest commit of the base branch: the local branch or origin's copy of it, whichever holds
 * the other; the local branch when they have diverged. Null when neither exists.
 */
export function baseCommit(repoDir: string, baseBranch: string): string | null {
  const local = resolveCommit(repoDir, `refs/heads/${baseBranch}`);
  const remote = resolveCommit(repoDir, `refs/remotes/origin/${baseBranch}`);
  if (local === null || remote === null) return local ?? remote;
  if (local !== remote && runGit(repoDir, ["merge-base", "--is-ancestor", local, remote]).ok) return remote;
  return local;
}

/** How the engine runs git: a service takes one, so a test can pass a fake instead of patching this module. */
export interface Git {
  run(cwd: string, args: readonly string[], env?: Record<string, string>, options?: GitRunOptions): GitResult;
}

/** The git on this machine. */
export const SYSTEM_GIT: Git = { run: runGit };
