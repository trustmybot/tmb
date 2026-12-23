// A created role's agent: its start and stop are recorded as a run like a worker's, never gated (trustmybot/tmb#437).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Decision, decide } from "../../../../src/engine/index.ts";
import { ValueError, type Run, type Store } from "../../../../src/engine/record/index.ts";
import { project, useDecideProject, event, createRecord } from "./decide-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const HUMAN = { kind: "human" } as const;
const ROLE = "consultant";

function withStore<T>(use: (store: Store) => T): T {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

function start(prompt: string, fields: { role?: string; host?: string; runner?: string } = {}): Decision {
  return decide(event({ type: "before-agent-start", role: fields.role ?? ROLE, host: fields.host ?? "host-a", action: prompt, runner: fields.runner ?? ROLE, requestedModel: "m-1" }));
}

function runsOf(role: string): Run[] {
  return withStore((store) => store.pageRuns({ role, limit: 50, offset: 0 }).runs.reverse());
}

/** A created role with its agent extension installed, an open task and a closed one. */
function seed(): { extensionId: string; openTask: string; closedTask: string } {
  createRecord();
  return withStore((store) => {
    store.createRole(PLANNER, { name: ROLE, purpose: "advise", prompt: "You advise." });
    const extensionId = store.recordExtensionInstall({ kind: "agent", name: ROLE, source: null }, HUMAN).id;
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    const openTask = store.appendTask(PLANNER, { issueId, title: "open", spec: "{}", state: "in_progress" });
    const closedTask = store.appendTask(PLANNER, { issueId, title: "closed", spec: "{}", state: "done" });
    return { extensionId, openTask, closedTask };
  });
}

describe("a created role's start opens a run", () => {
  test("the run names the role and the installed agent extension", () => {
    const { extensionId } = seed();
    const answer = start("Advise on the plan.");
    expect(answer.decision).toBe("allow");
    const [run] = runsOf(ROLE);
    expect(run).toMatchObject({ role: ROLE, extensionId, runner: ROLE, model: null, requestedModel: "m-1", taskId: null, endedAt: null });
    expect(answer.reason).toContain(`${ROLE} run ${run!.id} started`);
  });

  test("the run names the open task of its task_id= line", () => {
    const { openTask } = seed();
    const answer = start(`Advise.\ntask_id=${openTask}`);
    expect(answer.decision).toBe("allow");
    expect(runsOf(ROLE)[0]).toMatchObject({ taskId: openTask });
    expect(answer.reason).toContain(`on open task ${openTask}`);
  });

  test("a task that is not open, or not in the record, is not named, and the start is still allowed", () => {
    const { closedTask } = seed();
    expect(start(`task_id=${closedTask}`).decision).toBe("allow");
    expect(start("task_id=01M8RHDQ7KA9Q3QDYN3MDGSVQS").decision).toBe("allow");
    const runs = runsOf(ROLE);
    expect(runs).toHaveLength(2);
    for (const run of runs) expect(run.taskId).toBeNull();
  });

  test("a deleted role, or a name neither shipped nor created, opens no run", () => {
    seed();
    withStore((store) => {
      const role = store.listRoles().find((each) => each.name === ROLE)!;
      store.deleteRole(PLANNER, role.id);
    });
    expect(start("Advise.").decision).toBe("allow");
    expect(start("Advise.", { role: "stranger", runner: "stranger" }).decision).toBe("allow");
    expect(runsOf(ROLE)).toHaveLength(0);
    expect(runsOf("stranger")).toHaveLength(0);
  });
});

describe("a created role's stop and failed start end its run", () => {
  test("its stop ends the one open run its host started", () => {
    seed();
    start("Advise.");
    const answer = decide(event({ type: "after-agent-stop", role: ROLE, action: ROLE }));
    const [run] = runsOf(ROLE);
    expect(run!.endedAt).not.toBeNull();
    // A created agent with no task ends its work when it stops.
    expect(run!.outcome).toBe("finished");
    expect(answer.reason).toContain(`${ROLE} run ${run!.id} ended, finished`);
  });

  test("with an open task its stop ends the run stopped; once the task is no longer open, finished", () => {
    const { openTask } = seed();
    start(`Advise.\ntask_id=${openTask}`);
    decide(event({ type: "after-agent-stop", role: ROLE, action: ROLE }));
    expect(runsOf(ROLE)[0]).toMatchObject({ taskId: openTask, outcome: "stopped" });

    start(`Advise again.\ntask_id=${openTask}`);
    withStore((store) => store.updateTask(PLANNER, openTask, { state: "done", move: { cause: "folded", causeRef: null } }));
    decide(event({ type: "after-agent-stop", role: ROLE, action: ROLE }));
    expect(runsOf(ROLE)[1]).toMatchObject({ taskId: openTask, outcome: "finished" });
  });

  test("a stop ends no run of another host, nor one of several open", () => {
    seed();
    start("Advise.", { host: "host-b" });
    decide(event({ type: "after-agent-stop", role: ROLE, action: ROLE }));
    expect(runsOf(ROLE)[0]!.endedAt).toBeNull();
    start("Advise.");
    start("Advise again.");
    const answer = decide(event({ type: "after-agent-stop", role: ROLE, action: ROLE }));
    expect(answer.reason).toContain("2 consultant runs are open");
    for (const run of runsOf(ROLE)) expect(run.endedAt).toBeNull();
  });

  test("its stop, whose prompt names a task that was not open, ends the one open run that start opened with no task", () => {
    const { closedTask } = seed();
    for (const prompt of [`Advise.\ntask_id=${closedTask}`, "Advise.\ntask_id=01M8RHDQ7KA9Q3QDYN3MDGSVQS"]) {
      start(prompt);
      const [run] = runsOf(ROLE).filter((each) => each.endedAt === null);
      const answer = decide(event({ type: "after-agent-stop", role: ROLE, action: ROLE, prompt }));
      expect(answer.reason).toBe(`${ROLE} run ${run!.id} ended, finished`);
    }
    for (const run of runsOf(ROLE)) expect(run.endedAt).not.toBeNull();
  });

  test("a run started while its task was not in progress is ended by a stop naming that task, once the task is back in progress", () => {
    const { closedTask } = seed();
    const prompt = `Advise.\ntask_id=${closedTask}`;
    start(prompt);
    withStore((store) => store.updateTask(PLANNER, closedTask, { state: "in_progress", move: { cause: "reopened", causeRef: null, note: "rework" } }));
    const [run] = runsOf(ROLE);
    expect(run!.taskId).toBeNull();
    const answer = decide(event({ type: "after-agent-stop", role: ROLE, action: ROLE, prompt }));
    expect(answer.reason).toBe(`${ROLE} run ${run!.id} ended, finished`);
    expect(runsOf(ROLE)[0]!.endedAt).not.toBeNull();
  });

  test("a run started on an open task that closed before the stop is ended by a stop naming that task", () => {
    const { openTask } = seed();
    const prompt = `Advise.\ntask_id=${openTask}`;
    start(prompt);
    withStore((store) => store.updateTask(PLANNER, openTask, { state: "done", move: { cause: "folded", causeRef: null } }));
    const [run] = runsOf(ROLE);
    const answer = decide(event({ type: "after-agent-stop", role: ROLE, action: ROLE, prompt }));
    expect(answer.reason).toBe(`${ROLE} run ${run!.id} ended, finished`);
  });

  test("a stop naming a task ends its run on that task, leaving a run that names none, and ends none of several that name none", () => {
    const { openTask, closedTask } = seed();
    start("Advise.");
    start(`Advise.\ntask_id=${openTask}`);
    const [untargeted, onTask] = runsOf(ROLE);
    decide(event({ type: "after-agent-stop", role: ROLE, action: ROLE, prompt: `task_id=${openTask}` }));
    expect(runsOf(ROLE).find((run) => run.id === onTask!.id)!.endedAt).not.toBeNull();
    expect(runsOf(ROLE).find((run) => run.id === untargeted!.id)!.endedAt).toBeNull();

    start("Advise again.");
    const answer = decide(event({ type: "after-agent-stop", role: ROLE, action: ROLE, prompt: `task_id=${closedTask}` }));
    expect(answer.reason).toContain("2 consultant runs are open");
    expect(runsOf(ROLE).filter((run) => run.endedAt === null)).toHaveLength(2);
  });

  test("a failed start ends its run as stopped, not started", () => {
    seed();
    start("Advise.");
    decide(event({ type: "agent-start-failed", role: ROLE, action: "Advise.", error: "no such agent" }));
    expect(runsOf(ROLE)[0]).toMatchObject({ outcome: "stopped", stopCause: "not_started", stopDetail: "no such agent" });
  });

  test("a failed start ends no run of another host, nor one of several open", () => {
    seed();
    start("Advise.", { host: "host-b" });
    decide(event({ type: "agent-start-failed", role: ROLE, action: "Advise." }));
    expect(runsOf(ROLE)[0]!.endedAt).toBeNull();
    start("Advise.");
    start("Advise again.");
    const answer = decide(event({ type: "agent-start-failed", role: ROLE, action: "Advise." }));
    expect(answer.reason).toContain("none was ended");
    for (const run of runsOf(ROLE)) expect(run.endedAt).toBeNull();
  });
});

describe("appendRun checks a run's role", () => {
  test("it refuses a role neither shipped nor an active created role", () => {
    seed();
    withStore((store) => {
      expect(() => store.appendRun(PLANNER, { role: "stranger" })).toThrow(ValueError);
      expect(() => store.appendRun(PLANNER, { role: "human" })).toThrow(ValueError);
      expect(store.appendRun(PLANNER, { role: ROLE })).toBeString();
      expect(store.appendRun(PLANNER, { role: "worker" })).toBeString();
      const role = store.listRoles().find((each) => each.name === ROLE)!;
      store.deleteRole(PLANNER, role.id);
      expect(() => store.appendRun(PLANNER, { role: ROLE })).toThrow(/active role the project created/);
    });
  });
});
