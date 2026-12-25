// Workflow simulation: a task's close, scripted as the tool calls a planner and a worker make
// through the tool server, with no model. The project's check fails until the fix lands, so the
// close must wait for it, and a closed task never closes twice.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isProcessRunning } from "../../src/engine/index.ts";
import { callJson, callRefused, tmbProcesses } from "../lib/tmb-processes.ts";
import { closing } from "../lib/checklist.ts";

setDefaultTimeout(30_000);

const VALUE_FILE = "value.txt";
const CHECK = `grep -qx right ${VALUE_FILE}`;

const { git, tmbJson, setUpProject, connect, cleanup, tool } = tmbProcesses("tmb-workflow-");
afterAll(cleanup);

/** Writes the value file in the worktree and commits it, as a worker would; returns the commit. */
function commitValue(worktree: string, value: string): string {
  writeFileSync(path.join(worktree, VALUE_FILE), `${value}\n`);
  git(worktree, "add", VALUE_FILE);
  git(worktree, "commit", "-q", "-m", `value ${value}`);
  return git(worktree, "rev-parse", "HEAD");
}

describe("closing a task", () => {
  test("is refused while the check fails, succeeds once the fix is committed, and is refused a second time", async () => {
    const project = setUpProject(CHECK, { [VALUE_FILE]: "wrong\n" });
    const issue = tool(project, "issue_create", { title: "The value is wrong" });
    const client = await connect(project);
    try {
      await callJson(client, "feature_start", { name: "feat/value" });
      const started = await callJson(client, "task_start", {
        issue_id: issue.id,
        kind: "code",
        intent: "Make the value right",
        files: [VALUE_FILE],
        criteria: ["SC1: the value is right"],
      });
      const worker = { id: started.id, role: "worker" };
      const close = { ...closing(started), role: "worker" };

      // 1. The worker commits a change that keeps the check failing: the close is refused and the task stays open.
      const stillWrong = commitValue(started.worktree, "still wrong");
      const refused = await callRefused(client, "task_close", close);
      expect(refused).toContain(`\`${CHECK}\` exited 1`);
      expect(refused).toContain(`task ${started.id} stays in progress`);
      expect(await callJson(client, "task_brief", worker)).toMatchObject({ state: "in_progress", commitSha: null });
      expect((await callJson<any[]>(client, "task_list", {})).map((task) => task.id)).toEqual([started.id]);

      // 2. The fix is committed: the close succeeds and records the commit it checked.
      const fix = commitValue(started.worktree, "right");
      expect(fix).not.toBe(stillWrong);
      const closed = await callJson(client, "task_close", close);
      expect(closed.brief).toMatchObject({ state: "done", commitSha: fix });
      expect(closed.checks).toMatchObject([{ command: CHECK, status: "passed", exitCode: 0 }]);
      expect(await callJson(client, "task_list", { state: "done" })).toMatchObject([{ id: started.id, state: "done", commitSha: fix }]);

      // 3. A second close of the same task is refused, and the record keeps the first.
      const again = await callRefused(client, "task_close", close);
      expect(again).toContain(`task ${started.id} is done; only a task in progress closes`);
      expect(await callJson(client, "task_brief", worker)).toMatchObject({ state: "done", commitSha: fix });
    } finally {
      await client.close();
    }
  });

  test("refuses a second close from another process and from the same process while the first runs, and lets the first pass", async () => {
    const project = setUpProject(CHECK, { [VALUE_FILE]: "wrong\n" });
    const startedFile = path.join(project, ".tmb", "wf-close-started");
    const releaseFile = path.join(project, ".tmb", "wf-close-release");
    const gateCheck = `touch ${JSON.stringify(startedFile)} && while [ ! -f ${JSON.stringify(releaseFile)} ]; do sleep 0.05; done`;
    const issue = tool(project, "issue_create", { title: "Concurrent close" });
    const client1 = await connect(project);
    const client2 = await connect(project);
    try {
      await callJson(client1, "feature_start", { name: "feat/concurrent" });
      const started = await callJson(client1, "task_start", {
        issue_id: issue.id,
        kind: "code",
        intent: "Change value under a slow check",
        files: [VALUE_FILE],
        criteria: ["SC1: the value is right"],
        checks: [gateCheck],
      });
      const head = commitValue(started.worktree, "right");
      const featureBefore = git(project, "rev-parse", "feat/concurrent");
      const lockFile = path.join(git(started.worktree, "rev-parse", "--absolute-git-dir"), "tmb-close.lock");
      const close = { ...closing(started), role: "worker" };

      const first = callJson(client1, "task_close", close);
      const deadline = Date.now() + 10_000;
      while (!existsSync(startedFile)) {
        if (Date.now() >= deadline) throw new Error("first close did not reach its check");
        await Bun.sleep(25);
      }
      const historyDuringFirst = await callJson(client2, "task_history", { id: started.id });

      // Another process is refused at once.
      const fromOther = await callRefused(client2, "task_close", close);
      expect(fromOther).toContain(`a close of task ${started.id} is already running`);
      expect(fromOther).toContain("since ");
      expect(fromOther).toContain("task_brief");
      expect(fromOther).toContain(lockFile);

      // The same process is refused the same way.
      const fromSame = await callRefused(client1, "task_close", close);
      expect(fromSame).toContain(`a close of task ${started.id} is already running`);
      expect(fromSame).toContain("since ");
      expect(fromSame).toContain("task_brief");
      expect(fromSame).toContain(lockFile);

      // Neither refused close changed the worktree, branches, task row or check runs.
      expect(git(started.worktree, "rev-parse", "HEAD")).toBe(head);
      expect(git(project, "rev-parse", started.branch)).toBe(head);
      expect(git(project, "rev-parse", "feat/concurrent")).toBe(featureBefore);
      expect(await callJson(client2, "task_brief", { id: started.id, role: "worker" })).toMatchObject({ state: "in_progress", commitSha: null });
      expect(await callJson(client2, "task_history", { id: started.id })).toEqual(historyDuringFirst);

      // Releasing the first close lets it pass and fold as usual.
      writeFileSync(releaseFile, "go\n");
      const closed = await first;
      expect(closed.brief).toMatchObject({ state: "done", commitSha: head });
      expect(git(project, "rev-parse", "feat/concurrent")).toBe(head);
      const after = await callJson(client2, "task_history", { id: started.id });
      expect(after.trail.filter((entry: { what: string }) => entry.what === "check_run")).toHaveLength(1);
    } finally {
      writeFileSync(releaseFile, "go\n");
      await client1.close();
      await client2.close();
    }
  });

  test("takes over the claim after a closing process is killed", async () => {
    const project = setUpProject(CHECK, { [VALUE_FILE]: "wrong\n" });
    const startedFile = path.join(project, ".tmb", "wf-kill-started");
    const releaseFile = path.join(project, ".tmb", "wf-kill-release");
    const gateCheck = `touch ${JSON.stringify(startedFile)} && while [ ! -f ${JSON.stringify(releaseFile)} ]; do sleep 0.05; done`;
    const issue = tool(project, "issue_create", { title: "Killed close" });
    const client1 = await connect(project);
    const client2 = await connect(project);
    try {
      await callJson(client1, "feature_start", { name: "feat/killed" });
      const started = await callJson(client1, "task_start", {
        issue_id: issue.id,
        kind: "code",
        intent: "Close after killed process",
        files: [VALUE_FILE],
        criteria: ["SC1: the value is right"],
        checks: [gateCheck],
      });
      const head = commitValue(started.worktree, "right");
      const lockFile = path.join(git(started.worktree, "rev-parse", "--absolute-git-dir"), "tmb-close.lock");
      const close = { ...closing(started), role: "worker" };

      const first = callJson(client1, "task_close", close).catch(() => null);
      const deadline = Date.now() + 10_000;
      while (!existsSync(startedFile)) {
        if (Date.now() >= deadline) throw new Error("first close did not reach its check");
        await Bun.sleep(25);
      }

      // Kill the first close's server process with SIGKILL so its finally never runs.
      const holderPid = Number.parseInt(readFileSync(lockFile, "utf8"), 10);
      expect(isProcessRunning(holderPid)).toBe(true);
      process.kill(holderPid, "SIGKILL");
      while (isProcessRunning(holderPid)) await Bun.sleep(25);
      await first;
      expect(existsSync(lockFile)).toBe(true);

      // Let the next close's check pass at once, and ensure the killed process's claim is taken over.
      writeFileSync(releaseFile, "go\n");
      const closed = await callJson(client2, "task_close", close);
      expect(closed.brief).toMatchObject({ state: "done", commitSha: head });
      expect(git(project, "rev-parse", "feat/killed")).toBe(head);
    } finally {
      writeFileSync(releaseFile, "go\n");
      await client1.close().catch(() => {});
      await client2.close();
    }
  });
});
