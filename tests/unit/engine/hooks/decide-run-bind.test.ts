// A subagent's start binds it to its run, for a host whose stop names no task: with several runs of
// its role open, the stop of a bound subagent ends its own run, and a stop naming no bound subagent
// keeps the rules it had.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { decide, openProjectStore } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { createRecord, event, gateDecisions, project, useDecideProject } from "./decide-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const SESSION = "host-session-1";

function withStore<T>(use: (store: Store) => T): T {
  const opened = openProjectStore(project, { create: true });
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
