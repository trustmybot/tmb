// The batched git reads answer as git does when it is asked about one branch or one commit at a time.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ancestry, mergesChangeNothing, RepoRefs, resolveCommit, runGit } from "../../../../src/engine/platform/index.ts";
import { git } from "../../../lib/git.ts";
import { commitOne, gitRepo } from "../../../lib/project.ts";

setDefaultTimeout(30_000);
const GONE = "1234567890".repeat(4);
let repo: string;
let first: string;

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), "tmb-git-batch-"));
  first = gitRepo(repo, { "a.txt": "a\n" });
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

/** A commit of the files of `tree` on `parents`, on no branch. */
const commitOn = (message: string, ...parents: string[]): string => git(repo, "commit-tree", `${first}^{tree}`, ...parents.flatMap((parent) => ["-p", parent]), "-m", message);

describe("RepoRefs", () => {
  test("a branch, a symbolic ref, an annotated tag, and a name git does not have answer as rev-parse does", () => {
    git(repo, "branch", "feat/x");
    git(repo, "symbolic-ref", "refs/heads/alias", "refs/heads/main");
    git(repo, "symbolic-ref", "refs/heads/dangling", "refs/heads/nowhere");
    git(repo, "tag", "-a", "v1", "-m", "v1");
    git(repo, "tag", "-a", "v2", "v1", "-m", "a tag of a tag");
    git(repo, "update-ref", "refs/remotes/origin/tagged", git(repo, "rev-parse", "v2"));
    const refs = new RepoRefs();
    for (const ref of ["refs/heads/main", "refs/heads/feat/x", "refs/heads/alias", "refs/remotes/origin/tagged"]) {
      expect([ref, refs.commitOf(repo, ref), refs.has(repo, ref)]).toEqual([ref, first, true]);
    }
    for (const ref of ["refs/heads/dangling", "refs/heads/missing", "refs/heads/feat", "refs/heads/MAIN"]) {
      expect([ref, refs.commitOf(repo, ref)]).toEqual([ref, resolveCommit(repo, ref)]);
      expect([ref, refs.has(repo, ref)]).toEqual([ref, runGit(repo, ["show-ref", "--verify", "--quiet", ref]).ok]);
    }
  });

  test("a branch at a commit the repo lacks leaves the other branches readable", () => {
    writeFileSync(path.join(repo, ".git", "refs", "heads", "broken"), `${GONE}\n`);
    const refs = new RepoRefs();
    expect(refs.commitOf(repo, "refs/heads/main")).toBe(first);
    expect(refs.commitOf(repo, "refs/heads/broken")).toBeNull();
    expect(refs.has(repo, "refs/heads/broken")).toBeNull();
  });

  test("a folder that is no repo has no commit, and git cannot tell whether it has the branch", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "tmb-no-repo-"));
    try {
      const refs = new RepoRefs();
      expect(refs.commitOf(folder, "refs/heads/main")).toBeNull();
      expect(refs.has(folder, "refs/heads/main")).toBeNull();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("holds what it read until it is told to forget the repo", () => {
    const refs = new RepoRefs();
    expect(refs.commitOf(repo, "refs/heads/main")).toBe(first);
    const moved = commitOne(repo, "b.txt", "b\n");
    expect(refs.commitOf(repo, "refs/heads/main")).toBe(first);
    refs.forget(repo);
    expect(refs.commitOf(repo, "refs/heads/main")).toBe(moved);
  });
});

describe("ancestry", () => {
  /** What git says of one pair. */
  const asked = (ancestor: string, descendant: string): boolean | null => {
    const { ok, status } = runGit(repo, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return ok ? true : status === 1 ? false : null;
  };

  test("every pair of a history with forks, merges and a second root answers as merge-base --is-ancestor does", () => {
    const left = commitOn("left", first);
    const right = commitOn("right", first);
    const merge = commitOn("merge", left, right);
    const after = commitOn("after", merge);
    const beside = commitOn("beside", right);
    const crossed = commitOn("crossed", beside, left);
    const root = commitOn("another root");
    const joined = commitOn("joined", root, after);
    for (const commits of [[left, right, merge, after, beside, crossed], [merge, after, joined], [first, left, right, merge, after, beside, crossed, root, joined, GONE]]) {
      const pairs = commits.flatMap((ancestor) => commits.map((descendant) => ({ dir: repo, ancestor, descendant })));
      expect(ancestry(pairs)).toEqual(pairs.map(({ ancestor, descendant }) => asked(ancestor, descendant)));
    }
  });

  test("asks about several repos at once come back in their order, and none gives none", () => {
    const other = mkdtempSync(path.join(tmpdir(), "tmb-git-batch-other-"));
    try {
      const old = gitRepo(other, { "o.txt": "o\n" });
      const later = commitOne(other, "p.txt", "p\n");
      const next = commitOne(repo, "b.txt", "b\n");
      expect(
        ancestry([
          { dir: repo, ancestor: first, descendant: next },
          { dir: other, ancestor: later, descendant: old },
          { dir: repo, ancestor: next, descendant: first },
          { dir: other, ancestor: old, descendant: "refs/heads/main" },
          { dir: other, ancestor: first, descendant: later },
        ]),
      ).toEqual([true, false, false, true, null]);
      expect(ancestry([])).toEqual([]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe("mergesChangeNothing", () => {
  test("tells a squashed branch from one with work left and one that conflicts, and one bad commit spoils no other answer", () => {
    git(repo, "checkout", "-q", "-b", "squashed");
    const squashed = commitOne(repo, "s.txt", "s\n");
    git(repo, "checkout", "-q", "-b", "left", first);
    const left = commitOne(repo, "l.txt", "l\n");
    git(repo, "checkout", "-q", "-b", "conflicting", first);
    const conflicting = commitOne(repo, "a.txt", "theirs\n");
    git(repo, "checkout", "-q", "main");
    commitOne(repo, "s.txt", "s\n");
    const base = commitOne(repo, "a.txt", "ours\n");
    const asks = [conflicting, squashed, left, squashed].map((commit) => ({ dir: repo, base, commit }));
    expect(mergesChangeNothing(asks)).toEqual([false, true, false, true]);
    expect(mergesChangeNothing([...asks, { dir: repo, base, commit: GONE }, { dir: repo, base: GONE, commit: squashed }])).toEqual([false, true, false, true, false, false]);
  });
});
