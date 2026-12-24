// A workspace's close pushes the feature branch through the repo's own pre-push hook, which runs this
// checkout's tmb, so tmb's gate judges the backup push.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openProjectStore } from "../../../src/engine/index.ts";
import { featureStart, issueCreate, taskClose, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { git } from "../../lib/git.ts";
import { TMB_COMMAND } from "../../lib/paths.ts";
import { a, HUMAN, PLANNER, setUpEachTest, WORKER, workspace } from "../../unit/engine/workspace/workspace-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest(TMB_COMMAND);

test("a task's close in a workspace pushes its feature branch past the repo's push gate", async () => {
  const opened = openProjectStore(workspace, { create: false });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const context = { projectDir: workspace };
    const issueId = issueCreate(store, HUMAN, { title: "The goal", repo: "a" }, context).id;
    featureStart(store, PLANNER, { name: "feat/x", repo: "a" }, context);
    const started = taskStart(store, PLANNER, { issue_id: issueId, kind: "code", feature: "feat/x", intent: "Change a", files: ["src"], criteria: ["SC1"] }, context);
    mkdirSync(path.join(started.worktree, "src"));
    writeFileSync(path.join(started.worktree, "src", "one.ts"), "one\n");
    git(started.worktree, "add", "src");
    git(started.worktree, "commit", "-q", "-m", "one");
    const head = git(started.worktree, "rev-parse", "HEAD");

    const closed = await taskClose(store, WORKER, { id: started.id }, context);
    expect(closed.push).toMatchObject({ result: "pushed" });
    expect(git(a, "ls-remote", "origin", "refs/heads/feat/x")).toStartWith(head);
  } finally {
    store.close();
  }
});
