// task_close's exclusive claim on the worktree: a second close while the first runs is refused
// without touching the worktree or the record, across processes and in the same process, and a
// finished, refused or killed close never blocks the next one. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { allDone } from "../../../../lib/checklist.ts";
import { git } from "../../../../lib/git.ts";
import { asyncRefusal, commitWork, context, FEATURE, HUMAN, PLANNER, project, spec, store, useTaskProject, WORKER } from "./tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const waitCheck = (startedFile: string, releaseFile: string) =>
  `touch ${JSON.stringify(startedFile)} && while [ ! -f ${JSON.stringify(releaseFile)} ]; do sleep 0.05; done`;

describe("task_close worktree claim", () => {
  test("refuses a second close in the same process while the first runs its checks, changes nothing, and lets the first pass", async () => {
    const startedFile = path.join(project, ".tmb", "check-started");
    const releaseFile = path.join(project, ".tmb", "check-release");
    writeSetting(store, HUMAN, "checks", [waitCheck(startedFile, releaseFile)]);

    const started = taskStart(store, PLANNER, spec(), context());
    const head = commitWork(started.worktree);
    const featureBefore = git(project, "rev-parse", FEATURE);
    const rowBefore = store.getTask(started.id)!;
    const historyBefore = store.history(started.id).length;

    const first = taskClose(store, WORKER, allDone(store, started.id), context());
    const deadline = Date.now() + 10_000;
    while (!existsSync(startedFile)) {
      if (Date.now() >= deadline) throw new Error(`timed out waiting for ${startedFile}`);
      await Bun.sleep(25);
    }
    const runsDuringFirst = store.listCheckRuns(started.id);
    expect(runsDuringFirst).toHaveLength(1);

    const second = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, started.id), context()));
    expect(second.code).toBe("refused");
    expect(second.message).toContain("already running");
    expect(second.message).toContain("since ");
    expect(second.message).toContain("task_brief");
    expect(second.message).toContain("tmb-close.lock");

    // The refused close changed nothing: worktree HEAD, branch, feature tip, task row and check runs.
    expect(git(started.worktree, "rev-parse", "HEAD")).toBe(head);
    expect(git(project, "rev-parse", started.branch)).toBe(head);
    expect(git(project, "rev-parse", FEATURE)).toBe(featureBefore);
    expect(store.getTask(started.id)).toEqual(rowBefore);
    expect(store.history(started.id)).toHaveLength(historyBefore);
    expect(store.listCheckRuns(started.id)).toEqual(runsDuringFirst);

    writeFileSync(releaseFile, "go\n");
    const closed = await first;
    expect(closed.brief).toMatchObject({ state: "done", commitSha: head });
    expect(git(project, "rev-parse", FEATURE)).toBe(head);
    expect(store.listCheckRuns(started.id)).toHaveLength(1);
  });

  test("after a close that passed or one that a check refused, the next close is not refused for the claim", async () => {
    const gate = path.join(project, ".tmb", "pass-gate");
    writeSetting(store, HUMAN, "checks", [`test -f ${JSON.stringify(gate)}`]);

    const started = taskStart(store, PLANNER, spec(), context());
    const head = commitWork(started.worktree);
    const lockFile = path.join(git(started.worktree, "rev-parse", "--absolute-git-dir"), "tmb-close.lock");

    // First close fails its check and releases its claim.
    const failed = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, started.id), context()));
    expect(failed.message).toContain("exited 1");
    expect(failed.message).not.toContain("already running");
    expect(existsSync(lockFile)).toBe(false);

    // Next close after refusal is not blocked by the claim and passes.
    writeFileSync(gate, "ok\n");
    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(closed.brief).toMatchObject({ state: "done", commitSha: head });
    expect(existsSync(lockFile)).toBe(false);

    // Next close after passing is refused because the task is done, not for the claim.
    const afterPass = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, started.id), context()));
    expect(afterPass.message).toContain("is done; only a task in progress closes");
    expect(afterPass.message).not.toContain("already running");
  });

  test("takes over a claim left by an ended process and closes cleanly", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const head = commitWork(started.worktree);
    const lockFile = path.join(git(started.worktree, "rev-parse", "--absolute-git-dir"), "tmb-close.lock");
    const deadPid = spawnSync(process.execPath, ["--version"]).pid;
    writeFileSync(lockFile, `${deadPid}\n2026-01-01T00:00:00.000Z`);

    // The lock file is inside the worktree's git folder, so git status never sees it.
    expect(git(started.worktree, "status", "--porcelain")).toBe("");

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(closed.brief).toMatchObject({ state: "done", commitSha: head });
    expect(git(project, "rev-parse", FEATURE)).toBe(head);
  });
});
