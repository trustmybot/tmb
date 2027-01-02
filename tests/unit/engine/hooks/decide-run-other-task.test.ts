// A worker subagent whose task is over and that is given another one: the call that names the new task opens a run on it, and
// each of the subagent's runs holds its own part of the one file its host keeps.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { type Decision, decide, handleEvent, type TmbEvent } from "../../../../src/engine/index.ts";
import type { ModelUsage, Run } from "../../../../src/engine/record/index.ts";
import { createRecord, event, openTaskInFolder, project, useDecideProject, withStore } from "./decide-fixtures.ts";

setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const SESSION = "host-session-1";
const AGENT = "agent-a";

const at = (time: string) => `2026-12-01T${time}.000Z`;
const clock = (time: string) => setSystemTime(new Date(at(time)));

/** What the subagent's file holds: the output tokens of each request, by its time; each made one tool call. */
let requests: [time: string, outputTokens: number][];
let a: string;
let b: string;

beforeEach(() => {
  requests = [];
  clock("10:00:00");
  createRecord();
  a = openTaskInFolder(PLANNER);
  b = openTaskInFolder(PLANNER);
});
afterEach(() => {
  setSystemTime();
});

const tokens = (outputTokens: number) => ({ inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 });
const usage = (outputTokens: number, lastUsed: string): ModelUsage => ({ model: "m-1", ...tokens(outputTokens), lastUsedAt: at(lastUsed) });

function reading(since = "", until = "9999") {
  const held = requests.filter(([time]) => at(time) >= since && at(time) <= until);
  if (held.length === 0) return { cost: null };
  return {
    cost: [usage(held.reduce((sum, [, tokens]) => sum + tokens, 0), held.at(-1)![0])],
    usageSource: "transcript" as const,
    toolCalls: held.length,
    tools: { Read: { calls: held.length, resultChars: held.length } },
    requests: held.map(([time, outputTokens]) => ({ id: `m-${time}`, model: "m-1", last: at(time), request: { firstUsedAt: null, tier: null, region: null, promptOver: null, promptUpTo: null, ...tokens(outputTokens) } })),
  };
}

const runOf = (id: string): Run => withStore((store) => store.getRun(id)!);
const runsOn = (task: string): Run[] => withStore((store) => store.listTaskRuns(task));

/** The planner starts a worker on `task`. */
function startAt(time: string, task: string): Run {
  clock(time);
  expect(decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${task}`, hostSessionId: SESSION, runner: "worker", effort: "high", billing: "api" })).decision).toBe("allow");
  return runsOn(task).at(-1)!;
}

/** The subagent names `task` in a tmb tool call. */
function nameAt(time: string, task: string, fields: Partial<TmbEvent> = {}): Decision {
  clock(time);
  const action = withStore((store) => store.getTask(task)!.worktree!);
  return decide(event({ role: "worker", action, task, hostAgentId: AGENT, hostSessionId: SESSION, ...fields }));
}

/** The task's close, which ends its open runs. */
function closeAt(time: string, task: string): void {
  clock(time);
  withStore((store) => {
    store.updateTask(PLANNER, task, { state: "in_review", move: { cause: "checks_passed", causeRef: null } });
    for (const run of store.listTaskRuns(task)) if (run.endedAt === null) store.endRun(PLANNER, run.id, { outcome: "finished", cost: null });
  });
}

/** The subagent's stop, which carries the prompt it was first started with. */
function stopAt(time: string, fields: Partial<TmbEvent> = {}): Decision {
  clock(time);
  return decide(event({ type: "after-agent-stop", role: "worker", action: "worker", prompt: `task_id=${a}`, hostAgentId: AGENT, hostSessionId: SESSION, ...reading(), readPart: reading, ...fields }));
}

/** The first task, started, worked on, closed and stopped: 10 tokens before the close and 2 in the last words. */
function workedOnA(): Run {
  const run = startAt("10:00:00", a);
  nameAt("10:00:01", a);
  requests.push(["10:04:00", 10]);
  closeAt("10:05:00", a);
  requests.push(["10:05:30", 2]);
  stopAt("10:06:00");
  expect(runOf(run.id)).toMatchObject({ outcome: "finished", cost: [usage(12, "10:05:30")], toolCalls: 2 });
  return runOf(run.id);
}

describe("a worker resumed on another task", () => {
  test("has one run on it, which its stop ends although that carries the first start's prompt", () => {
    const first = workedOnA();
    requests.push(["10:10:00", 3]);
    expect(nameAt("10:10:05", b).decision).toBe("allow");
    const [run] = runsOn(b);
    expect(run).toMatchObject({ role: "worker", startedAt: at("10:10:05"), endedAt: null, resumedFrom: first.id, runner: "worker", effort: "high", billing: "api", sessionId: first.sessionId });
    expect(withStore((store) => store.boundAgentId(run!.id))).toBe(AGENT);
    nameAt("10:10:06", b);
    requests.push(["10:14:00", 7]);
    closeAt("10:15:00", b);
    requests.push(["10:15:30", 1]);
    stopAt("10:16:00");
    expect(runsOn(b)).toHaveLength(1);
    expect(runOf(run!.id)).toMatchObject({ outcome: "finished", endedAt: at("10:15:30"), model: "m-1", cost: [usage(11, "10:15:30")], toolCalls: 3, tools: { Read: { calls: 3, resultChars: 3 } } });
    expect(runOf(first.id)).toEqual(first);
  });

  test("whose stop comes before the close ends its run stopped, and a resume on the same task reopens it", () => {
    workedOnA();
    nameAt("10:10:05", b);
    requests.push(["10:14:00", 7]);
    expect(stopAt("10:15:00").reason).toBe(`worker run ${runsOn(b)[0]!.id} ended, stopped`);
    nameAt("10:20:00", b);
    expect(runsOn(b)).toMatchObject([{ endedAt: null, outcome: null }]);
    requests.push(["10:21:00", 4]);
    stopAt("10:23:00");
    expect(runsOn(b)).toMatchObject([{ outcome: "stopped", cost: [usage(11, "10:21:00")], toolCalls: 2 }]);
  });

  test("goes on to a third task, each run with its own part", () => {
    workedOnA();
    nameAt("10:10:00", b);
    requests.push(["10:14:00", 7]);
    closeAt("10:15:00", b);
    stopAt("10:16:00");
    const c = withStore(() => openTaskInFolder(PLANNER));
    nameAt("10:20:00", c);
    requests.push(["10:21:00", 5]);
    closeAt("10:22:00", c);
    stopAt("10:23:00");
    expect(runsOn(c)).toMatchObject([{ outcome: "finished", resumedFrom: runsOn(b)[0]!.id, cost: [usage(5, "10:21:00")] }]);
    expect([a, b].map((task) => runsOn(task).map((run) => run.cost![0]!.outputTokens))).toEqual([[12], [7]]);
  });

  test("whose stop measures nothing takes none of the whole file's figures", () => {
    workedOnA();
    nameAt("10:10:00", b);
    stopAt("10:11:00");
    expect(runsOn(b)).toMatchObject([{ outcome: "stopped", cost: null, usageSource: "not_measured", toolCalls: null, model: null }]);
  });

  test("does not go back to its first run while it works on the second, when the first task is reopened", () => {
    workedOnA();
    nameAt("10:10:00", b);
    withStore((store) => store.updateTask(PLANNER, a, { state: "in_progress", move: { cause: "reopened", causeRef: a, note: "more" } }));
    decide(event({ type: "agent-tool-call", role: "worker", action: "question_ask", hostAgentId: AGENT, hostSessionId: SESSION }));
    expect(runsOn(a)).toMatchObject([{ outcome: "finished" }]);
  });
});

test("a worker given another task in the same turn has both runs measured at its one stop", () => {
  const first = startAt("10:00:00", a);
  nameAt("10:00:01", a);
  requests.push(["10:04:00", 10]);
  closeAt("10:05:00", a);
  requests.push(["10:05:30", 2]);
  nameAt("10:06:00", b);
  requests.push(["10:07:00", 7]);
  closeAt("10:08:00", b);
  requests.push(["10:08:30", 1]);
  stopAt("10:09:00");
  expect(runOf(first.id)).toMatchObject({ outcome: "finished", endedAt: at("10:05:00"), cost: [usage(10, "10:04:00")], toolCalls: 1, model: "m-1" });
  expect(runsOn(b)).toMatchObject([{ outcome: "finished", resumedFrom: first.id, cost: [usage(10, "10:08:30")], toolCalls: 3 }]);
});

describe("the end of the host's process while a worker works on another task", () => {
  function endProcess(time: string, endedAt: string | null): void {
    clock(time);
    const subagents = () => [{ hostAgentId: AGENT, role: "worker", endedAt, start: () => ({ prompt: `task_id=${a}`, at: at("10:00:00") }), read: reading }];
    handleEvent({ type: "session-end", projectDir: project, host: "host-a", hostSessionId: SESSION, subagents, read: () => ({ cost: null }) } as Parameters<typeof handleEvent>[0]);
  }

  test("ends its run with the run's own part and leaves the first as it was", () => {
    const first = workedOnA();
    requests.push(["10:10:00", 3]);
    nameAt("10:10:05", b);
    requests.push(["10:14:00", 7]);
    endProcess("10:15:00", null);
    expect(runsOn(b)).toMatchObject([{ outcome: "stopped", stopCause: "canceled", cost: [usage(10, "10:14:00")], toolCalls: 2 }]);
    expect(runOf(first.id)).toEqual(first);
  });

  test("measures the first run too when no stop came between", () => {
    const first = startAt("10:00:00", a);
    nameAt("10:00:01", a);
    requests.push(["10:04:00", 10]);
    closeAt("10:05:00", a);
    nameAt("10:06:00", b);
    requests.push(["10:07:00", 7]);
    endProcess("10:08:00", null);
    expect(runOf(first.id)).toMatchObject({ outcome: "finished", cost: [usage(10, "10:04:00")], toolCalls: 1 });
    expect(runsOn(b)).toMatchObject([{ outcome: "stopped", cost: [usage(7, "10:07:00")], toolCalls: 1 }]);
  });
});

describe("no run opens, and the call is allowed,", () => {
  const allowed = (answer: Decision) => expect(answer.decision).toBe("allow");

  test("when the worker's own task is in progress, before its first stop and after it", () => {
    const run = startAt("10:00:00", a);
    nameAt("10:00:01", a);
    allowed(nameAt("10:01:00", b));
    expect(runsOn(b)).toEqual([]);
    stopAt("10:02:00");
    allowed(nameAt("10:03:00", b));
    expect(runsOn(b)).toEqual([]);
    expect(runOf(run.id).endedAt).toBeNull();
  });

  test("when the named task is not in progress", () => {
    workedOnA();
    closeAt("10:07:00", b);
    allowed(nameAt("10:10:00", b));
    expect(runsOn(b)).toEqual([]);
  });

  test("when a worker's run is open on the named task", () => {
    workedOnA();
    const open = startAt("10:09:00", b);
    allowed(nameAt("10:10:00", b));
    expect(runsOn(b).map((run) => run.id)).toEqual([open.id]);
  });

  test("when its worktree is gone", () => {
    workedOnA();
    withStore((store) => store.updateTask(PLANNER, b, { worktree: `${project}/gone` }));
    clock("10:10:00");
    allowed(decide(event({ role: "worker", action: project, task: b, hostAgentId: AGENT, hostSessionId: SESSION })));
    expect(runsOn(b)).toEqual([]);
  });

  test("when the subagent has no run, or one of another planner's conversation", () => {
    workedOnA();
    allowed(nameAt("10:10:00", b, { hostAgentId: "agent-z" }));
    allowed(nameAt("10:10:00", b, { hostSessionId: "another-session" }));
    allowed(nameAt("10:10:00", b, { hostAgentId: undefined }));
    expect(runsOn(b)).toEqual([]);
  });

  test("when its earlier run never started", () => {
    const run = startAt("10:00:00", a);
    withStore((store) => {
      store.bindRunAgent(PLANNER, run.id, AGENT);
      store.endRun(PLANNER, run.id, { outcome: "stopped", cost: null, stopCause: "not_started", stopDetail: "no agent" });
    });
    closeAt("10:05:00", a);
    allowed(nameAt("10:10:00", b));
    expect(runsOn(b)).toEqual([]);
  });

  test("when the project is frozen", () => {
    workedOnA();
    withStore((store) => store.recordFreeze({ kind: "human" }, { reason: "release" }));
    allowed(nameAt("10:10:00", b));
    expect(runsOn(b)).toEqual([]);
  });

  test("when a first task's brief was only read by a worker of another one", () => {
    workedOnA();
    const c = openTaskInFolder(PLANNER);
    startAt("10:09:00", c);
    nameAt("10:09:30", a, { hostAgentId: "agent-c" });
    allowed(nameAt("10:10:00", b, { hostAgentId: "agent-c" }));
    expect(runsOn(b)).toEqual([]);
  });
});

test("a close refused from inside another open task's worktree stays refused and opens no run", () => {
  workedOnA();
  const c = openTaskInFolder(PLANNER);
  const folder = withStore((store) => store.getTask(c)!.worktree!);
  expect(nameAt("10:10:00", b, { action: folder, closing: true })).toMatchObject({ decision: "deny", worktreeOwner: c });
  expect(runsOn(b)).toEqual([]);
});
