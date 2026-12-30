// A host that names a subagent's start by a plain `task_name` (Codex) gets that name in the briefs the
// planner starts from; any other host gets none. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type SpawnNamer, OPERATIONS, featureStart, issueCreate, taskBrief, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { withWorkerStart, type TaskBrief } from "../../../../../src/engine/tools/handlers/task-brief.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { FEATURE, HUMAN, PLANNER, REVIEWER, WORKER, commitWork, context, spec, store, useTaskProject } from "../../../../lib/tasks-fixtures.ts";
import { allDone } from "../../../../lib/checklist.ts";

setDefaultTimeout(30_000);

useTaskProject();

const spawnName: SpawnNamer = (title, suffix = "") => title + suffix;
const hostContext = () => ({ ...context(), spawnName });

describe("task_start and task_brief", () => {
  test("on a host that names starts, the brief carries the exact spawn name of the worker", () => {
    const started = taskStart(store, PLANNER, spec(), hostContext());
    expect(started.brief.spawnName).toBe(started.brief.title);
    expect(taskBrief(store, WORKER, { id: started.id }, hostContext()).spawnName).toBe(started.brief.title);
  });

  test("on any other host the brief has no spawn name", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    expect("spawnName" in started.brief).toBe(false);
    expect("spawnName" in taskBrief(store, WORKER, { id: started.id }, context())).toBe(false);
  });

  test("a closed task's brief offers no worker to start", async () => {
    const started = taskStart(store, PLANNER, spec(), hostContext());
    commitWork(started.worktree);
    const closed = await taskClose(store, WORKER, allDone(store, started.id), hostContext());
    expect("spawnName" in closed.brief).toBe(false);
  });
});

describe("withWorkerStart", () => {
  const brief = (fields: Partial<TaskBrief>) => ({ id: "01MAB0000000000000000000AB", state: "in_review", ...fields }) as TaskBrief;

  test("without a namer the brief is returned as it is", () => {
    const given = brief({});
    expect(withWorkerStart(store, given, undefined, null)).toBe(given);
  });
});

describe("feature_brief", () => {
  async function landed(): Promise<void> {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    await taskClose(store, WORKER, allDone(store, started.id), context());
  }

  test("on a host that names starts, carries the reviewer's spawn name from the feature branch", async () => {
    await landed();
    const brief = (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, hostContext())) as FeatureBrief;
    expect(brief.spawnName).toBe(FEATURE);
  });

  test("on any other host it carries none", async () => {
    await landed();
    const brief = (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as FeatureBrief;
    expect("spawnName" in brief).toBe(false);
  });
});

describe("titles without ASCII words", () => {
  const namedContext = () => ({
    ...context(),
    spawnName: (title: string, suffix = "") => /[a-z]/iu.test(title) ? title.toLowerCase().replaceAll(" ", "_") + suffix : "",
  });

  test("falls back to the issue title when only digits survive normalization", () => {
    const started = taskStart(store, PLANNER, spec({ title: "修复登录 2" }), namedContext());
    expect(started.brief).toMatchObject({ title: "修复登录 2", spawnName: "the_goal" });
  });

  test("a planner can supply aliases on task briefs, keeping unique names and retry suffixes", () => {
    const issue = issueCreate(store, HUMAN, { title: "登录" }).id;
    const start = (title: string) => taskStart(store, PLANNER, spec({ issue_id: issue, title }), namedContext());
    const first = start("修复登录");
    const second = start("添加登录");
    expect(first.brief.spawnName).toBeUndefined();
    expect(first.brief.spawnNameHelp).toContain("task_brief");
    const name = (id: string, actor = PLANNER) => taskBrief(store, actor, { id, spawn_alias: "Fix login" }, namedContext());
    expect(() => name(first.id, WORKER)).toThrow("planner");
    expect(() => taskBrief(store, PLANNER, { id: first.id, spawn_alias: "42" }, namedContext())).toThrow("spawn_alias");
    expect(name(first.id)).toMatchObject({ title: "修复登录", spawnName: "fix_login" });
    expect(name(second.id)).toMatchObject({ title: "添加登录", spawnName: "fix_login_2" });
    const run = store.appendRun(WORKER, { role: "worker", taskId: first.id, spawnName: "fix_login" });
    store.endRun(WORKER, run, { outcome: "stopped" });
    expect(taskBrief(store, PLANNER, { id: first.id }, namedContext()).spawnName).toBe("fix_login__attempt_2");
  });

  test("a reviewer alias covers a non-Latin feature branch without changing its name", async () => {
    const feature = "修复登录";
    featureStart(store, HUMAN, { name: feature }, context());
    const started = taskStart(store, PLANNER, spec({ feature }), namedContext());
    commitWork(started.worktree);
    await taskClose(store, WORKER, allDone(store, started.id), context());
    const read = (input = {}, actor = PLANNER) => OPERATIONS.feature_brief.run(store, actor, { feature, ...input }, namedContext()) as Promise<FeatureBrief>;
    const first = await read();
    expect(first.spawnName).toBeUndefined();
    expect(first.spawnNameHelp).toContain("feature_brief");
    await expect(read({ spawn_alias: "Fix login" }, REVIEWER)).rejects.toThrow("planner");
    const named = await read({ spawn_alias: "Fix login" });
    expect(named.spawnName).toBe("fix_login");
    expect(named.reviewLine).toBe("feature=修复登录");
    expect((await read()).spawnName).toBe("fix_login");
  });
});
