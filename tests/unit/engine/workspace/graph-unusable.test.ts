// In a workspace only the repo whose graph cannot be built is refused.
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { graphDbPath } from "../../../../src/engine/graph/index.ts";
import { openProjectStore, writeSetting } from "../../../../src/engine/index.ts";
import { featureStart, issueCreate, issueGet, OPERATIONS, runTool } from "../../../../src/engine/tools/handlers/index.ts";
import { HUMAN, PLANNER, setUpEachTest, workspace } from "../../../lib/workspace-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const REVIEWER = { kind: "agent" as const, role: "reviewer", host: "host-a" };

test("the other repo's lookups, tasks and reviews work, and issue tools work for the broken one", async () => {
  const opened = openProjectStore(workspace, { create: false });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const context = () => ({ projectDir: workspace });
    featureStart(store, PLANNER, { name: "feat/a", repo: "a" }, context());
    featureStart(store, PLANNER, { name: "feat/b", repo: "b" }, context());
    const issue = issueCreate(store, HUMAN, { title: "The goal", repo: "a" }, context()).id;
    await buildFirstGraph(workspace, store, "b");
    const file = graphDbPath(workspace, "a");
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "not a database at all ".repeat(200));

    const find = (repo: string) => runTool("code_graph_find", store, PLANNER, { query: "hello", repo }, context());
    const start = async (feature: string) => OPERATIONS.task_start.run(store, PLANNER, { issue_id: issue, kind: "code", feature, intent: "Change", files: ["src"], criteria: ["SC1"] }, context());
    const review = async (feature: string) => OPERATIONS.feature_brief.run(store, REVIEWER, { feature }, context());
    for (const call of [() => find("a"), () => start("feat/a"), () => review("feat/a")]) {
      await expect(call()).rejects.toThrow("The code graph of the repo a cannot be built");
    }
    expect(await find("b")).toHaveProperty("hits");
    expect(await start("feat/b")).toHaveProperty("worktree");
    expect(await review("feat/b")).toHaveProperty("tip");
    expect(issueGet(store, PLANNER, { id: issue }).issue.id).toBe(issue);
  } finally {
    store.close();
  }
});
