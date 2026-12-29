// Base branch detection, in temporary git repositories.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { detectBaseBranch, detectBaseBranchWithEvidence, FALLBACK_BASE_BRANCH } from "../../../../src/engine/index.ts";
import { isBranchName } from "../../../../src/engine/workspace/index.ts";
import { git } from "../../../lib/git.ts";

setDefaultTimeout(30_000);

const GIT_ENV = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CEILING_DIRECTORIES"] as const;
const savedEnv = Object.fromEntries(GIT_ENV.map((name) => [name, process.env[name]]));

let scratch: string;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-base-branch-")));
  // Keep the machine's git configuration, and any repository above the scratch folder, out of the tests.
  process.env.GIT_CONFIG_GLOBAL = path.join(scratch, "no-gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CEILING_DIRECTORIES = scratch;
});

afterAll(() => {
  for (const name of GIT_ENV) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  rmSync(scratch, { recursive: true, force: true });
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(scratch, "case-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function repo(name: string, branch: string): string {
  const repoDir = path.join(dir, name);
  mkdirSync(repoDir);
  git(repoDir, "init", "-q", "-b", branch);
  return repoDir;
}

describe("detectBaseBranch", () => {
  test("takes origin's default branch over the current branch", () => {
    const upstream = repo("upstream", "develop");
    git(upstream, "commit", "-q", "--allow-empty", "-m", "first");
    git(dir, "clone", "-q", upstream, "clone");
    const clone = path.join(dir, "clone");
    git(clone, "checkout", "-q", "-b", "feature");
    expect(detectBaseBranch(clone)).toBe("develop");
  });

  test("takes the current branch when origin names no default, even before the first commit", () => {
    const project = repo("project", "trunk");
    expect(detectBaseBranch(project)).toBe("trunk");
    git(project, "remote", "add", "origin", path.join(dir, "nowhere"));
    expect(detectBaseBranch(project)).toBe("trunk");
  });

  test("works from a subfolder of the work tree", () => {
    const project = repo("project", "trunk");
    const sub = path.join(project, "src");
    mkdirSync(sub);
    expect(detectBaseBranch(sub)).toBe("trunk");
  });

  test("falls back to main on a detached HEAD with no origin", () => {
    const project = repo("project", "trunk");
    git(project, "commit", "-q", "--allow-empty", "-m", "first");
    git(project, "checkout", "-q", "--detach");
    expect(detectBaseBranch(project)).toBe(FALLBACK_BASE_BRANCH);
    expect(FALLBACK_BASE_BRANCH).toBe("main");
  });

  test("suggests nothing outside a git work tree", () => {
    expect(detectBaseBranch(dir)).toBeNull();
  });
});

/** What git itself answers for the folder. */
function gitsAnswer(folder: string): string | null {
  const ask = (...args: string[]): string | null => {
    const { status, stdout } = spawnSync("git", args, { cwd: folder, encoding: "utf8" });
    return status === 0 ? stdout.trim() : null;
  };
  if (ask("rev-parse", "--is-inside-work-tree") !== "true") return null;
  const originHead = ask("symbolic-ref", "-q", "refs/remotes/origin/HEAD");
  if (originHead?.startsWith("refs/remotes/origin/")) return originHead.slice("refs/remotes/origin/".length);
  return ask("symbolic-ref", "-q", "--short", "HEAD") ?? FALLBACK_BASE_BRANCH;
}

/** What `read` returns, and how many git processes it started. */
function countingGit<T>(read: () => T): { value: T; starts: number } {
  const real = Bun.which("git")!;
  const bin = mkdtempSync(path.join(scratch, "bin-"));
  const log = path.join(bin, "log");
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$@" >> '${log}'\nexec '${real}' "$@"\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  try {
    const value = read();
    return { value, starts: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0 };
  } finally {
    process.env.PATH = saved;
  }
}

/** A repo on `branch` with one commit. */
function committed(name: string, branch: string): string {
  const project = repo(name, branch);
  git(project, "commit", "-q", "--allow-empty", "-m", "first");
  return project;
}

function cloneOf(upstream: string, name = "clone"): string {
  git(dir, "clone", "-q", upstream, name);
  return path.join(dir, name);
}

function worktreeOf(project: string, branch: string): string {
  const folder = path.join(dir, "worktree");
  git(project, "worktree", "add", "-q", "-b", branch, folder);
  return folder;
}

function folderIn(parent: string, name: string): string {
  const folder = path.join(parent, name);
  mkdirSync(folder, { recursive: true });
  return folder;
}

type Case = { name: string; make: () => string; expected: string | null };

const ORDINARY: Case[] = [
  { name: "a clone on another branch", make: () => { const clone = cloneOf(committed("upstream", "develop")); git(clone, "checkout", "-q", "-b", "feature"); return clone; }, expected: "develop" },
  { name: "a clone whose default branch has slashes", make: () => cloneOf(committed("upstream", "release/1.0")), expected: "release/1.0" },
  { name: "a clone with packed refs", make: () => { const clone = cloneOf(committed("upstream", "develop")); git(clone, "pack-refs", "--all"); return clone; }, expected: "develop" },
  { name: "a clone with a detached HEAD", make: () => { const clone = cloneOf(committed("upstream", "develop")); git(clone, "checkout", "-q", "--detach"); return clone; }, expected: "develop" },
  { name: "a repo with no commit", make: () => repo("project", "trunk"), expected: "trunk" },
  { name: "a branch with slashes", make: () => committed("project", "feat/a/b"), expected: "feat/a/b" },
  { name: "a detached HEAD with no origin", make: () => { const project = committed("project", "trunk"); git(project, "checkout", "-q", "--detach"); return project; }, expected: "main" },
  { name: "a linked worktree", make: () => worktreeOf(committed("project", "trunk"), "feat/x"), expected: "feat/x" },
  { name: "a linked worktree of a clone", make: () => worktreeOf(cloneOf(committed("upstream", "develop")), "feat/x"), expected: "develop" },
  { name: "a repo with its git folder elsewhere", make: () => { const project = folderIn(dir, "project"); git(project, "init", "-q", "-b", "trunk", "--separate-git-dir", path.join(dir, "elsewhere")); return project; }, expected: "trunk" },
  { name: "a repo whose settings hold quotes", make: () => { const project = repo("project", "trunk"); git(project, "config", "alias.say", '!echo "a b"; true'); git(project, "config", "branch.worktree-x.remote", "origin"); return project; }, expected: "trunk" },
];

const LEFT_TO_GIT: Case[] = [
  { name: "a folder inside .git", make: () => path.join(committed("project", "trunk"), ".git", "refs"), expected: null },
  { name: "the .git folder itself", make: () => path.join(committed("project", "trunk"), ".git"), expected: null },
  { name: "a worktree's own git folder", make: () => { const project = committed("project", "trunk"); worktreeOf(project, "x"); return path.join(project, ".git", "worktrees", "worktree"); }, expected: null },
  { name: "a bare repo", make: () => { const bare = folderIn(dir, "bare"); git(bare, "init", "-q", "--bare", "-b", "trunk"); return bare; }, expected: null },
  { name: "a worktree of a bare repo", make: () => { git(dir, "clone", "-q", "--bare", committed("upstream", "trunk"), "bare"); return worktreeOf(path.join(dir, "bare"), "x"); }, expected: "x" },
  { name: "a submodule", make: () => { const project = committed("project", "trunk"); git(project, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", committed("library", "stable"), "lib"); return path.join(project, "lib"); }, expected: "stable" },
  { name: "a repo whose core.worktree is elsewhere", make: () => { const project = committed("project", "trunk"); git(project, "config", "core.worktree", folderIn(dir, "other")); return project; }, expected: null },
  { name: "a branch that shares its name with a tag", make: () => { const project = committed("project", "trunk"); git(project, "tag", "trunk"); return project; }, expected: "heads/trunk" },
  { name: "a branch that shares its name with a packed tag", make: () => { const project = committed("project", "trunk"); git(project, "tag", "trunk"); git(project, "pack-refs", "--all"); return project; }, expected: "heads/trunk" },
  { name: "a branch that is a symbolic ref", make: () => { const project = committed("project", "trunk"); git(project, "symbolic-ref", "refs/heads/alias", "refs/heads/trunk"); git(project, "symbolic-ref", "HEAD", "refs/heads/alias"); return project; }, expected: "trunk" },
  { name: "an origin/HEAD that holds no ref", make: () => { const clone = cloneOf(committed("upstream", "develop")); writeFileSync(path.join(clone, ".git", "refs", "remotes", "origin", "HEAD"), "nonsense\n"); return clone; }, expected: "develop" },
  { name: "an extension git does not know", make: () => { const project = committed("project", "trunk"); git(project, "config", "extensions.unheardOf", "true"); git(project, "config", "core.repositoryFormatVersion", "1"); return project; }, expected: null },
  { name: "a settings file git cannot parse", make: () => { const project = committed("project", "trunk"); appendFileSync(path.join(project, ".git", "config"), "[broken\n"); return project; }, expected: null },
  { name: "a .git file that names no folder", make: () => { const project = folderIn(dir, "project"); writeFileSync(path.join(project, ".git"), "gitdir: /nowhere\n"); return project; }, expected: null },
  { name: "an empty .git folder in a repo", make: () => { const nested = folderIn(committed("project", "trunk"), "nested"); mkdirSync(path.join(nested, ".git")); return nested; }, expected: "trunk" },
];

/** Windows tells no owner of a repo's files, so git is asked there. */
const readsFiles = process.platform !== "win32";

describe("detectBaseBranch answers as git does", () => {
  for (const { name, make, expected } of ORDINARY) {
    test(`with no git process: ${name}`, () => {
      const folder = make();
      expect(gitsAnswer(folder)).toBe(expected);
      if (!readsFiles) return expect(detectBaseBranch(folder)).toBe(expected);
      expect(countingGit(() => detectBaseBranch(folder))).toEqual({ value: expected, starts: 0 });
    });
  }

  test.skipIf(!readsFiles)("with no git process from a subfolder, through a link and outside a repo", () => {
    const project = committed("project", "trunk");
    const sub = folderIn(project, "src/deep");
    const link = path.join(dir, "link");
    symlinkSync(sub, link);
    const plain = folderIn(dir, "plain");
    delete process.env.GIT_CEILING_DIRECTORIES;
    try {
      for (const folder of [sub, link, plain]) expect(countingGit(() => detectBaseBranch(folder))).toEqual({ value: gitsAnswer(folder), starts: 0 });
      expect(detectBaseBranch(link)).toBe("trunk");
    } finally {
      process.env.GIT_CEILING_DIRECTORIES = scratch;
    }
  });

  for (const { name, make, expected } of LEFT_TO_GIT) {
    test(`by asking it: ${name}`, () => {
      const folder = make();
      expect(gitsAnswer(folder)).toBe(expected);
      if (!readsFiles) return expect(detectBaseBranch(folder)).toBe(expected);
      const { value, starts } = countingGit(() => detectBaseBranch(folder));
      expect(value).toBe(expected);
      expect(starts).toBeGreaterThan(0);
    });
  }

  test("by asking it: a repo in the reftable format, where the installed git has it", () => {
    const project = folderIn(dir, "project");
    if (spawnSync("git", ["init", "-q", "-b", "trunk", "--ref-format=reftable"], { cwd: project }).status !== 0) return;
    expect(gitsAnswer(project)).toBe("trunk");
    expect(detectBaseBranch(project)).toBe("trunk");
  });

  test("when GIT_DIR names another repo, or GIT_CEILING_DIRECTORIES hides this one", () => {
    const project = committed("project", "trunk");
    const other = committed("other", "elsewhere");
    const sub = folderIn(project, "src");
    process.env.GIT_DIR = path.join(other, ".git");
    try {
      expect(gitsAnswer(project)).toBe("elsewhere");
      expect(detectBaseBranch(project)).toBe("elsewhere");
    } finally {
      delete process.env.GIT_DIR;
    }
    process.env.GIT_CEILING_DIRECTORIES = project;
    try {
      expect(gitsAnswer(sub)).toBeNull();
      expect(detectBaseBranch(sub)).toBeNull();
    } finally {
      process.env.GIT_CEILING_DIRECTORIES = scratch;
    }
  });

  test("at each call, so a change between two is seen", () => {
    const clone = cloneOf(committed("upstream", "develop"));
    expect(detectBaseBranch(clone)).toBe("develop");
    git(clone, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/next");
    expect(detectBaseBranch(clone)).toBe("next");
    git(clone, "remote", "set-head", "origin", "--delete");
    git(clone, "checkout", "-q", "-b", "feature");
    expect(detectBaseBranch(clone)).toBe("feature");
  });
});

test("the evidence says where the base branch came from", () => {
  const clone = cloneOf(committed("upstream", "develop"));
  expect(detectBaseBranchWithEvidence(clone)).toEqual({ branch: "develop", from: "origin's default branch" });
  git(clone, "remote", "set-head", "origin", "--delete");
  expect(detectBaseBranchWithEvidence(clone)).toEqual({ branch: "develop", from: "the current branch, as origin names no default branch" });
  git(clone, "checkout", "-q", "--detach");
  expect(detectBaseBranchWithEvidence(clone)).toEqual({ branch: "main", from: "the fallback, as origin names no default branch and HEAD is detached" });
  expect(detectBaseBranchWithEvidence(dir)).toBeNull();
});

test("a branch name is one that git check-ref-format --branch takes and prints as it is", () => {
  const names = ["main", "release/1.0", "feat/a-b_c", "a@b", "a.b", "a,b", "é", "refs/heads/x", "main, dev", "a b", "-x", "a/-x", "", "@", "HEAD", "a/HEAD", "@{-1}", "a@{1}", "a..b", ".a", "a/.b", "a.", "a./b", "a.lock", "a.lock/b", "/a", "a/", "a//b", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", "a\tb", "a\u007fb"];
  const isTakenByGit = (name: string) => {
    const { status, stdout } = spawnSync("git", ["check-ref-format", "--branch", name], { cwd: scratch, encoding: "utf8" });
    return status === 0 && stdout === `${name}\n`;
  };
  expect(names.filter(isBranchName)).toEqual(names.filter(isTakenByGit));
  expect(names.filter(isBranchName)).toContain("release/1.0");
});
