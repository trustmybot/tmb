// How much output one git call may read: spawnSync's default of about 1 MB for every caller that
// asks for nothing, and a larger buffer only for a call that asks for one (trustmybot/tmb#470).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runGit, SYSTEM_GIT } from "../../../../src/engine/platform/git.ts";
import { git } from "../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const MB = 1024 * 1024;

let repo: string;
let blob: string;

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-git-buffer-")));
  git(repo, "init", "-q", "-b", "main");
  // A blob of 2 MB: its contents are more output than spawnSync's default buffer holds.
  writeFileSync(path.join(repo, "big.txt"), "x".repeat(2 * MB));
  blob = git(repo, "hash-object", "-w", "big.txt");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("runGit's output buffer", () => {
  test("a call that asks for no buffer keeps the default of about 1 MB: 2 MB of output fails it", () => {
    const result = runGit(repo, ["cat-file", "blob", blob]);
    expect(result.ok).toBe(false);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("ENOBUFS");
  });

  test("a call that asks for a larger buffer reads 2 MB of output whole", () => {
    const result = runGit(repo, ["cat-file", "blob", blob], undefined, { maxOutputBytes: 4 * MB });
    expect(result.ok).toBe(true);
    expect(result.stdout).toHaveLength(2 * MB);
  });

  test("the system git passes the option through", () => {
    expect(SYSTEM_GIT.run(repo, ["cat-file", "blob", blob]).ok).toBe(false);
    expect(SYSTEM_GIT.run(repo, ["cat-file", "blob", blob], undefined, { maxOutputBytes: 4 * MB }).stdout).toHaveLength(2 * MB);
  });

  test("a call under the default reads as before", () => {
    expect(runGit(repo, ["rev-parse", "--is-inside-work-tree"])).toEqual({ ok: true, stdout: "true", stderr: "", status: 0 });
  });
});
