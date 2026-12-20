// tmb's own git readers, which tmb's work uses in place of code-graph's so it runs without the graph:
// each gives code-graph's answer on the same repo.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as codeGraph from "@trustmybot/code-graph";
import { baseCommit, hasNoCommit, resolveCommit } from "../../../../src/engine/platform/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-git-readers-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function repo(name: string): string {
  const dir = path.join(scratch, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  return dir;
}

const commit = (dir: string, message: string): string => {
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
};

/** A repo whose origin/main is set to `remote` and whose main is `local`, as a fetch leaves them. */
function withOrigin(name: string, shape: (dir: string) => { local: string | null; remote: string | null }): { dir: string } {
  const dir = repo(name);
  const { local, remote } = shape(dir);
  if (remote !== null) git(dir, "update-ref", "refs/remotes/origin/main", remote);
  if (local === null) git(dir, "update-ref", "-d", "refs/heads/main");
  else git(dir, "update-ref", "refs/heads/main", local);
  return { dir };
}

describe("tmb's git readers give code-graph's answers", () => {
  test("hasNoCommit: true with no commit, false after one and for a folder that is no repo", () => {
    const empty = repo("empty");
    const notRepo = path.join(scratch, "not-a-repo");
    mkdirSync(notRepo);
    const one = repo("one");
    commit(one, "first");
    for (const dir of [empty, notRepo, one]) expect([dir, hasNoCommit(dir)]).toEqual([dir, codeGraph.hasNoCommit(dir)]);
    expect([hasNoCommit(empty), hasNoCommit(notRepo), hasNoCommit(one)]).toEqual([true, false, false]);
  });

  test("resolveCommit: a branch, HEAD, a tag and a short sha resolve to the commit; a missing ref is null", () => {
    const dir = repo("refs");
    const first = commit(dir, "first");
    git(dir, "tag", "-a", "v1", "-m", "v1");
    for (const ref of ["HEAD", "main", "refs/heads/main", "v1", first.slice(0, 8), "refs/heads/none", "no-such-ref"]) {
      expect([ref, resolveCommit(dir, ref)]).toEqual([ref, codeGraph.resolveCommit(dir, ref)]);
    }
    expect(resolveCommit(dir, "v1")).toBe(first);
    expect(resolveCommit(dir, "no-such-ref")).toBeNull();
  });

  test("baseCommit: local only, origin only, origin ahead, local ahead, diverged and neither", () => {
    const cases = {
      localOnly: withOrigin("local-only", (dir) => ({ local: commit(dir, "a"), remote: null })),
      originOnly: withOrigin("origin-only", (dir) => ({ local: null, remote: commit(dir, "a") })),
      originAhead: withOrigin("origin-ahead", (dir) => {
        const a = commit(dir, "a");
        return { local: a, remote: commit(dir, "b") };
      }),
      localAhead: withOrigin("local-ahead", (dir) => {
        const a = commit(dir, "a");
        return { local: commit(dir, "b"), remote: a };
      }),
      diverged: withOrigin("diverged", (dir) => {
        const a = commit(dir, "a");
        const b = commit(dir, "b");
        git(dir, "reset", "-q", "--hard", a);
        return { local: commit(dir, "c"), remote: b };
      }),
    };
    for (const [name, { dir }] of Object.entries(cases)) expect([name, baseCommit(dir, "main")]).toEqual([name, codeGraph.baseCommit(dir, "main")]);
    const resolved = (name: keyof typeof cases, ref: string) => git(cases[name].dir, "rev-parse", ref);
    expect(baseCommit(cases.originAhead.dir, "main")).toBe(resolved("originAhead", "origin/main"));
    expect(baseCommit(cases.localAhead.dir, "main")).toBe(resolved("localAhead", "refs/heads/main"));
    expect(baseCommit(cases.diverged.dir, "main")).toBe(resolved("diverged", "refs/heads/main"));
    expect(baseCommit(cases.originOnly.dir, "main")).toBe(resolved("originOnly", "origin/main"));
    expect([baseCommit(cases.localOnly.dir, "trunk"), codeGraph.baseCommit(cases.localOnly.dir, "trunk")]).toEqual([null, null]);
  });
});
