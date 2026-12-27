// Base branch detection, in temporary git repositories.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { detectBaseBranch, FALLBACK_BASE_BRANCH } from "../../../../src/engine/index.ts";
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

test("a branch name is one that git check-ref-format --branch takes and prints as it is", () => {
  const names = ["main", "release/1.0", "feat/a-b_c", "a@b", "a.b", "a,b", "é", "refs/heads/x", "main, dev", "a b", "-x", "a/-x", "", "@", "HEAD", "a/HEAD", "@{-1}", "a@{1}", "a..b", ".a", "a/.b", "a.", "a./b", "a.lock", "a.lock/b", "/a", "a/", "a//b", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", "a\tb", "a\u007fb"];
  const isTakenByGit = (name: string) => {
    const { status, stdout } = spawnSync("git", ["check-ref-format", "--branch", name], { cwd: scratch, encoding: "utf8" });
    return status === 0 && stdout === `${name}\n`;
  };
  expect(names.filter(isBranchName)).toEqual(names.filter(isTakenByGit));
  expect(names.filter(isBranchName)).toContain("release/1.0");
});
