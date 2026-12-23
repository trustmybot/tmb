// projectRootOf from a linked git worktree outside its project's folder: the project of the worktree's
// main checkout, asked of git only where the folder's .git is a file.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { projectRootOf, worktreeProjectOf } from "../../../../src/engine/index.ts";
import { restoreEnv, setEnv } from "../../../lib/env.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

let scratch: string;
let gitLog: string;
let testFlag: string | undefined;

const git = (dir: string, ...args: string[]) => {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
};

function repoAt(dir: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "commit", "-q", "--allow-empty", "-m", "first");
  return dir;
}

function record(dir: string): void {
  const opened = openCopiedProjectStore(dir);
  if (!opened.ok) throw opened.error;
  opened.store.close();
}

function worktreeOf(repo: string, at: string): string {
  git(repo, "worktree", "add", "-q", at, "-b", path.basename(at));
  return at;
}

/** Puts a git first on the PATH that logs each call and runs the real one. */
function logGit(): void {
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  const bin = path.join(scratch, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$@" >> '${gitLog}'\nexec '${real}' "$@"\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  setEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
}

const gitCalls = () => (existsSync(gitLog) ? readFileSync(gitLog, "utf8").trim().split("\n") : []);

beforeEach(() => {
  testFlag = process.env.TMB_TEST;
  delete process.env.TMB_TEST;
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-worktree-project-")));
  gitLog = path.join(scratch, "git.log");
});

afterEach(() => {
  restoreEnv();
  if (testFlag === undefined) delete process.env.TMB_TEST;
  else process.env.TMB_TEST = testFlag;
  rmSync(scratch, { recursive: true, force: true });
});

describe("a linked worktree outside its project's folder", () => {
  test("uses the main checkout's project, from the worktree and from a subfolder of it", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    record(repo);
    const wt = worktreeOf(repo, path.join(scratch, "wt"));
    mkdirSync(path.join(wt, "src"));
    expect(projectRootOf(wt)).toBe(repo);
    expect(projectRootOf(path.join(wt, "src"))).toBe(repo);
    expect(worktreeProjectOf(wt)).toEqual({ mainCheckout: repo, projectDir: repo });
  });

  test("of a repo inside a workspace, uses the workspace's project", () => {
    const workspace = path.join(scratch, "ws");
    const repo = repoAt(path.join(workspace, "api"));
    record(workspace);
    const wt = worktreeOf(repo, path.join(scratch, "wt"));
    expect(projectRootOf(wt)).toBe(workspace);
    expect(worktreeProjectOf(wt)).toEqual({ mainCheckout: repo, projectDir: workspace });
  });

  test("of a project in a subfolder of its repo, finds it from the same path in the worktree and below it", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    const app = path.join(repo, "packages", "app");
    record(app);
    const wt = worktreeOf(repo, path.join(scratch, "wt"));
    const inWt = path.join(wt, "packages", "app");
    mkdirSync(path.join(inWt, "src"), { recursive: true });
    expect(projectRootOf(inWt)).toBe(app);
    expect(projectRootOf(path.join(inWt, "src"))).toBe(app);
    expect(worktreeProjectOf(inWt)).toEqual({ mainCheckout: repo, projectDir: app });
  });

  test("searches the path and its parents only, so a project in another subfolder is not found", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    record(path.join(repo, "packages", "app"));
    const wt = worktreeOf(repo, path.join(scratch, "wt"));
    const other = path.join(wt, "packages", "other");
    mkdirSync(other, { recursive: true });
    expect(projectRootOf(wt)).toBe(wt);
    expect(projectRootOf(other)).toBe(other);
  });

  test("passes over a path the main checkout lacks, or holds as a file", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    record(repo);
    writeFileSync(path.join(repo, "docs"), "a file here, a folder in the worktree\n");
    const wt = worktreeOf(repo, path.join(scratch, "wt"));
    for (const folder of ["docs/deep", "new/deep"]) {
      mkdirSync(path.join(wt, folder), { recursive: true });
      expect(projectRootOf(path.join(wt, folder))).toBe(repo);
    }
  });

  test("keeps a record of its own, or of a folder above it, over the main checkout's", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    record(repo);
    const other = path.join(scratch, "other");
    mkdirSync(other);
    record(other);
    const wt = worktreeOf(repo, path.join(other, "wt"));
    logGit();
    expect(projectRootOf(wt)).toBe(other);
    expect(worktreeProjectOf(wt)).toBeNull();
    expect(gitCalls()).toEqual([]);
  });

  test("is its own folder when the main checkout has no project, or git cannot read the worktree", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    const wt = worktreeOf(repo, path.join(scratch, "wt"));
    expect(projectRootOf(wt)).toBe(wt);
    record(repo);
    writeFileSync(path.join(wt, ".git"), "gitdir: /nowhere\n");
    expect(projectRootOf(wt)).toBe(wt);
    expect(worktreeProjectOf(wt)).toBeNull();
  });

  test("is its own folder for a submodule, whose .git is a file too", () => {
    const library = repoAt(path.join(scratch, "library"));
    const outer = repoAt(path.join(scratch, "outer"));
    git(outer, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "lib");
    record(library);
    expect(projectRootOf(path.join(outer, "lib"))).toBe(path.join(outer, "lib"));
  });

  test("is not one for a repo made with --separate-git-dir, whose .git is a file too", () => {
    const stranger = path.join(scratch, "stranger");
    record(stranger);
    mkdirSync(path.join(stranger, "store"));
    const mine = path.join(scratch, "mine");
    git(scratch, "init", "-q", `--separate-git-dir=${path.join(stranger, "store", ".git")}`, mine);
    expect(projectRootOf(mine)).toBe(mine);
    expect(worktreeProjectOf(mine)).toBeNull();
  });

  test("is not looked for in a test run", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    record(repo);
    const wt = worktreeOf(repo, path.join(scratch, "wt"));
    process.env.TMB_TEST = "1";
    logGit();
    expect(projectRootOf(wt)).toBe(wt);
    expect(worktreeProjectOf(wt)).toBeNull();
    expect(gitCalls()).toEqual([]);
  });
});

describe("git processes", () => {
  test("none starts when the folder or a parent holds a record", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    record(repo);
    mkdirSync(path.join(repo, "src"));
    logGit();
    expect(projectRootOf(repo)).toBe(repo);
    expect(projectRootOf(path.join(repo, "src"))).toBe(repo);
    expect(gitCalls()).toEqual([]);
  });

  test("none starts in a main checkout or outside any repo", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    mkdirSync(path.join(repo, "src"));
    const plain = path.join(scratch, "plain");
    mkdirSync(plain);
    logGit();
    expect(projectRootOf(path.join(repo, "src"))).toBe(path.join(repo, "src"));
    expect(projectRootOf(plain)).toBe(plain);
    expect(gitCalls()).toEqual([]);
  });

  test("one starts in a linked worktree", () => {
    const repo = repoAt(path.join(scratch, "repo"));
    record(repo);
    const wt = worktreeOf(repo, path.join(scratch, "wt"));
    logGit();
    expect(projectRootOf(wt)).toBe(repo);
    expect(gitCalls()).toEqual(["rev-parse --path-format=absolute --git-dir --git-common-dir"]);
  });
});
