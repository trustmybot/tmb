// Doctor's finding on worktrees with none of tmb's wiring names the command that clears each one
// (trustmybot/tmb#575); doctor removes none of them itself.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { runChecks, runDoctorCommand } from "../../../src/cli/commands/doctor/index.ts";
import { git } from "../../lib/git.ts";
import { answering, env, io, of, project, root, setUpEachTest } from "./doctor-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("unwired sessions", () => {
  test("a leftover worktree's line names the git command that removes it, and --fix leaves it on disk", async () => {
    // git lists the worktree by its real path.
    const worktree = path.join(realpathSync(root), "project-2");
    git(project, "worktree", "add", "-q", "-b", "by-hand", worktree);
    const [found] = of(runChecks(env()), "unwired sessions");
    expect(found!.status).toBe("warn");
    expect(found!.details).toEqual([expect.stringContaining(`${worktree}: `)]);
    expect(found!.details![0]).toContain(`remove it with \`git -C ${project} worktree remove ${worktree}\``);
    expect(found!.fix!.say).toContain("git -C <repo> worktree remove <worktree>");

    await runDoctorCommand(["--fix"], env(), io(answering("y", "y", "y").ask).io);
    expect(existsSync(worktree)).toBe(true);
  });

  test("the command for a worktree whose path has a space removes it from any folder", () => {
    const worktree = path.join(realpathSync(root), "project 2");
    git(project, "worktree", "add", "-q", "-b", "by-hand", worktree);
    const [found] = of(runChecks(env()), "unwired sessions");
    const command = /remove it with `(.*)`$/.exec(found!.details![0]!)![1]!;
    const ran = Bun.spawnSync(["sh", "-c", command], { cwd: root });
    expect(ran.stderr.toString()).toBe("");
    expect(ran.exitCode).toBe(0);
    expect(existsSync(worktree)).toBe(false);
  });
});
