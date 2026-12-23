// A host that names a subagent's start by a plain `task_name` (Codex) gets that name in the briefs the
// planner starts from; any other host gets none. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OPERATIONS, taskBrief, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { withSpawnNames, type TaskBrief } from "../../../../../src/engine/tools/handlers/task-brief.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { FEATURE, PLANNER, WORKER, commitWork, context, spec, store, useTaskProject } from "./tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const spawnName = (kind: string, id: string) => `${kind}_${id.toLowerCase()}`;
const hostContext = () => ({ ...context(), spawnName });

describe("task_start and task_brief", () => {
  test("on a host that names starts, the brief carries the exact spawn name of the worker", () => {
    const started = taskStart(store, PLANNER, spec(), hostContext());
    expect(started.brief.spawnName).toBe(`task_${started.id.toLowerCase()}`);
    expect(taskBrief(store, WORKER, { id: started.id }, hostContext()).spawnName).toBe(`task_${started.id.toLowerCase()}`);
  });

  test("on any other host the brief has no spawn name", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    expect("spawnName" in started.brief).toBe(false);
    expect("spawnName" in taskBrief(store, WORKER, { id: started.id }, context())).toBe(false);
  });

  test("a closed task's brief offers no worker to start", async () => {
    const started = taskStart(store, PLANNER, spec(), hostContext());
    commitWork(started.worktree);
    const closed = await taskClose(store, WORKER, { id: started.id }, hostContext());
    expect("spawnName" in closed.brief).toBe(false);
  });
});

describe("withSpawnNames", () => {
  const brief = (fields: Partial<TaskBrief>) => ({ id: "01MAB0000000000000000000AB", state: "in_review", ...fields }) as TaskBrief;

  test("a truest task's review line carries the reviewer's spawn name", () => {
    const named = withSpawnNames(brief({ review: { reviewLine: "review_task=01MAB0000000000000000000AB" } as TaskBrief["review"] }), spawnName);
    expect(named.review?.spawnName).toBe("review_task_01mab0000000000000000000ab");
    expect("spawnName" in named).toBe(false);
  });

  test("without a namer the brief is returned as it is", () => {
    const given = brief({});
    expect(withSpawnNames(given, undefined)).toBe(given);
  });
});

describe("feature_brief", () => {
  async function landed(): Promise<void> {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    await taskClose(store, WORKER, { id: started.id }, context());
  }

  test("on a host that names starts, carries the reviewer's spawn name by the feature's record id", async () => {
    await landed();
    const brief = (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, hostContext())) as FeatureBrief;
    expect(brief.spawnName).toBe(`feature_${store.findFeature(FEATURE)!.id.toLowerCase()}`);
  });

  test("on any other host it carries none", async () => {
    await landed();
    const brief = (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as FeatureBrief;
    expect("spawnName" in brief).toBe(false);
  });
});
