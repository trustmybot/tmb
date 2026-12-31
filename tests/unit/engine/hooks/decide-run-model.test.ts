// A run's model: only the stop's transcript names it; what the start asked for is requested_model alone, and with no
// transcript evidence the model stays empty.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { configFilePath, decide, registerCommandPair, SESSION_MODEL, writeSetting } from "../../../../src/engine/index.ts";
import type { ModelUsage, Run } from "../../../../src/engine/record/index.ts";
import { createRecord, event, project, useDecideProject, withStore } from "./decide-fixtures.ts";

setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;

const usage = (model: string, outputTokens: number): ModelUsage => ({ model, inputTokens: 1, outputTokens, cacheReadTokens: 1, cacheWriteTokens: 1 });

/** Starts a worker on a fresh task with the start's model, stops it with `stopFields`, and returns its run. */
function runWith(startModel: string | undefined, stopFields: Parameters<typeof event>[0]): Run {
  createRecord();
  const taskId = withStore((store) => {
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    return store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) });
  });
  const prompt = `Carry out the task.\ntask_id=${taskId}`;
  decide(event({ type: "before-agent-start", role: "worker", action: prompt, ...(startModel === undefined ? {} : { requestedModel: startModel }) }));
  decide(event({ type: "after-agent-stop", role: "worker", action: "worker", prompt, ...stopFields }));
  return withStore((store) => store.listTaskRuns(taskId)[0]!);
}

describe("a run's model and requested model", () => {
  test("with several models the one with the most output tokens is the model, the first by name on a tie", () => {
    const most = runWith("sonnet", { cost: [usage("claude-haiku-5", 3), usage("claude-sonnet-5-5", 9)], usageSource: "transcript" });
    expect(most.model).toBe("claude-sonnet-5-5");
    const tie = runWith("sonnet", { cost: [usage("b-model", 4), usage("a-model", 4)], usageSource: "transcript" });
    expect(tie.model).toBe("a-model");
  });

  test("with no transcript evidence the model stays empty, and requested_model says what was asked for", () => {
    expect(runWith("sonnet", {})).toMatchObject({ model: null, requestedModel: "sonnet" });
    expect(runWith("sonnet", { cost: [usage("claude-sonnet-5-5", 9)], usageSource: "host_report" })).toMatchObject({ model: null, requestedModel: "sonnet" });
    expect(runWith("sonnet", { cost: [], usageSource: "transcript" })).toMatchObject({ model: null, requestedModel: "sonnet" });
  });
});

describe("the model a start asks for", () => {
  /** Starts a worker on a fresh task with the role set to `set` on its host, whose commands name a role's model as it is set. */
  function askedWith(set: string | undefined, startModel?: string, beforeStart: () => void = () => {}): string | null {
    createRecord();
    const task = withStore((store) => {
      if (set !== undefined) writeSetting(store, PLANNER, "role_models", { "host-a": { worker: { model: set } }, "host-b": { worker: { model: "other" } } });
      return store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) });
    });
    beforeStart();
    registerCommandPair("host-a", ({ model }) => (model === undefined || model === SESSION_MODEL ? {} : { model }));
    try {
      const started = decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${task}`, ...(startModel === undefined ? {} : { requestedModel: startModel }) }));
      expect(started.decision).toBe("allow");
    } finally {
      registerCommandPair("host-a", () => ({}));
    }
    const run = withStore((store) => store.listTaskRuns(task)[0]!);
    expect(run.model).toBeNull();
    return run.requestedModel;
  }

  test("is the call's own, else the one set for the role on that host", () => {
    expect(askedWith("set-model", "called-model")).toBe("called-model");
    expect(askedWith("set-model")).toBe("set-model");
  });

  test("is none for a role on the session's model, and when the settings cannot be read", () => {
    expect(askedWith(SESSION_MODEL)).toBeNull();
    const breakSettings = () => writeFileSync(configFilePath(withStore((store) => store.folder)), "not = [toml");
    expect(askedWith(undefined, undefined, breakSettings)).toBeNull();
  });
});
