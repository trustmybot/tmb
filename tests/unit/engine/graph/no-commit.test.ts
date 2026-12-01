// A repo with no commit yet (trustmybot/tmb#464): the check, and `tmb index` skipping such a repo
// while it indexes the others, then building it once it has its first commit. Runs against real git.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { IndexCommand } from "../../../../src/cli/commands/index-code.ts";
import { graphDbPath, hasNoCommit, openProjectStore, writeSetting } from "../../../../src/engine/index.ts";
import { git } from "../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;
let scratch: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-no-commit-")));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** A repo at `dir` on main, with one committed file unless `commit` is false. */
function repo(dir: string, commit: boolean): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
  if (commit) {
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
  }
}

/** Runs `tmb index` in `dir`; returns its exit code and its lines. */
async function index(dir: string, args: string[] = []): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await new IndexCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => dir }).run(args);
  return { code, out, err };
}

describe("hasNoCommit", () => {
  test("is true in a repo with no commit, and false once it has one", () => {
    const dir = path.join(scratch, "r");
    repo(dir, false);
    expect(hasNoCommit(dir)).toBe(true);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    expect(hasNoCommit(dir)).toBe(false);
  });

  test("is false in a folder that is no repo, which keeps its own refusal", () => {
    const dir = path.join(scratch, "plain");
    mkdirSync(dir);
    expect(hasNoCommit(dir)).toBe(false);
  });
});

describe("tmb index and a repo with no commit", () => {
  test("in a workspace, skips the repo with no commit with its reason, indexes the other, and builds it after its first commit", async () => {
    repo(path.join(scratch, "api"), true);
    repo(path.join(scratch, "web"), false);
    const opened = openProjectStore(scratch, { create: true });
    if (!opened.ok) throw opened.error;
    try {
      writeSetting(opened.store, HUMAN, "repos", { api: { base_branch: "main", checks: [] }, web: { base_branch: "main", checks: [] } });
    } finally {
      opened.store.close();
    }

    const first = await index(scratch);
    expect(first.code).toBe(0);
    expect(first.err).toEqual([]);
    expect(first.out).toContainEqual(expect.stringMatching(/^Indexed api from main at /));
    expect(first.out).toContainEqual(expect.stringContaining("Skipped web: no commit yet"));
    expect(existsSync(graphDbPath(scratch, "api"))).toBe(true);
    expect(existsSync(graphDbPath(scratch, "web"))).toBe(false);

    const json = await index(scratch, ["--json"]);
    expect(JSON.parse(json.out.join("\n"))).toContainEqual({ repo: "web", skipped: "no commit yet" });

    const web = path.join(scratch, "web");
    git(web, "add", ".");
    git(web, "commit", "-q", "-m", "first");
    const second = await index(scratch);
    expect(second.code).toBe(0);
    expect(second.out).toContainEqual(expect.stringMatching(/^Indexed web from main at .*: 1 files/));
    expect(second.out.join("\n")).not.toContain("Skipped");
  });

  test("in a single-repo project with no commit, skips it with the reason and exits 0", async () => {
    repo(scratch, false);
    const opened = openProjectStore(scratch, { create: true });
    if (!opened.ok) throw opened.error;
    try {
      writeSetting(opened.store, HUMAN, "base_branch", "main");
    } finally {
      opened.store.close();
    }
    const run = await index(scratch);
    expect(run).toEqual({ code: 0, out: [expect.stringContaining("Skipped the project's repo: no commit yet")], err: [] });
  });
});
