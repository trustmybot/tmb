// The repos tests/lib/project.ts makes start no background git maintenance: it writes and removes files in
// `.git/objects` after the commit has returned, while a test copies or removes the repo.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "../../lib/git.ts";
import { emptyRepo, gitRepo, newRepoIn } from "../../lib/project.ts";

setDefaultTimeout(30_000);

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-project-helper-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Whether a commit in `repo` starts `git maintenance`, by git's own trace of the commands it runs. */
function commitStartsMaintenance(repo: string): boolean {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "traced"], {
    cwd: repo, env: { ...process.env, GIT_TRACE: "1" }, encoding: "utf8", timeout: 10_000,
  });
  expect(result.status).toBe(0);
  return /git maintenance run/.test(result.stderr);
}

describe("a repo made by the tests' helper starts no background git maintenance", () => {
  test("a repo made by git alone does start it, so the trace shows it", () => {
    const repo = path.join(scratch, "plain");
    mkdirSync(repo);
    git(repo, "init", "-q");
    git(repo, "config", "maintenance.auto", "true");
    expect(commitStartsMaintenance(repo)).toBe(true);
  });

  test("gitRepo, in a new folder and in one that holds files", () => {
    const copied = path.join(scratch, "copied");
    gitRepo(copied, { "a.txt": "a\n" });
    expect(commitStartsMaintenance(copied)).toBe(false);
    const filled = path.join(scratch, "filled");
    mkdirSync(path.join(filled, "src"), { recursive: true });
    gitRepo(filled, { "a.txt": "a\n" });
    expect(commitStartsMaintenance(filled)).toBe(false);
  });

  test("emptyRepo and newRepoIn", () => {
    const empty = path.join(scratch, "empty");
    emptyRepo(empty);
    expect(commitStartsMaintenance(empty)).toBe(false);
    expect(commitStartsMaintenance(newRepoIn(scratch, "new"))).toBe(false);
  });
});
