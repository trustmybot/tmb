// The repos of a project as they are on disk: a repo's root commit, the repos and folders a workspace
// holds, and the one repo of a project that is no workspace.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveRepo, rootCommit } from "../../../../src/engine/index.ts";
import { scanWorkspace } from "../../../../src/engine/workspace/repos.ts";
import { git } from "../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-repos-")));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A git repo in the folder `name` under the test's root, with one empty commit unless `commit` is false. */
function makeRepo(name: string, commit = true): string {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "--quiet", "--initial-branch=main");
  if (commit) git(dir, "commit", "--quiet", "--allow-empty", "-m", `first commit of ${name}`);
  return dir;
}

describe("rootCommit", () => {
  test("names the one root commit, null with no commit, and the smallest sha of several roots", () => {
    const one = makeRepo("one");
    const first = git(one, "rev-parse", "HEAD");
    expect(rootCommit(one)).toBe(first);

    expect(rootCommit(makeRepo("empty", false))).toBeNull();
    expect(rootCommit(root)).toBeNull();

    git(one, "checkout", "--quiet", "--orphan", "other");
    git(one, "commit", "--quiet", "--allow-empty", "-m", "a second root");
    const second = git(one, "rev-parse", "HEAD");
    git(one, "merge", "--quiet", "--allow-unrelated-histories", "-m", "join", "main");
    expect(rootCommit(one)).toBe([first, second].sort()[0]!);
  });
});

describe("scanWorkspace", () => {
  test("finds the repos, skips a linked worktree, and names a folder that is no repo", () => {
    const a = makeRepo("a");
    makeRepo("b");
    git(a, "worktree", "add", "-q", "-b", "side", path.join(root, "a-side"));
    mkdirSync(path.join(root, "notes", "deep"), { recursive: true });
    writeFileSync(path.join(root, "notes", "deep", "data.txt"), "data\n");
    expect(scanWorkspace(root)).toEqual({ repos: ["a", "b"], folders: ["notes"] });
  });
});

describe("resolveRepo in a project of one repo", () => {
  test("is the project folder, named . or not at all, and refuses another name", () => {
    const dir = makeRepo("single");
    const opened = openCopiedProjectStore(dir);
    if (!opened.ok) throw opened.error;
    try {
      expect(resolveRepo(opened.store, dir, undefined)).toMatchObject({ name: null, dir });
      expect(resolveRepo(opened.store, dir, ".")).toMatchObject({ name: null, dir });
      expect(() => resolveRepo(opened.store, dir, "zz")).toThrow("its one repo is ., the project folder");
    } finally {
      opened.store.close();
    }
  });
});
