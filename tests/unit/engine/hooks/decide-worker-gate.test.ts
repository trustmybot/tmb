// The worker gate: what decide allows and denies a worker outside and inside its task's worktree.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Decision, decide } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { project, useDecideProject, event, createRecord, gateDecisions } from "./decide-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useDecideProject();

describe("the worker gate", () => {
  const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;

  function withStore<T>(use: (store: Store) => T): T {
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    try {
      return use(opened.store);
    } finally {
      opened.store.close();
    }
  }

  /** An open task whose worktree folder exists; the gate reads only the record and the folder. */
  function openTask(state = "in_progress", repo?: string | null): string {
    const worktree = mkdtempSync(path.join(project, "wt-"));
    return withStore((store) => {
      const issueId = store.createIssue(PLANNER, { title: "goal", repoId: store.registerRepo(PLANNER, repo ?? null) });
      return store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state, worktree, ...(repo === undefined ? {} : { repo }) });
    });
  }

  function workerStart(prompt: string): Decision {
    return decide(event({ type: "before-agent-start", role: "worker", action: prompt }));
  }

  function gitInit(dir: string): void {
    mkdirSync(dir, { recursive: true });
    expect(spawnSync("git", ["init", "-q"], { cwd: dir, timeout: 10_000 }).status).toBe(0);
  }

  test("denies a worker start whose prompt names no task, a task not in the record, a done task or a missing worktree", () => {
    createRecord();
    const closed = openTask("done");
    const gone = openTask();
    withStore((store) => rmSync(store.getTask(gone)!.worktree!, { recursive: true }));
    const cases: [string, string][] = [
      ["just do it", "names no task"],
      [`task_id=${newId()}`, "is in the record"],
      [`task_id=${closed}`, "is done"],
      [`task_id=${gone}`, "is missing"],
    ];
    for (const [prompt, why] of cases) {
      const answer = workerStart(prompt);
      expect(answer.decision).toBe("deny");
      expect(answer.reason).toContain(why);
      expect(answer.reason).toContain("task_start");
    }
    withStore((store) => expect(store.openRuns("worker")).toEqual([]));
    expect(gateDecisions().map((decision) => decision.decision)).toEqual(["deny", "deny", "deny", "deny"]);
  });

  test("allows a worker start naming an open task with its worktree, recording a run start; the stop ends it", () => {
    createRecord();
    const taskId = openTask();
    const answer = workerStart(`Carry out the task.\ntask_id=${taskId.toLowerCase()}`);
    expect(answer.decision).toBe("allow");
    const [run] = withStore((store) => store.openRuns("worker"));
    expect(run).toMatchObject({ taskId, role: "worker", endedAt: null, createdBy: { kind: "agent", role: "worker", host: "host-a" } });
    expect(run!.startedAt).toBeString();

    expect(decide(event({ type: "after-agent-stop", role: "worker", action: "worker" })).decision).toBe("allow");
    withStore((store) => {
      expect(store.openRuns("worker")).toEqual([]);
      expect(store.history(run!.id).map((e) => e.type)).toEqual(["created", "updated"]);
    });
    expect(gateDecisions().map((decision) => decision.reason)).toEqual([
      expect.stringContaining(`started on open task ${taskId}`),
      `worker run ${run!.id} ended, stopped`,
    ]);
  });

  test("a stop that names no task ends nothing while several worker runs are open; one naming its task ends that run", () => {
    createRecord();
    const first = openTask();
    const second = openTask();
    workerStart(`task_id=${first}`);
    workerStart(`task_id=${second}`);
    decide(event({ type: "after-agent-stop", role: "worker", action: "worker" }));
    withStore((store) => expect(store.openRuns("worker").map((run) => run.taskId)).toEqual([first, second]));
    expect(gateDecisions().at(-1)!.reason).toContain("none was ended");

    decide(event({ type: "after-agent-stop", role: "worker", task: second, action: "worker" }));
    withStore((store) => expect(store.openRuns("worker").map((run) => run.taskId)).toEqual([first]));
  });

  test("a new worker start on a task ends that task's older open run as stopped, so the next stop ends the new one (trustmybot/tmb#459)", () => {
    createRecord();
    const taskId = openTask();
    const other = openTask();
    workerStart(`task_id=${taskId}`);
    workerStart(`task_id=${other}`);
    const [crashed] = withStore((store) => store.openRuns("worker", taskId));
    workerStart(`task_id=${taskId}`);
    withStore((store) => {
      expect(store.getRun(crashed!.id)).toMatchObject({ outcome: "stopped", cost: null });
      expect(store.getRun(crashed!.id)!.endedAt).toBeString();
      expect(store.openRuns("worker", taskId).map((run) => run.id)).not.toContain(crashed!.id);
      expect(store.openRuns("worker").map((run) => run.taskId)).toEqual([other, taskId]);
    });
  });

  test("a worker run whose task left the open state ends finished, and keeps the cost its stop carried", () => {
    createRecord();
    const taskId = openTask();
    workerStart(`task_id=${taskId}`);
    const [run] = withStore((store) => store.openRuns("worker"));
    withStore((store) => store.updateTask(PLANNER, taskId, { state: "in_review", move: { cause: "checks_passed", causeRef: null } }));
    const cost = [{ model: "claude-opus-5-5", inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheWriteTokens: 8 }];
    expect(decide(event({ type: "after-agent-stop", role: "worker", action: "worker", cost })).reason).toBe(`worker run ${run!.id} ended, finished`);
    withStore((store) => expect(store.getRun(run!.id)).toMatchObject({ outcome: "finished", cost }));
  });

  test("a reviewer run that recorded no review ends stopped, with no cost when its stop carried none", () => {
    createRecord();
    decide(event({ type: "before-agent-start", role: "reviewer", action: "review" }));
    const [run] = withStore((store) => store.openRuns("reviewer"));
    decide(event({ type: "after-agent-stop", role: "reviewer", action: "reviewer" }));
    withStore((store) => expect(store.getRun(run!.id)).toMatchObject({ outcome: "stopped", cost: null }));
  });

  test("records a reviewer's start and stop as a run with no task", () => {
    createRecord();
    expect(decide(event({ type: "before-agent-start", role: "reviewer", action: "review" })).decision).toBe("allow");
    withStore((store) => expect(store.openRuns("reviewer").map((run) => run.taskId)).toEqual([null]));
    expect(decide(event({ type: "after-agent-stop", role: "reviewer", action: "reviewer" })).reason).toContain("ended");
    withStore((store) => expect(store.openRuns("reviewer")).toEqual([]));
  });

  test("leaves other roles' starts and stops as they were: allowed, with no run", () => {
    createRecord();
    expect(decide(event({ type: "before-agent-start", role: "explorer", action: "look" }))).toEqual({ decision: "allow" });
    expect(decide(event({ type: "after-agent-stop", role: "explorer", action: "explorer" }))).toEqual({ decision: "allow" });
    withStore((store) => expect([...store.openRuns("worker"), ...store.openRuns("reviewer")]).toEqual([]));
  });

  test("a worker start the host failed to make ends its run stopped, so the next stop is not left with two open runs (trustmybot/tmb#285)", () => {
    createRecord();
    const first = openTask();
    const second = openTask();
    workerStart(`task_id=${first}`);
    workerStart(`task_id=${second}`);
    const [, failed] = withStore((store) => store.openRuns("worker"));

    const answer = decide(event({ type: "agent-start-failed", role: "worker", action: `task_id=${second}` }));
    expect(answer).toEqual({ decision: "allow", reason: `worker run ${failed!.id} ended, stopped: its start failed, so no worker ran` });
    withStore((store) => {
      expect(store.getRun(failed!.id)).toMatchObject({ outcome: "stopped", cost: null });
      expect(store.openRuns("worker").map((run) => run.taskId)).toEqual([first]);
    });
    // The worker that did start stops; with one run open, its stop ends it.
    expect(decide(event({ type: "after-agent-stop", role: "worker", action: "worker" })).reason).toContain("ended");
    withStore((store) => expect(store.openRuns("worker")).toEqual([]));
  });

  test("a failed start ends nothing when no run of its own is open, and a failed reviewer start ends the reviewer run", () => {
    createRecord();
    const taskId = openTask();
    expect(decide(event({ type: "agent-start-failed", role: "worker", action: `task_id=${taskId}` })).reason).toContain("no worker run on task");
    expect(decide(event({ type: "agent-start-failed", role: "worker", action: "no task" })).reason).toContain("opened no run");
    workerStart(`task_id=${taskId}`);
    // Another host's failure is not this host's run.
    decide(event({ type: "agent-start-failed", role: "worker", host: "host-b", action: `task_id=${taskId}` }));
    withStore((store) => expect(store.openRuns("worker").map((run) => run.taskId)).toEqual([taskId]));

    decide(event({ type: "before-agent-start", role: "reviewer", action: "review" }));
    decide(event({ type: "agent-start-failed", role: "reviewer", action: "review" }));
    withStore((store) => expect(store.openRuns("reviewer")).toEqual([]));
    expect(decide(event({ type: "agent-start-failed", role: "explorer", action: "look" }))).toEqual({ decision: "allow" });
  });

  test("a worker start reads its repo from the task, so it opens its run whatever folder the session is in (trustmybot/tmb#463)", () => {
    createRecord();
    // A workspace: the project folder is no git repo, and the task works in its repo api.
    gitInit(path.join(project, "api"));
    const inRepo = openTask("in_progress", "api");
    const noRepo = openTask("in_progress", null);
    for (const taskId of [inRepo, noRepo]) expect(workerStart(`task_id=${taskId}`).decision).toBe("allow");
    withStore((store) => expect(store.openRuns("worker").map((run) => run.taskId).sort()).toEqual([inRepo, noRepo].sort()));
  });

  test("allows a worker start in a project with no record", () => {
    expect(workerStart("no task")).toEqual({ decision: "allow" });
  });
});
