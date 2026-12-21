// A run's model: the stop's transcript names the exact model and replaces the start's alias, which stays
// in requested_model; with no transcript evidence the start's model stays.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { decide, openProjectStore } from "../../../../src/engine/index.ts";
import type { ModelUsage, Run, Store } from "../../../../src/engine/record/index.ts";
import { createRecord, event, project, useDecideProject } from "./decide-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;

function withStore<T>(use: (store: Store) => T): T {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

const usage = (model: string, outputTokens: number): ModelUsage => ({ model, inputTokens: 1, outputTokens, cacheReadTokens: 1, cacheWriteTokens: 1 });

/** Starts a worker on a fresh task with the start's model, stops it with `stopFields`, and returns its run. */
function runWith(startModel: string | undefined, stopFields: Parameters<typeof event>[0]): Run {
  createRecord();
  const taskId = withStore((store) => {
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    return store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) });
  });
  const prompt = `Carry out the task.\ntask_id=${taskId}`;
  decide(event({ type: "before-agent-start", role: "worker", action: prompt, ...(startModel === undefined ? {} : { model: startModel }) }));
  decide(event({ type: "after-agent-stop", role: "worker", action: "worker", prompt, ...stopFields }));
  return withStore((store) => store.listTaskRuns(taskId)[0]!);
}

describe("a run's model and requested model", () => {
  test("an alias at the start becomes the transcript's exact model at the stop, and the alias stays as requested_model", () => {
    const run = runWith("sonnet", { cost: [usage("claude-sonnet-5-5", 9)], usageSource: "transcript" });
    expect(run).toMatchObject({ model: "claude-sonnet-5-5", requestedModel: "sonnet" });
  });

  test("an exact id at the start stays when the transcript agrees", () => {
    const run = runWith("claude-sonnet-5-5", { cost: [usage("claude-sonnet-5-5", 9)], usageSource: "transcript" });
    expect(run).toMatchObject({ model: "claude-sonnet-5-5", requestedModel: "claude-sonnet-5-5" });
  });

  test("with several models the one with the most output tokens is the model, the first by name on a tie", () => {
    const most = runWith("sonnet", { cost: [usage("claude-haiku-5", 3), usage("claude-sonnet-5-5", 9)], usageSource: "transcript" });
    expect(most.model).toBe("claude-sonnet-5-5");
    const tie = runWith("sonnet", { cost: [usage("b-model", 4), usage("a-model", 4)], usageSource: "transcript" });
    expect(tie.model).toBe("a-model");
  });

  test("with no transcript evidence the start's model stays", () => {
    expect(runWith("sonnet", {})).toMatchObject({ model: "sonnet", requestedModel: "sonnet" });
    expect(runWith("sonnet", { cost: [usage("claude-sonnet-5-5", 9)], usageSource: "host_report" })).toMatchObject({ model: "sonnet", requestedModel: "sonnet" });
    expect(runWith("sonnet", { cost: [], usageSource: "transcript" })).toMatchObject({ model: "sonnet", requestedModel: "sonnet" });
  });

  test("a run whose start named no model has no requested_model, and takes the transcript's model", () => {
    expect(runWith(undefined, { cost: [usage("claude-sonnet-5-5", 9)], usageSource: "transcript" })).toMatchObject({ model: "claude-sonnet-5-5", requestedModel: null });
  });
});
