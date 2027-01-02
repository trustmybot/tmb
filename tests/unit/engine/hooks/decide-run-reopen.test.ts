// A subagent the host resumes after its stop ended its run: its next tmb call reopens that run, so its
// verdict and its cost land on it, and its next stop ends it again (trustmybot/tmb#736). A resumed
// subagent's transcript goes on in the same file, so the second stop's reading holds both stretches.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { decide } from "../../../../src/engine/index.ts";
import { type ModelUsage, PANEL_REPORT, type Run } from "../../../../src/engine/record/index.ts";
import { openRunsOf, verdictRunOf } from "../../../../src/engine/team/index.ts";
import { createRecord, event, gateCalls, openTaskInFolder, project, useDecideProject, withStore } from "./decide-fixtures.ts";

setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const AGENT = "agent-7";

function usage(model: string, inputTokens: number, outputTokens: number): ModelUsage {
  return { model, inputTokens, outputTokens, cacheReadTokens: 1, cacheWriteTokens: 2 };
}

function runOf(id: string): Run {
  return withStore((store) => store.getRun(id)!);
}

/** A feature branch and a task in progress with its worktree, in a fresh record. */
function seed(): { featureId: string; taskId: string } {
  createRecord();
  return withStore((store) => {
    const featureId = store.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) });
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    const worktree = mkdtempSync(path.join(project, "wt-"));
    const taskId = store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_progress", worktree, featureId });
    return { featureId, taskId };
  });
}

const REVIEW_PROMPT = "Review the branch.\nfeature=feat/goal";

function reviewerStart(): string {
  const answer = decide(event({ type: "before-agent-start", role: "reviewer", action: REVIEW_PROMPT }));
  expect(answer.decision).toBe("allow");
  return withStore((store) => store.openRuns("reviewer")[0]!.id);
}

function stop(role: string, prompt: string, fields: Parameters<typeof event>[0] = {}) {
  return decide(event({ type: "after-agent-stop", role, action: role, prompt, hostAgentId: AGENT, ...fields }));
}

function toolCall(role: string, tool: string, hostAgentId = AGENT) {
  return decide(event({ type: "agent-tool-call", role, action: tool, hostAgentId }));
}

describe("a resumed reviewer's run reopens", () => {
  test.each(["open", "pr_open", "approved"] as const)("in feature state %s, the verdict lands on its reopened run and the second stop replaces the first's cost", (state) => {
    const { featureId } = seed();
    const runId = reviewerStart();
    const first = stop("reviewer", REVIEW_PROMPT, { cost: [usage("m-1", 10, 5)], usageSource: "transcript", toolCalls: 3, tools: { Read: { calls: 3, resultChars: 30 } } });
    expect(first.reason).toBe(`reviewer run ${runId} ended, stopped`);
    expect(runOf(runId)).toMatchObject({ outcome: "stopped", cost: [usage("m-1", 10, 5)] });
    expect(withStore((store) => openRunsOf(store, "host-a"))).toHaveLength(0);

    withStore((store) => store.updateFeature(PLANNER, featureId, { state }));

    // The host resumes the reviewer once its background job ends; its feature_review call reopens the run.
    const reopened = toolCall("reviewer", "mcp__tmb__feature_review");
    expect(reopened.decision).toBe("allow");
    expect(reopened.reason).toContain(`reviewer run ${runId} reopened`);
    expect(runOf(runId)).toMatchObject({ endedAt: null, outcome: null, stopCause: null, cost: [usage("m-1", 10, 5)] });
    // feature_review's checks: an open reviewer run of this host, and the one naming the branch takes the verdict.
    expect(withStore((store) => openRunsOf(store, "host-a").map((run) => run.id))).toEqual([runId]);
    expect(withStore((store) => verdictRunOf(store, "host-a", { featureId })?.id)).toBe(runId);
    // The reopen is a run event naming the subagent, and the gate decision names the run.
    expect(withStore((store) => store.history(runId).at(-1)!.data)).toEqual({ ended_at: null, outcome: null, reopened_for: AGENT });
    expect(gateCalls().at(-1)).toMatchObject({ runId });

    withStore((store) => store.appendReview(PLANNER, { featureId, commitSha: "c".repeat(40), verdict: "pass", runId }));
    // The transcript now holds both stretches: the first stop's tokens and calls, and the resumed ones.
    const whole = [usage("m-1", 14, 7), usage("m-2", 7, 1)];
    const second = stop("reviewer", REVIEW_PROMPT, { cost: whole, usageSource: "transcript", toolCalls: 5, tools: { Read: { calls: 4, resultChars: 35 }, Bash: { calls: 1, resultChars: 9 } } });
    expect(second.reason).toBe(`reviewer run ${runId} ended, finished`);
    const ended = runOf(runId);
    expect(ended.outcome).toBe("finished");
    expect(ended.endedAt).not.toBeNull();
    // Counted once: the whole reading, not it added to the first stop's.
    expect(ended.cost).toMatchObject(whole);
    expect(ended).toMatchObject({ usageSource: "transcript", toolCalls: 5, tools: { Read: { calls: 4, resultChars: 35 }, Bash: { calls: 1, resultChars: 9 } } });
  });

  test("a reviewer that recorded a panel report finished, as one that recorded a verdict did", () => {
    const { featureId } = seed();
    const runId = reviewerStart();
    withStore((store) => store.appendReview(PLANNER, { featureId, commitSha: "c".repeat(40), verdict: PANEL_REPORT, runId }));
    expect(stop("reviewer", REVIEW_PROMPT).reason).toBe(`reviewer run ${runId} ended, finished`);
  });

  test("a second stop with no cost keeps the first stop's cost and its source", () => {
    seed();
    const runId = reviewerStart();
    stop("reviewer", REVIEW_PROMPT, { cost: [usage("m-1", 10, 5)], usageSource: "transcript" });
    toolCall("reviewer", "mcp__tmb__feature_brief");
    stop("reviewer", REVIEW_PROMPT, { cost: null });
    expect(runOf(runId)).toMatchObject({ outcome: "stopped", cost: [usage("m-1", 10, 5)], usageSource: "transcript" });
  });

  test("a run that was never reopened takes its one stop's cost as it is", () => {
    seed();
    const runId = reviewerStart();
    stop("reviewer", REVIEW_PROMPT, { cost: [usage("m-1", 10, 5)], usageSource: "transcript", toolCalls: 1 });
    expect(runOf(runId)).toMatchObject({ cost: [usage("m-1", 10, 5)], toolCalls: 1 });
  });
});

describe("a resumed worker's run reopens", () => {
  test("its task_close naming its task reopens the run, which task_close's run checks see open, and its next stop ends it", () => {
    const { taskId } = seed();
    const prompt = `task_id=${taskId}`;
    decide(event({ type: "before-agent-start", role: "worker", action: prompt }));
    const runId = withStore((store) => store.openRuns("worker", taskId)[0]!.id);
    stop("worker", prompt, { cost: [usage("m-1", 3, 3)], usageSource: "transcript" });
    expect(withStore((store) => store.openRuns("worker", taskId))).toHaveLength(0);

    const answer = decide(event({ type: "worker-in-folder", role: "worker", task: taskId, action: project, closing: true, hostAgentId: AGENT }));
    expect(answer.decision).toBe("allow");
    expect(answer.reason).toContain(`worker run ${runId} reopened`);
    // task_close's check finds the caller's open run on its task by role and host.
    expect(withStore((store) => store.openRuns("worker", taskId).filter((run) => run.host === "host-a").map((run) => run.id))).toEqual([runId]);

    stop("worker", prompt, { cost: [usage("m-1", 5, 4)], usageSource: "transcript" });
    expect(runOf(runId)).toMatchObject({ outcome: "stopped", cost: [usage("m-1", 5, 4)] });
  });

  test("a second resume after the second stop reopens it again", () => {
    const { taskId } = seed();
    const prompt = `task_id=${taskId}`;
    decide(event({ type: "before-agent-start", role: "worker", action: prompt }));
    const runId = withStore((store) => store.openRuns("worker", taskId)[0]!.id);
    stop("worker", prompt);
    toolCall("worker", "mcp__tmb__task_review");
    stop("worker", prompt);
    expect(toolCall("worker", "mcp__tmb__task_review").reason).toContain(`worker run ${runId} reopened`);
    expect(runOf(runId).endedAt).toBeNull();
  });
});

describe("a run that moved on is not reopened", () => {
  test.each(["merged", "closed", "abandoned"] as const)("a reviewer run in feature state %s", (state) => {
    const { featureId } = seed();
    const runId = reviewerStart();
    stop("reviewer", REVIEW_PROMPT);
    withStore((store) => store.updateFeature(PLANNER, featureId, { state }));

    expect(toolCall("reviewer", "mcp__tmb__feature_review")).toEqual({ decision: "allow" });
    expect(runOf(runId)).toMatchObject({ outcome: "stopped", endedAt: expect.any(String) });
  });

  test("a run a newer reviewer run on the same branch superseded", () => {
    const { featureId } = seed();
    const runId = reviewerStart();
    stop("reviewer", REVIEW_PROMPT);
    const newer = reviewerStart();
    expect(newer).not.toBe(runId);
    withStore((store) => store.updateFeature(PLANNER, featureId, { state: "pr_open" }));
    expect(toolCall("reviewer", "mcp__tmb__feature_review").reason).toBeUndefined();
    expect(runOf(runId).outcome).toBe("stopped");
  });

  test("a run ended as not_started, by a failed start", () => {
    const { taskId } = seed();
    const prompt = `task_id=${taskId}`;
    decide(event({ type: "before-agent-start", role: "worker", action: prompt }));
    const runId = withStore((store) => store.openRuns("worker", taskId)[0]!.id);
    decide(event({ type: "agent-start-failed", role: "worker", action: prompt, hostAgentId: AGENT }));
    expect(runOf(runId).stopCause).toBe("not_started");
    expect(toolCall("worker", "mcp__tmb__task_close").reason).toBeUndefined();
    expect(runOf(runId).endedAt).not.toBeNull();
  });

  test("a worker run whose task is closed", () => {
    const { taskId } = seed();
    const prompt = `task_id=${taskId}`;
    decide(event({ type: "before-agent-start", role: "worker", action: prompt }));
    const runId = withStore((store) => store.openRuns("worker", taskId)[0]!.id);
    stop("worker", prompt);
    withStore((store) => store.updateTask(PLANNER, taskId, { state: "done", move: { cause: "checks_passed", causeRef: null } }));
    expect(decide(event({ type: "worker-in-folder", role: "worker", task: taskId, action: project, hostAgentId: AGENT })).reason).not.toContain("reopened");
    expect(runOf(runId).endedAt).not.toBeNull();
  });

  test("another subagent's call, or one naming no subagent, reopens nothing and records no decision", () => {
    seed();
    const runId = reviewerStart();
    stop("reviewer", REVIEW_PROMPT);
    const before = gateCalls().length;
    expect(toolCall("reviewer", "mcp__tmb__feature_review", "agent-other")).toEqual({ decision: "allow" });
    expect(decide(event({ type: "agent-tool-call", role: "reviewer", action: "mcp__tmb__feature_review" }))).toEqual({ decision: "allow" });
    expect(gateCalls()).toHaveLength(before);
    expect(runOf(runId).endedAt).not.toBeNull();
  });
});

describe("a worker resumed on its task, which its close ends before its next stop,", () => {
  const SESSION = "host-session-1";
  const at = (time: string) => `2026-12-01T${time}.000Z`;
  const clock = (time: string) => setSystemTime(new Date(at(time)));
  /** What the subagent's one file holds: the output tokens of each request, by its time; each made one tool call. */
  let requests: [time: string, outputTokens: number][];
  let task: string;

  beforeEach(() => {
    requests = [];
    clock("10:00:00");
    createRecord();
    task = openTaskInFolder(PLANNER);
  });
  afterEach(() => {
    setSystemTime();
  });

  const tokens = (outputTokens: number) => ({ inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 });
  function reading(since = "", until = "9999") {
    const held = requests.filter(([time]) => at(time) >= since && at(time) <= until);
    if (held.length === 0) return { cost: null };
    return {
      cost: [{ model: "m-1", ...tokens(held.reduce((sum, [, count]) => sum + count, 0)), lastUsedAt: at(held.at(-1)![0]) }],
      usageSource: "transcript" as const,
      effort: "high",
      provider: "anthropic",
      toolCalls: held.length,
      tools: { Read: { calls: held.length, resultChars: held.length } },
      requests: held.map(([time, count]) => ({ id: `m-${time}`, model: "m-1", last: at(time), request: { firstUsedAt: null, tier: null, region: null, promptOver: null, promptUpTo: null, ...tokens(count) } })),
    };
  }
  const onlyRunOn = (id: string): Run => {
    const runs = withStore((store) => store.listTaskRuns(id));
    expect(runs).toHaveLength(1);
    return runs[0]!;
  };
  const requestIds = (id: string) => withStore((store) => store.modelRequests.requestsOf({ of: "run", id: onlyRunOn(id).id }).map((request) => request.id).sort());

  function startAt(time: string): void {
    clock(time);
    expect(decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${task}`, hostSessionId: SESSION })).decision).toBe("allow");
  }
  function nameAt(time: string, id: string): string | undefined {
    clock(time);
    const action = withStore((store) => store.getTask(id)!.worktree!);
    return decide(event({ type: "worker-in-folder", role: "worker", action, task: id, hostAgentId: AGENT, hostSessionId: SESSION })).reason;
  }
  function closeAt(time: string, id: string): void {
    clock(time);
    withStore((store) => {
      store.updateTask(PLANNER, id, { state: "in_review", move: { cause: "checks_passed", causeRef: null } });
      for (const run of store.openRuns("worker", id)) store.endRun(PLANNER, run.id, { outcome: "finished", cost: null });
    });
  }
  function stopAt(time: string, fields: Parameters<typeof event>[0] = {}) {
    clock(time);
    return stop("worker", `task_id=${task}`, { hostSessionId: SESSION, ...reading(), readPart: reading, ...fields });
  }
  /** A first stretch of 10 tokens, whose stop measures the run, and a second of 7, whose close ends it. */
  function closedInSecondStretch(): void {
    startAt("10:00:00");
    requests.push(["10:04:00", 10]);
    stopAt("10:05:00");
    expect(onlyRunOn(task)).toMatchObject({ outcome: "stopped", toolCalls: 1, cost: [{ outputTokens: 10 }] });
    expect(nameAt("10:10:00", task)).toContain("reopened");
    requests.push(["10:12:00", 7]);
    closeAt("10:15:00", task);
  }

  test("has one run with the usage of both stretches, each once, and its end and outcome from the close", () => {
    closedInSecondStretch();
    stopAt("10:16:00");
    expect(onlyRunOn(task)).toMatchObject({
      outcome: "finished", endedAt: at("10:15:00"), cost: [{ model: "m-1", outputTokens: 17 }], toolCalls: 2, tools: { Read: { calls: 2, resultChars: 2 } },
      usageSource: "transcript", model: "m-1", effort: "high", provider: "anthropic",
    });
    expect(requestIds(task)).toEqual(["m-10:04:00", "m-10:12:00"]);
  });

  test("keeps that usage at a stop with the same or fewer tokens, or one given again for the first turn", () => {
    closedInSecondStretch();
    stopAt("10:16:00");
    const before = onlyRunOn(task);
    stopAt("10:17:00");
    stopAt("10:18:00", reading("", at("10:05:00")));
    stopAt("10:19:00", { turn: { startedAt: at("10:00:00"), endedAt: at("10:05:00") } });
    expect(onlyRunOn(task)).toEqual(before);
  });

  test("takes nothing of a later turn from the first turn's stop given again before its own", () => {
    closedInSecondStretch();
    stopAt("10:16:00", { turn: { startedAt: at("10:00:00"), endedAt: at("10:05:00") } });
    expect(onlyRunOn(task)).toMatchObject({ outcome: "finished", endedAt: at("10:15:00"), cost: [{ outputTokens: 10 }], toolCalls: 1 });
  });

  test("gives its run both stretches at the stop that ends its next task's run, and nothing of that task", () => {
    const next = openTaskInFolder(PLANNER);
    closedInSecondStretch();
    nameAt("10:16:00", next);
    requests.push(["10:17:00", 300]);
    closeAt("10:18:00", next);
    stopAt("10:19:00");
    expect(onlyRunOn(task)).toMatchObject({ outcome: "finished", endedAt: at("10:15:00"), cost: [{ outputTokens: 17 }], toolCalls: 2 });
    expect(onlyRunOn(next)).toMatchObject({ outcome: "finished", cost: [{ outputTokens: 300 }], toolCalls: 1 });
    expect(requestIds(task)).toEqual(["m-10:04:00", "m-10:12:00"]);
    expect(requestIds(next)).toEqual(["m-10:17:00"]);
  });

  test("takes nothing from a later turn on a task that no run was opened for", () => {
    closedInSecondStretch();
    stopAt("10:16:00");
    const before = onlyRunOn(task);
    requests.push(["10:20:00", 300]);
    stopAt("10:21:00");
    expect(onlyRunOn(task)).toEqual(before);
  });

  test("takes nothing when it ended as not started", () => {
    startAt("10:00:00");
    decide(event({ type: "agent-start-failed", role: "worker", action: `task_id=${task}`, hostAgentId: AGENT, hostSessionId: SESSION }));
    withStore((store) => store.runs.nameRunAgent(PLANNER, store.listTaskRuns(task)[0]!, AGENT));
    requests.push(["10:04:00", 10]);
    stopAt("10:05:00");
    expect(onlyRunOn(task)).toMatchObject({ stopCause: "not_started", cost: null });
  });
});

test("a resumed worker whose turn made no tmb call has its later stop's larger reading on its run, while its task is in progress", () => {
  const { taskId } = seed();
  const prompt = `task_id=${taskId}`;
  decide(event({ type: "before-agent-start", role: "worker", action: prompt }));
  const runId = withStore((store) => store.openRuns("worker", taskId)[0]!.id);
  stop("worker", prompt, { cost: [usage("m-1", 3, 3)], usageSource: "transcript", toolCalls: 1 });
  stop("worker", prompt, { cost: [usage("m-1", 5, 4)], usageSource: "transcript", toolCalls: 2 });
  expect(runOf(runId)).toMatchObject({ outcome: "stopped", cost: [usage("m-1", 5, 4)], toolCalls: 2 });
});
