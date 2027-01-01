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

const usage = (outputTokens: number, lastUsed: string): ModelUsage => ({ model: "m-1", inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, lastUsedAt: at(lastUsed) });

function reading(since = "", until = "9999") {
  const held = requests.filter(([time]) => at(time) >= since && at(time) <= until);
  return {
    cost: held.length === 0 ? null : [usage(held.reduce((sum, [, tokens]) => sum + tokens, 0), held.at(-1)![0])],
    usageSource: held.length === 0 ? undefined : ("transcript" as const),
    effort: "high",
    provider: "openai",
    detectedBilling: undefined,
    toolCalls: held.length,
    tools: {},
    requests: held.map(([time, outputTokens]) => ({ id: `m-${time}`, model: "m-1", last: at(time), request: { firstUsedAt: null, tier: null, region: null, promptOver: null, promptUpTo: null, inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 } })),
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
      readPart: reading,
      turn: { startedAt: at(began), ...(ended === undefined ? {} : { endedAt: at(ended) }) },
      ...fields,
    }),
  );
}

const runOf = (id: string): Run => withStore((store) => store.getRun(id)!);
const agentRuns = () => withStore((store) => store.agentRuns("reviewer", "host-a", AGENT));
const openRuns = (role = "reviewer") => withStore((store) => store.openRuns(role).map((run) => run.id));

/** A reviewer's first run, from 10:00:00 to 10:05:00, of 10 output tokens. */
function reviewedOnce(): Run {
  const run = spawnAt("10:00:00");
  bind();
  requests.push(["10:04:00", 10]);
  stopAt("10:05:00", "10:00:01");
  expect(runOf(run.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(10, "10:04:00")] });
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
    expect(runOf(second.id)).toMatchObject({ endedAt: at("10:15:00"), cost: [usage(7, "10:12:00")], toolCalls: 1, model: "m-1", effort: "high", provider: "openai", usageSource: "transcript" });
    expect(withStore((store) => store.agentRun("reviewer", "host-a", AGENT)!.id)).toBe(second.id);
    expect(runOf(first.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(10, "10:04:00")], toolCalls: 1 });
  });

  test("a further follow-up gets a run of its own that resumes the later run, and changes neither earlier one", () => {
    seedFeature();
    const first = reviewedOnce();
    const second = spawnAt("10:10:00");
    requests.push(["10:12:00", 7]);
    stopAt("10:15:00", "10:10:04");
    const before = [runOf(first.id), runOf(second.id)];
    requests.push(["10:22:00", 3]);
    stopAt("10:25:00", "10:20:00");
    expect(openRuns()).toEqual([]);
    expect(agentRuns()).toHaveLength(3);
    expect(agentRuns()[2]).toMatchObject({ resumedFrom: second.id, startedAt: at("10:20:00"), endedAt: at("10:25:00"), cost: [usage(3, "10:22:00")], toolCalls: 1 });
    expect([runOf(first.id), runOf(second.id)]).toEqual(before);
  });

  test("a second start that ended the first run while its agent was in a turn counts none of that turn's usage twice", () => {
    seedFeature();
    const first = spawnAt("10:00:00");
    bind();
    requests.push(["10:04:00", 10]);
    const second = spawnAt("10:05:00");
    expect(runOf(first.id).endedAt).toBe(at("10:05:00"));
    requests.push(["10:06:00", 4]);
    stopAt("10:07:00", "10:00:01");
    expect(runOf(first.id)).toMatchObject({ endedAt: at("10:06:00"), cost: [usage(14, "10:06:00")] });
    expect(openRuns()).toEqual([second.id]);
    requests.push(["10:12:00", 7]);
    stopAt("10:15:00", "10:10:00");
    expect(openRuns()).toEqual([]);
    expect(runOf(second.id)).toMatchObject({ startedAt: at("10:05:00"), endedAt: at("10:15:00"), cost: [usage(7, "10:12:00")], toolCalls: 1 });
    expect(runOf(first.id).cost).toEqual([usage(14, "10:06:00")]);
  });

  test("a run opened while the subagent was in a follow-up turn is ended by its next one, though that turn's own run is written later", () => {
    seedFeature();
    reviewedOnce();
    const open = spawnAt("10:12:00");
    requests.push(["10:14:00", 7]);
    stopAt("10:15:00", "10:10:00");
    expect(openRuns()).toEqual([open.id]);
    requests.push(["10:22:00", 3]);
    stopAt("10:25:00", "10:20:00");
    requests.push(["10:32:00", 2]);
    stopAt("10:35:00", "10:30:00");
    expect(openRuns()).toEqual([]);
    expect(agentRuns().map(({ startedAt, endedAt, cost }) => [startedAt, endedAt, cost![0]!.outputTokens])).toEqual([
      [at("10:00:00"), at("10:05:00"), 10],
      [at("10:10:00"), at("10:15:00"), 7],
      [at("10:12:00"), at("10:25:00"), 3],
      [at("10:30:00"), at("10:35:00"), 2],
    ]);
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
    stopAt("10:25:00", "10:20:00", undefined, label);
    stopAt("10:35:00", "10:30:00", undefined, label);
    expect(agentRuns().map(({ startedAt }) => startedAt)).toEqual([at("10:00:00"), at("10:10:00"), at("10:20:00"), at("10:30:00")]);
  });

  test("the same stop given again once the turn's end is known ends a run left open at that time, and once more changes nothing", () => {
    seedFeature();
    reviewedOnce();
    const second = spawnAt("10:10:00");
    requests.push(["10:12:00", 7]);
    stopAt("18:00:00", "10:10:04", "10:15:00");
    const ended = runOf(second.id);
    expect(ended).toMatchObject({ endedAt: at("10:15:00"), cost: [usage(7, "10:12:00")] });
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

describe("a follow-up no start opened a run for", () => {
  test("two in a row each get a run of their own, from the turn's start to its end, and the ended runs do not change", () => {
    const featureId = seedFeature();
    const first = reviewedOnce();
    const before = runOf(first.id);
    requests.push(["10:12:00", 7]);
    stopAt("10:15:00", "10:10:00");
    requests.push(["10:22:00", 3]);
    stopAt("10:25:00", "10:20:00");
    const [, second, third] = agentRuns();
    expect(second).toMatchObject({ featureId, sessionId: first.sessionId, resumedFrom: first.id, startedAt: at("10:10:00"), endedAt: at("10:15:00"), cost: [usage(7, "10:12:00")], toolCalls: 1, effort: "high" });
    expect(third).toMatchObject({ featureId, resumedFrom: second!.id, startedAt: at("10:20:00"), endedAt: at("10:25:00"), cost: [usage(3, "10:22:00")], toolCalls: 1 });
    expect(runOf(first.id)).toEqual(before);
    expect(openRuns()).toEqual([]);
  });

  test("keeps the ended run's runner and effort, and the same stop given again adds no second run", () => {
    seedFeature();
    clock("10:00:00");
    decide(event({ type: "before-agent-start", role: "reviewer", action: `feature=${BRANCH}`, hostSessionId: SESSION, runner: "reviewer", effort: "max" }));
    bind();
    stopAt("10:05:00", "10:00:01", undefined, { effort: undefined });
    stopAt("10:15:00", "10:10:00", undefined, { effort: undefined, readPart: undefined });
    const runs = agentRuns();
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({ runner: "reviewer", effort: "max" });
    stopAt("11:00:00", "10:10:00", "10:15:01", { effort: undefined, readPart: undefined });
    expect(agentRuns()).toEqual(runs);
  });

  test("on work that is over still gets its run", () => {
    const featureId = seedFeature();
    const first = reviewedOnce();
    withStore((store) => store.updateFeature(PLANNER, featureId, { state: "merged" }));
    requests.push(["10:12:00", 7]);
    stopAt("10:15:00", "10:10:00");
    expect(agentRuns()[1]).toMatchObject({ featureId, resumedFrom: first.id, endedAt: at("10:15:00"), cost: [usage(7, "10:12:00")] });
    expect(runOf(first.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(10, "10:04:00")] });
  });

  test("whose turn a tool call already reopened the run for ends that run, as a resume's", () => {
    seedFeature();
    const run = reviewedOnce();
    clock("10:11:00");
    decide(event({ type: "agent-tool-call", role: "reviewer", action: "mcp__tmb__feature_review", hostAgentId: AGENT, hostSessionId: SESSION }));
    expect(openRuns()).toEqual([run.id]);
    requests.push(["10:12:00", 7]);
    stopAt("10:15:00", "10:10:00");
    expect(agentRuns()).toHaveLength(1);
    expect(runOf(run.id)).toMatchObject({ endedAt: at("10:15:00"), cost: [usage(17, "10:12:00")] });
  });

  test("whose turn began before a fresh start leaves that start's run open", () => {
    seedFeature();
    const run = reviewedOnce();
    const fresh = spawnAt("10:10:00");
    requests.push(["10:12:00", 7]);
    stopAt("10:15:00", "10:09:00");
    expect(openRuns()).toEqual([fresh.id]);
    expect(agentRuns()).toHaveLength(2);
    expect(agentRuns()[1]).toMatchObject({ resumedFrom: run.id, startedAt: at("10:09:00"), endedAt: at("10:15:00"), cost: [usage(7, "10:12:00")] });
    expect(runOf(run.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(10, "10:04:00")] });
  });

  test("leaves an open run on other work, of another session or that names a subagent alone", () => {
    seedFeature();
    reviewedOnce();
    withStore((store) => store.createFeature(PLANNER, { name: "feat/y", baseBranch: "main", baseCommit: "0".repeat(40) }));
    const other = spawnAt("10:06:00", "reviewer", "feature=feat/y");
    stopAt("10:15:00", "10:10:00");
    expect(openRuns()).toEqual([other.id]);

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

describe("a stop given after later turns are in the host's file", () => {
  const figures = () => agentRuns().map(({ startedAt, endedAt, cost, toolCalls }) => [startedAt, endedAt, cost?.[0]?.outputTokens, toolCalls]);

  test("gives a follow-up's run nothing written after its turn's end, and the next turn a run of its own", () => {
    seedFeature();
    reviewedOnce();
    spawnAt("10:10:00");
    requests.push(["10:12:00", 7], ["10:22:00", 3]);
    stopAt("20:00:00", "10:10:04", "10:15:00");
    expect(openRuns()).toEqual([]);
    expect(figures()[1]).toEqual([at("10:10:00"), at("10:15:00"), 7, 1]);
    stopAt("20:01:00", "10:20:00", "10:25:00");
    expect(figures()[2]).toEqual([at("10:20:00"), at("10:25:00"), 3, 1]);
    const runs = agentRuns();
    stopAt("20:02:00", "10:10:04", "10:15:00");
    stopAt("20:03:00", "10:20:00", "10:25:00");
    expect(agentRuns()).toEqual(runs);
  });

  for (const bound of [true, false]) {
    test(`bounds the subagent's first run too, ${bound ? "with" : "without"} a start bound to it`, () => {
      seedFeature();
      const run = spawnAt("10:00:00");
      if (bound) bind();
      requests.push(["10:04:00", 10], ["10:12:00", 7]);
      stopAt("20:00:00", "10:00:01", "10:05:00");
      expect(runOf(run.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(10, "10:04:00")], toolCalls: 1 });
    });
  }

  test("leaves a run open that a later turn reopened, which that turn's own stop ends", () => {
    seedFeature();
    const run = reviewedOnce();
    clock("10:11:00");
    decide(event({ type: "agent-tool-call", role: "reviewer", action: "mcp__tmb__feature_review", hostAgentId: AGENT, hostSessionId: SESSION }));
    requests.push(["10:12:00", 7]);
    stopAt("10:13:00", "10:00:01", "10:05:00");
    expect(openRuns()).toEqual([run.id]);
    stopAt("20:00:00", "10:10:00", "10:15:00");
    expect(figures()).toEqual([[at("10:00:00"), at("10:15:00"), 17, 2]]);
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
    expect(runOf(run.id)).toMatchObject({ endedAt: at("10:04:30"), outcome: "finished", cost: [usage(10, "10:04:00")] });
  });

  test("that does not say when its turn began ends no run and keeps the ended run's figures", () => {
    seedFeature();
    const run = reviewedOnce();
    const second = spawnAt("10:10:00");
    requests.push(["10:12:00", 7]);
    expect(stopAt("10:15:00", "10:10:04", undefined, { turn: undefined }).reason).toBe(`the stop belongs to ended reviewer run ${run.id}`);
    expect(openRuns()).toEqual([second.id]);
    expect(runOf(run.id)).toMatchObject({ endedAt: at("10:05:00"), cost: [usage(10, "10:04:00")] });
  });
});
