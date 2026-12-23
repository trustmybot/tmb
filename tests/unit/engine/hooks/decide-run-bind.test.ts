// A subagent's start binds it to its run, for a host whose stop names no task: with several runs of
// its role open, the stop of a bound subagent ends its own run, and a stop naming no bound subagent
// keeps the rules it had.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { decide } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { createRecord, event, gateDecisions, project, useDecideProject } from "./decide-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const SESSION = "host-session-1";

function withStore<T>(use: (store: Store) => T): T {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

function seedTasks(count: number): string[] {
  createRecord();
  return withStore((store) => {
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    return Array.from({ length: count }, (_, index) =>
      store.appendTask(PLANNER, { issueId, title: `task ${index}`, spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) }),
    );
  });
}

const spawn = (taskId: string) => decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${taskId}`, hostSessionId: SESSION }));
const start = (agent: string, session = SESSION) => decide(event({ type: "agent-tool-call", role: "worker", action: "SubagentStart", hostAgentId: agent, hostSessionId: session, started: true }));
const stop = (agent: string) => decide(event({ type: "after-agent-stop", role: "worker", action: "worker", hostAgentId: agent, hostSessionId: SESSION, cost: null }));
const openTasks = () => withStore((store) => store.openRuns("worker").map((run) => run.taskId));

describe("a subagent's start binds its run", () => {
  test("to the newest open run of its role in its session, and its stop ends that run among two", () => {
    const [a, b] = seedTasks(2) as [string, string];
    spawn(a);
    const bound = start("agent-a");
    const runA = withStore((store) => store.openRuns("worker", a)[0]!.id);
    expect(bound.reason).toBe(`worker run ${runA} bound to the subagent agent-a that started for it`);
    spawn(b);
    start("agent-b");
    expect(stop("agent-a").reason).toBe(`worker run ${runA} ended, stopped`);
    expect(openTasks()).toEqual([b]);
    stop("agent-b");
    expect(openTasks()).toEqual([]);
  });

  test("a late bound stop fills only its ended run and rejects a conflicting session", () => {
    const [a, b, c] = seedTasks(3) as [string, string, string];
    spawn(a);
    start("agent-a");
    spawn(b);
    start("agent-b");
    const [runA, runB] = withStore((store) => store.openRuns("worker"));
    withStore((store) => {
      for (const run of [runA!, runB!]) store.endRun(PLANNER, run.id, { outcome: "finished", cost: null });
    });
    spawn(c);
    const cost = [{ model: "test-model", inputTokens: 2, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 }];
    const late = (session: string) => decide(event({ type: "after-agent-stop", role: "worker", action: "worker", hostAgentId: "agent-a", hostSessionId: session, cost }));
    expect(late("other-session").reason).toContain("conflicts");
    expect(withStore((store) => store.getRun(runA!.id)?.cost)).toBeNull();
    late(SESSION);
    late(SESSION);
    withStore((store) => {
      expect(store.getRun(runA!.id)).toMatchObject({ endedAt: runA!.endedAt === null ? expect.any(String) : runA!.endedAt, outcome: "finished", cost });
      expect(store.getRun(runB!.id)?.cost).toBeNull();
      expect(store.openRuns("worker").map((run) => run.taskId)).toEqual([c]);
    });
  });

  test("never to a run another session started, nor when the start is not marked as one", () => {
    const [a] = seedTasks(1) as [string];
    spawn(a);
    const before = gateDecisions().length;
    start("agent-a", "other-session");
    decide(event({ type: "agent-tool-call", role: "worker", action: "SubagentStart", hostAgentId: "agent-a", hostSessionId: SESSION }));
    // Neither call bound or reopened a run, so neither is recorded as a decision.
    expect(gateDecisions()).toHaveLength(before);
    expect(withStore((store) => store.agentRun("worker", "host-a", "agent-a"))).toBeNull();
  });

  test("a stop naming an agent no start bound keeps today's rules: two runs open, so neither ends", () => {
    const [a, b] = seedTasks(2) as [string, string];
    spawn(a);
    spawn(b);
    expect(stop("agent-x").reason).toBe("2 worker runs are open and the stop names no task, so none was ended");
    expect(openTasks()).toEqual([a, b]);
  });
});

describe("a resumed Claude Code subagent's second stop takes the stop rules it had", () => {
  // Claude Code raises no binding start: its stop names the subagent on the run, its resume reopens the run.
  const AGENT = "agent-7";
  const claudeStop = (prompt?: string) =>
    decide(event({ type: "after-agent-stop", role: "worker", action: "worker", hostAgentId: AGENT, ...(prompt === undefined ? {} : { prompt }), cost: null }));
  const runOn = (taskId: string) => withStore((store) => store.listTaskRuns(taskId).at(-1)!.id);

  /** Starts a worker on `a`, ends its run by a stop naming AGENT, reopens it by AGENT's tool call; returns the run. */
  function reopenedRun(a: string): string {
    spawn(a);
    const runId = runOn(a);
    expect(claudeStop(`task_id=${a}`).reason).toBe(`worker run ${runId} ended, stopped`);
    expect(decide(event({ type: "agent-tool-call", role: "worker", action: "mcp__tmb__task_brief", hostAgentId: AGENT })).reason).toContain(`worker run ${runId} reopened`);
    expect(withStore((store) => store.boundAgentRun("worker", "host-a", AGENT))).toBeNull();
    return runId;
  }

  test("a resumed subagent ends its own run while another is open", () => {
    const [a, b] = seedTasks(2) as [string, string];
    const runA = reopenedRun(a);
    spawn(b);
    expect(claudeStop().reason).toBe(`worker run ${runA} ended, stopped`);
    expect(openTasks()).toEqual([b]);
  });

  test("a stop naming another task conflicts with the resumed subagent's run", () => {
    const [a, b] = seedTasks(2) as [string, string];
    reopenedRun(a);
    spawn(b);
    expect(claudeStop(`task_id=${b}`).reason).toContain("conflicts");
    expect(openTasks()).toEqual([a, b]);
  });

  test("an unrelated ended run does not take the resumed subagent's stop", () => {
    const [a, c] = seedTasks(2) as [string, string];
    const runA = reopenedRun(a);
    spawn(c);
    const runC = runOn(c);
    withStore((store) => {
      store.updateTask(PLANNER, c, { state: "done", move: { cause: "checks_passed", causeRef: null } });
      store.endRun(PLANNER, runC, { outcome: "finished", cost: null });
    });
    expect(claudeStop().reason).toBe(`worker run ${runA} ended, stopped`);
    expect(openTasks()).toEqual([]);
  });

  test("alone and naming its task, it ends its reopened run as before", () => {
    const [a] = seedTasks(1) as [string];
    const runA = reopenedRun(a);
    expect(claudeStop(`task_id=${a}`).reason).toBe(`worker run ${runA} ended, stopped`);
    expect(openTasks()).toEqual([]);
  });
});
