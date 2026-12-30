// A run's effort: its start's request, from the call or else its role's on the host, until the stop's transcript
// says what it ran at.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { configFilePath, decide, registerHostModels, SESSION_MODEL, type TmbEvent, writeSetting } from "../../../../src/engine/index.ts";
import type { Run } from "../../../../src/engine/record/index.ts";
import { createRecord, event, project, useDecideProject, withStore } from "./decide-fixtures.ts";

setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const COST = [{ model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }];

function openTask(): string {
  createRecord();
  return withStore((store) =>
    store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) }),
  );
}

const start = (task: string, effort?: string) => decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${task}`, ...(effort === undefined ? {} : { effort }) }));
const stop = (task: string, effort?: string) =>
  decide(event({ type: "after-agent-stop", role: "worker", action: "worker", prompt: `task_id=${task}`, cost: COST, usageSource: "transcript", ...(effort === undefined ? {} : { effort }) }));
const runOf = (task: string): Run => withStore((store) => store.listTaskRuns(task)[0]!);
const setModels = (models: unknown) => withStore((store) => writeSetting(store, PLANNER, "role_models", models));

describe("the effort a start asks for", () => {
  test("is the call's own, over the role's", () => {
    const task = openTask();
    start(task, "max");
    expect(runOf(task)).toMatchObject({ effort: "max", effortSource: "asked" });
  });

  test("is else the project's pair for the role on that host, over its header's", () => {
    const task = openTask();
    setModels({ "host-a": { worker: { model: "x", effort: "high" } }, "host-b": { worker: { model: "x", effort: "low" } } });
    start(task);
    expect(runOf(task)).toMatchObject({ effort: "high", effortSource: "asked" });
  });

  test("is else the role's header's", () => {
    const task = openTask();
    start(task);
    expect(runOf(task)).toMatchObject({ effort: "medium", effortSource: "asked" });
  });

  test("is none for a role on the session's model, or a pair with no effort", () => {
    for (const pair of [{ model: SESSION_MODEL }, { model: "x" }]) {
      const task = openTask();
      setModels({ "host-a": { worker: pair } });
      start(task);
      expect(runOf(task)).toMatchObject({ effort: null, effortSource: null });
    }
  });

  test("is none on a host that takes no effort, whatever the role's header or pair names", () => {
    registerHostModels("host-a", { takesNoEffort: true });
    try {
      for (const models of [{}, { "host-a": { worker: { model: "x", effort: "high" } } }]) {
        const task = openTask();
        setModels(models);
        start(task);
        expect(runOf(task)).toMatchObject({ effort: null, effortSource: null });
        stop(task, "low");
        expect(runOf(task)).toMatchObject({ effort: "low", effortSource: "transcript" });
      }
    } finally {
      registerHostModels("host-a", {});
    }
  });

  test("is none when the settings file cannot be read, and the start goes on", () => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), "not = [toml");
    expect(start(task).decision).toBe("allow");
    expect(runOf(task)).toMatchObject({ effort: null, effortSource: null });
  });

  test.each([
    { fromLocalSession: true },
    { billing: "api" },
  ] satisfies Partial<TmbEvent>[])("refuses a constrained native start with unreadable settings (%j)", (context) => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), "not = [toml");
    expect(decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${task}`, ...context }))).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining("does not parse as TOML"),
    });
    expect(runOf(task)).toBeUndefined();
  });

  test("refuses a native start when the supplied role model configuration is invalid", () => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), '[role_models.host-a.worker]\nmodel = 1\n');
    expect(start(task)).toMatchObject({ decision: "deny", reason: expect.stringContaining("model") });
    expect(runOf(task)).toBeUndefined();
  });
});

describe("native role model bounds when another setting is invalid", () => {
  const startRole = (role: "worker" | "reviewer", task: string, model: string, effort: string) =>
    decide(event({ type: "before-agent-start", role, action: `task_id=${task}`, requestedModel: model, effort }));

  test.each(["worker", "reviewer"] as const)("applies the %s's configured model and effort", (role) => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), [
      "base_branch = 17",
      `[role_models.host-a.${role}]`,
      'model = "allowed"',
      'effort = "high"',
      'choices = [{ model = "allowed", effort = "high" }]',
    ].join("\n"));

    for (const [model, effort] of [["wrong", "high"], ["allowed", "low"]] as const) {
      expect(startRole(role, task, model, effort)).toMatchObject({
        decision: "deny",
        reason: expect.stringContaining("outside its allowed choices"),
      });
    }
    expect(runOf(task)).toBeUndefined();
    expect(startRole(role, task, "allowed", "high").decision).toBe("allow");
    expect(runOf(task)).toMatchObject({ role, requestedModel: "allowed", effort: "high" });
  });

  test("refuses a start when a role model table follows malformed TOML", () => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), 'bad = [toml\n[role_models.host-a.worker]\nmodel = "allowed"\n');

    expect(startRole("worker", task, "wrong", "high")).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining("does not parse as TOML"),
    });
    expect(runOf(task)).toBeUndefined();
  });

  test.each(["worker", "reviewer"] as const)("refuses an invalid %s role model", (role) => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), `base_branch = 17\n[role_models.host-a.${role}]\nmodel = 1\n`);

    expect(startRole(role, task, "wrong", "high")).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining(`the role ${role}'s model`),
    });
    expect(runOf(task)).toBeUndefined();
  });
});

describe("the effort a stop's transcript shows", () => {
  test("replaces what the start asked for, and a stop that shows none leaves it", () => {
    const shown = openTask();
    start(shown);
    stop(shown, "low");
    expect(runOf(shown)).toMatchObject({ endedAt: expect.any(String), effort: "low", effortSource: "transcript" });
    const silent = openTask();
    start(silent);
    stop(silent);
    expect(runOf(silent)).toMatchObject({ endedAt: expect.any(String), effort: "medium", effortSource: "asked" });
  });

  test("lands on a run that ended with its task before the stop came", () => {
    const task = openTask();
    start(task);
    withStore((store) => {
      store.updateTask(PLANNER, task, { state: "done", move: { cause: "checks_passed", causeRef: null } });
      store.endRun(PLANNER, runOf(task).id, { outcome: "finished" });
    });
    const { endedAt } = runOf(task);
    stop(task, "high");
    expect(runOf(task)).toMatchObject({ endedAt, outcome: "finished", effort: "high", effortSource: "transcript" });
  });
});
