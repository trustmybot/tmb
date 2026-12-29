// Suggests the base branch: the branch pull requests merge into. It is read from git's own files where they say it plainly, as every
// poll of a project with no base branch set asks for it, and from git elsewhere.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { withoutHandOverVariables } from "../platform/index.ts";

/** The fallback in a git work tree whose remote and current branch name none. */
export const FALLBACK_BASE_BRANCH = "main";

const ORIGIN_PREFIX = "refs/remotes/origin/";

/**
 * Whether git allows `name` for a branch, by the rules of `git check-ref-format --branch`. A form that command
 * expands to another branch's name, such as `@{-1}`, is no name.
 */
export function isBranchName(name: string): boolean {
  if (name === "" || name === "HEAD" || name.startsWith("-") || name.endsWith(".")) return false;
  if (/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{/.test(name)) return false;
  return name.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** A git command's trimmed output, or null when git is missing or the command fails. */
function gitOutput(projectDir: string, args: string[]): string | null {
  const result = spawnSync("git", args, { cwd: projectDir, encoding: "utf8", timeout: 10_000, env: withoutHandOverVariables(process.env) });
  if (result.error || result.status !== 0) return null;
  const output = result.stdout.trim();
  return output === "" ? null : output;
}

/** The base branch, with where it came from. */
type Detected = { branch: string; from: string };

/** The variables that move the repo git reads away from the one its files show. */
const REDIRECTING_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_REFERENCE_BACKEND"] as const;

/** Thrown by a reading of git's files that finds anything but the plain layout, which git itself then answers for. */
class NotPlain extends Error {}

function requirePlain(isPlain: boolean): asserts isPlain {
  if (!isPlain) throw new NotPlain();
}

/** The text of a regular file, or null when there is none. */
function textOf(file: string): string | null {
  const stats = lstatSync(file, { throwIfNoEntry: false });
  if (stats === undefined) return null;
  requirePlain(stats.isFile());
  return readFileSync(file, "utf8");
}

/** The repo that holds the folder: a linked worktree has its own git folder beside the shared one. */
type GitFolders = { own: string; shared: string };

/** The git folders of the work tree that holds `projectDir`; null when no folder upwards is a repo. */
function gitFoldersOf(projectDir: string): GitFolders | null {
  const start = realpathSync(projectDir);
  const startStats = statSync(start);
  requirePlain(startStats.isDirectory());
  for (let dir = start; ; dir = path.dirname(dir)) {
    // Git stops at another file system.
    requirePlain(statSync(dir).dev === startStats.dev);
    const dotGit = path.join(dir, ".git");
    const stats = statSync(dotGit, { throwIfNoEntry: false });
    if (stats !== undefined) {
      // GIT_CEILING_DIRECTORIES may hide a repo from the folders below it.
      requirePlain(dir === start || !process.env.GIT_CEILING_DIRECTORIES);
      const own = stats.isDirectory() ? dotGit : linkedFolder(dir, dotGit);
      requireOwned([dir, dotGit, own]);
      const commonDir = textOf(path.join(own, "commondir"))?.replace(/[\r\n]+$/, "");
      requirePlain(commonDir !== "");
      return { own, shared: commonDir === undefined ? own : path.isAbsolute(commonDir) ? commonDir : `${own}/${commonDir}` };
    }
    // A folder inside `.git`, or in a bare repo.
    requirePlain(!existsSync(path.join(dir, "HEAD")));
    if (path.dirname(dir) === dir) return null;
  }
}

function linkedFolder(dir: string, dotGit: string): string {
  const target = /^gitdir: ([^\r\n]+)[\r\n]*$/.exec(textOf(dotGit) ?? "")?.[1];
  requirePlain(target !== undefined);
  return path.isAbsolute(target) ? target : `${dir}/${target}`;
}

/** Git refuses a repo of another user unless its settings allow it. Windows gives no user id to compare. */
function requireOwned(paths: readonly string[]): void {
  const user = process.geteuid?.();
  requirePlain(user !== undefined && paths.every((each) => lstatSync(each).uid === user));
}

const CONFIG_SECTION = /^\s*\[([A-Za-z0-9.-]+)(?:\s+"[^"\\]*")?\]\s*$/;
const CONFIG_KEY = /^\s*([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*((?:[^"\\]|\\[nbt"\\]|"(?:[^"\\]|\\[nbt"\\])*")*))?$/;
/** The `core` keys that change where or how git reads the repo, each with the value that changes nothing. */
const PLAIN_CORE: Readonly<Record<string, string | null>> = { worktree: null, bare: "false", repositoryformatversion: "0" };

/** Whether the shared git folder is one git takes, of an ordinary repo with its refs in files. */
function requireOrdinaryRepo(shared: string): void {
  requirePlain(statSync(path.join(shared, "objects")).isDirectory() && statSync(path.join(shared, "refs")).isDirectory());
  const config = textOf(path.join(shared, "config"));
  requirePlain(config !== null);
  let section: string | null = null;
  for (const line of config.split("\n")) {
    if (/^\s*(?:[#;].*)?$/.test(line)) continue;
    const header = CONFIG_SECTION.exec(line);
    if (header !== null) {
      section = header[1]!.toLowerCase();
      requirePlain(section !== "extensions");
      continue;
    }
    const [, key, value] = CONFIG_KEY.exec(line) ?? [];
    requirePlain(section !== null && key !== undefined);
    const plain = section === "core" ? PLAIN_CORE[key.toLowerCase()] : undefined;
    requirePlain(plain === undefined || value?.trim() === plain);
  }
}

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})\n?$/;

/** The branch under `prefix` that the symbolic ref `ref` names; null when there is no such ref, or it holds a commit. */
function branchNamedBy(folder: string, ref: string, shared: string, prefix: string): string | null {
  const text = textOf(path.join(folder, ref));
  if (text === null || OBJECT_ID.test(text)) return null;
  const target = /^ref: (\S+)\n?$/.exec(text)?.[1];
  requirePlain(target !== undefined && target.startsWith(prefix));
  const branch = target.slice(prefix.length);
  requirePlain(isBranchName(branch));
  // Git follows a branch that is itself a symbolic ref.
  const held = textOf(path.join(shared, target));
  requirePlain(held === null || OBJECT_ID.test(held));
  return branch;
}

/** Git writes a branch's short name as `heads/<name>` when a tag or another ref has the name too. */
function requireUnambiguous({ own, shared }: GitFolders, branch: string): void {
  const others = [path.join(own, branch), ...["", "refs", "refs/tags"].map((folder) => path.join(shared, folder, branch))];
  requirePlain(others.every((file) => lstatSync(file, { throwIfNoEntry: false }) === undefined));
  const packed = textOf(path.join(shared, "packed-refs")) ?? "";
  requirePlain(!packed.includes(` refs/tags/${branch}\n`) && !packed.includes(` refs/${branch}\n`));
}

/** The two branches a base branch is taken from. */
type NamedBranches = { originDefault: string | null; current: string | null };

/** The branches read from git's own files, which starts no process; null outside a repo. Throws when the files cannot say what git would. */
function branchesInFiles(projectDir: string): NamedBranches | null {
  requirePlain(REDIRECTING_VARIABLES.every((name) => process.env[name] === undefined));
  const folders = gitFoldersOf(projectDir);
  if (folders === null) return null;
  requireOrdinaryRepo(folders.shared);
  const head = textOf(path.join(folders.own, "HEAD"));
  requirePlain(head !== null);
  const current = branchNamedBy(folders.own, "HEAD", folders.shared, "refs/heads/");
  const originDefault = branchNamedBy(folders.shared, "refs/remotes/origin/HEAD", folders.shared, ORIGIN_PREFIX);
  if (originDefault === null && current !== null) requireUnambiguous(folders, current);
  return { originDefault, current };
}

/** The same branches as git tells them, in up to three processes. */
function branchesFromGit(projectDir: string): NamedBranches | null {
  if (gitOutput(projectDir, ["rev-parse", "--is-inside-work-tree"]) !== "true") return null;
  const originHead = gitOutput(projectDir, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]);
  if (originHead?.startsWith(ORIGIN_PREFIX)) return { originDefault: originHead.slice(ORIGIN_PREFIX.length), current: null };
  return { originDefault: null, current: gitOutput(projectDir, ["symbolic-ref", "-q", "--short", "HEAD"]) };
}

function namedBranches(projectDir: string): NamedBranches | null {
  try {
    return branchesInFiles(projectDir);
  } catch {
    // An unreadable file is git's to judge too.
    return branchesFromGit(projectDir);
  }
}

/**
 * origin's default branch, else the current branch, else the fallback. Null outside a git
 * work tree, where there is nothing to suggest.
 */
export function detectBaseBranch(projectDir: string): string | null {
  return detectBaseBranchWithEvidence(projectDir)?.branch ?? null;
}

/** The base branch detectBaseBranch suggests, with where it came from; null outside a git work tree. */
export function detectBaseBranchWithEvidence(projectDir: string): Detected | null {
  const named = namedBranches(projectDir);
  if (named === null) return null;
  if (named.originDefault !== null) return { branch: named.originDefault, from: "origin's default branch" };
  return named.current === null
    ? { branch: FALLBACK_BASE_BRANCH, from: "the fallback, as origin names no default branch and HEAD is detached" }
    : { branch: named.current, from: "the current branch, as origin names no default branch" };
}
