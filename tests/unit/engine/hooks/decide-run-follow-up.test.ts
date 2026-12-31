// A follow-up turn of a subagent whose run ended, for a host that raises a stop but no start for it: whose run the stop
// ends, when, and which part of the host's file each run of one subagent takes.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { type Decision, decide, type TmbEvent } from "../../../../src/engine/index.ts";
import type { ModelUsage, Run } from "../../../../src/engine/record/index.ts";
import { createRecord, event, openTaskInFolder, useDecideProject, withStore } from "./decide-fixtures.ts";

setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const SESSION = "host-session-1";
const AGENT = "agent-a";
const BRANCH = "feat/x";
const DAY = "2026-12-01";

const at = (time: string) => `${DAY}T${time}.000Z`;
const clock = (time: string) => setSystemTime(new Date(at(time)));

/** What the subagent's file holds: the output tokens of each request, by its time. */
let requests: [time: string, outputTokens: number][];

beforeEach(() => {
  requests = [];
  clock("10:00:00");
});
afterEach(() => {
  setSystemTime();
});

const usage = (outputTokens: number): ModelUsage => ({ model: "m-1", inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 });

function reading(since = "") {
  const held = requests.filter(([time]) => at(time) >= since);
  return {
    cost: held.length === 0 ? null : [usage(held.reduce((sum, [, tokens]) => sum + tokens, 0))],
    usageSource: held.length === 0 ? undefined : ("transcript" as const),
    effort: "high",
    provider: "openai",
    detectedBilling: undefined,
    toolCalls: held.length,
    tools: {},
  };
}

function seedFeature(): string {
  createRecord();
  return withStore((store) => store.createFeature(PLANNER, { name: BRANCH, baseBranch: "main", baseCommit: "0".repeat(40) }));
}

const newestRun = (role: string): Run => withStore((store) => store.latestHostRun(role, "host-a")!);

/** The gate allows a start at `time`, which opens its run. */
function spawnAt(time: string, role = "reviewer", action = `feature=${BRANCH}`): Run {
  clock(time);
  expect(decide(event({ type: "before-agent-start", role, action, hostSessionId: SESSION })).decision).toBe("allow");
  return newestRun(role);
}

function bind(role = "reviewer", agent = AGENT): void {
  decide(event({ type: "agent-tool-call", role, action: "SubagentStart", hostAgentId: agent, hostSessionId: SESSION, started: true }));
}

/** The stop at `time` of a turn that began at `began`. */
function stopAt(time: string, began: string, ended?: string, fields: Partial<TmbEvent> = {}): Decision {
  clock(time);
  return decide(
    event({
      type: "after-agent-stop",
      role: "reviewer",
      action: "reviewer",
      hostAgentId: AGENT,
      hostSessionId: SESSION,
      ...reading(),
      readSince: reading,
      turn: { startedAt: at(began), ...(ended === undefined ? {} : { endedAt: at(ended) }) },
      ...fields,
    }),
  );
}

const runOf = (id: string): Run => withStore((store) => store.getRun(id)!);
const openRuns = (role = "reviewer") => withStore((store) => store.openRuns(role).map((run) => run.id));

/** A reviewer's first run, from 10:00:00 to 10:05:00, of 10 output tokens. */
function reviewedOnce(): Run {
  const run = spawnAt("10:00:00");
  bind();
  requests.push(["10:04:00", 10]);
  stopAt("10:05:00", "10:00:01");
  expect(runOf(run.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(10)] });
  return run;
}

describe("a follow-up with an open run on the same work that names no subagent", () => {
  test("ends that run and names the subagent on it, each run holding its own part of the usage", () => {
    seedFeature();
    const first = reviewedOnce();
    const second = spawnAt("10:10:00");
    requests.push(["10:12:00", 7]);
    expect(stopAt("10:15:00", "10:10:04").reason).toBe(`reviewer run ${second.id} ended, stopped`);
    expect(openRuns()).toEqual([]);
    expect(runOf(second.id)).toMatchObject({ endedAt: at("10:15:00"), cost: [usage(7)], toolCalls: 1, model: "m-1", effort: "high", provider: "openai", usageSource: "transcript" });
    expect(withStore((store) => store.agentRun("reviewer", "host-a", AGENT)!.id)).toBe(second.id);
    expect(runOf(first.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(10)], toolCalls: 1 });
  });

  test("a further follow-up belongs to the later run, whose figures it replaces with the reading since that run's start", () => {
    seedFeature();
    const first = reviewedOnce();
    const second = spawnAt("10:10:00");
    requests.push(["10:12:00", 7]);
    stopAt("10:15:00", "10:10:04");
    requests.push(["10:22:00", 3]);
    expect(stopAt("10:25:00", "10:20:00").reason).toBe(`reviewer run ${second.id} ended, stopped`);
    expect(openRuns()).toEqual([]);
    expect(runOf(second.id)).toMatchObject({ endedAt: at("10:25:00"), cost: [usage(10)], toolCalls: 2 });
    expect(runOf(first.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(10)], toolCalls: 1 });
  });

  test("a further follow-up is matched by the name its subagent first started under, not the later run's", () => {
    const featureId = seedFeature();
    const namer = (title: string, suffix = "") => title.replace("/", "_") + suffix;
    const named = (time: string, name: string) => {
      clock(time);
      expect(decide(event({ type: "before-agent-start", role: "reviewer", action: "", hostSessionId: SESSION, spawnRequest: { kind: "feature", name, namer } })).decision).toBe("allow");
      return newestRun("reviewer");
    };
    const label = { spawn: null, spawnLabel: "feat_x" };
    const first = named("10:00:00", "feat_x");
    stopAt("10:05:00", "10:00:01", undefined, label);
    expect(runOf(first.id).endedAt).toBe(at("10:05:00"));
    const second = named("10:10:00", "feat_x__attempt_2");
    expect(second).toMatchObject({ featureId });
    stopAt("10:15:00", "10:10:04", undefined, label);
    expect(stopAt("10:25:00", "10:20:00", undefined, label).reason).toBe(`reviewer run ${second.id} ended, stopped`);
    expect(runOf(second.id).endedAt).toBe(at("10:25:00"));
  });

  test("the same stop given again once the turn's end is known ends a run left open at that time, and once more changes nothing", () => {
    seedFeature();
    reviewedOnce();
    const second = spawnAt("10:10:00");
    requests.push(["10:12:00", 7]);
    stopAt("18:00:00", "10:10:04", "10:15:00");
    const ended = runOf(second.id);
    expect(ended).toMatchObject({ endedAt: at("10:15:00"), cost: [usage(7)] });
    stopAt("19:00:00", "10:10:04", "10:15:00");
    expect(runOf(second.id)).toEqual(ended);
    expect(openRuns()).toEqual([]);
  });

  test("a worker's follow-up ends the open run on its task", () => {
    const task = openTaskInFolder(PLANNER);
    const first = spawnAt("10:00:00", "worker", `task_id=${task}`);
    bind("worker");
    const worker = { role: "worker", action: "worker" };
    stopAt("10:05:00", "10:00:01", undefined, worker);
    const second = spawnAt("10:10:00", "worker", `task_id=${task}`);
    stopAt("10:15:00", "10:10:04", undefined, worker);
    expect(openRuns("worker")).toEqual([]);
    expect(runOf(first.id).endedAt).toBe(at("10:05:00"));
    expect(runOf(second.id).endedAt).toBe(at("10:15:00"));
  });
});

describe("a follow-up with no run of its own", () => {
  test("two in a row each reopen the subagent's run and end it again, with the whole reading", () => {
    seedFeature();
    const run = reviewedOnce();
    requests.push(["10:12:00", 7]);
    expect(stopAt("10:15:00", "10:10:00").reason).toBe(`reviewer run ${run.id} ended, stopped`);
    expect(runOf(run.id)).toMatchObject({ endedAt: at("10:15:00"), cost: [usage(17)], toolCalls: 2 });
    requests.push(["10:22:00", 3]);
    stopAt("10:25:00", "10:20:00");
    expect(runOf(run.id)).toMatchObject({ endedAt: at("10:25:00"), cost: [usage(20)], toolCalls: 3 });
    expect(openRuns()).toEqual([]);
  });

  test("on work that is over keeps the run's outcome and only brings its figures up to date", () => {
    const featureId = seedFeature();
    const run = reviewedOnce();
    withStore((store) => store.updateFeature(PLANNER, featureId, { state: "merged" }));
    requests.push(["10:12:00", 7]);
    expect(stopAt("10:15:00", "10:10:00").reason).toBe(`the stop belongs to ended reviewer run ${run.id}`);
    expect(runOf(run.id)).toMatchObject({ endedAt: at("10:05:00"), outcome: "stopped", cost: [usage(17)], toolCalls: 2 });
  });

  test("whose turn began before a fresh start leaves that start's run open", () => {
    seedFeature();
    const run = reviewedOnce();
    const fresh = spawnAt("10:10:00");
    requests.push(["10:12:00", 7]);
    stopAt("10:15:00", "10:09:00");
    expect(openRuns()).toEqual([fresh.id]);
    expect(runOf(run.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(17)] });
  });

  test("leaves an open run on other work, of another session or that names a subagent alone", () => {
    seedFeature();
    const run = reviewedOnce();
    withStore((store) => store.createFeature(PLANNER, { name: "feat/y", baseBranch: "main", baseCommit: "0".repeat(40) }));
    const other = spawnAt("10:06:00", "reviewer", "feature=feat/y");
    stopAt("10:15:00", "10:10:00");
    expect(openRuns()).toEqual([other.id]);
    expect(runOf(run.id).endedAt).toBe(at("10:15:00"));

    clock("10:16:00");
    decide(event({ type: "before-agent-start", role: "reviewer", action: `feature=${BRANCH}`, hostSessionId: "host-session-2" }));
    const elsewhere = newestRun("reviewer");
    stopAt("10:25:00", "10:20:00");
    expect(openRuns()).toEqual([other.id, elsewhere.id]);

    const bound = spawnAt("10:26:00");
    bind("reviewer", "agent-b");
    stopAt("10:35:00", "10:30:00");
    expect(openRuns()).toEqual([other.id, bound.id]);
  });
});

describe("a stop that is no follow-up's", () => {
  test("a worker's, late after its task's close, keeps the run's end and brings its cost", () => {
    const task = openTaskInFolder(PLANNER);
    const run = spawnAt("10:00:00", "worker", `task_id=${task}`);
    bind("worker");
    clock("10:04:30");
    withStore((store) => {
      store.updateTask(PLANNER, task, { state: "done", move: { cause: "checks_passed", causeRef: null } });
      store.endRun(PLANNER, run.id, { outcome: "finished" });
    });
    requests.push(["10:04:00", 10]);
    expect(stopAt("10:05:00", "10:00:01", undefined, { role: "worker", action: "worker" }).reason).toBe(`the stop belongs to ended worker run ${run.id}`);
    expect(runOf(run.id)).toMatchObject({ endedAt: at("10:04:30"), outcome: "finished", cost: [usage(10)] });
  });

  test("that does not say when its turn began ends no run and keeps the ended run's figures", () => {
    seedFeature();
    const run = reviewedOnce();
    const second = spawnAt("10:10:00");
    requests.push(["10:12:00", 7]);
    expect(stopAt("10:15:00", "10:10:04", undefined, { turn: undefined }).reason).toBe(`the stop belongs to ended reviewer run ${run.id}`);
    expect(openRuns()).toEqual([second.id]);
    expect(runOf(run.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(10)] });
  });
});
