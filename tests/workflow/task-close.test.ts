// Workflow simulation: a task's close, scripted as the tool calls a planner and a worker make
// through the tool server, with no model. The project's check fails until the fix lands, so the
// close must wait for it, and a closed task never closes twice.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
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
});
