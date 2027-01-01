// The usage of runs whose subagent Codex interrupted, which raises no SubagentStop: read from the subagent's rollout at the
// planner's next prompt, turn end or session end.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as activity from "../../../../src/adapters/codex/activity.ts";
import { adapter } from "../../../../src/adapters/codex/index.ts";
import type { Store } from "../../../../src/engine/index.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { expectRequestsAsCostAt } from "../../../lib/model-requests.ts";
import { openRecord, withRecordAt } from "../../../lib/record.ts";
import { appendOpenTask, codexWorkerName } from "../../../lib/task-fixtures.ts";

setDefaultTimeout(30_000);
isolateCodexHome();

const PLANNER = { kind: "agent", role: "planner", host: "codex" } as const;
const SESSION = "01a2902c-829e-7a10-b197-8ff1ca60190c";
const LATER_SESSION = "01a2902c-829e-7a10-b197-8ff1ca60190d";
const AGENT = "019b4c2e-5f1a-7d30-a8e1-00000000000a";
const SECOND_AGENT = "019b4c2e-5f1a-7d30-a8e1-00000000000b";
const RUN = { unattended: false };
const PLANNER_HOOKS = ["user-prompt-submit", "stop", "session-end"] as const;

let project: string;
let lines: Map<string, string[]>;

const at = (time: string) => `2026-12-01T${time}.000Z`;
const clock = (time: string) => setSystemTime(new Date(at(time)));
const withStore = <T>(use: (store: Store) => T): T => withRecordAt(project, use);

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-interrupted-")));
  openRecord({}, project).store.close();
  lines = new Map();
  clock("10:00:00");
  withStore((store) => store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "0".repeat(40) }));
});
afterEach(() => {
  setSystemTime();
  expectRequestsAsCostAt(project);
  rmSync(project, { recursive: true, force: true });
});

const rolloutFile = (agent: string) => path.join(process.env.CODEX_HOME!, "sessions", "2026", "12", "01", `rollout-2026-12-01T10-00-00-${agent}.jsonl`);

function wrote(agent: string, time: string, type: string, payload: Record<string, unknown>): void {
  const held = lines.get(agent) ?? [];
  held.push(JSON.stringify({ timestamp: at(time), type, payload }));
  lines.set(agent, held);
  mkdirSync(path.dirname(rolloutFile(agent)), { recursive: true });
  writeFileSync(rolloutFile(agent), `${held.join("\n")}\n`);
}

function turnBegins(agent: string, turnId: string, time: string): void {
  wrote(agent, time, "event_msg", { type: "task_started", turn_id: turnId });
  wrote(agent, time, "turn_context", { turn_id: turnId, model: "gpt-6-luna", effort: "high" });
}
/** One tool call and the thread's output tokens so far. */
function worked(agent: string, time: string, outputTotal: number): void {
  wrote(agent, time, "response_item", { type: "function_call", name: "exec", call_id: `call-${time}`, arguments: "{}" });
  wrote(agent, time, "event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: outputTotal } } });
}
const turnAborts = (agent: string, turnId: string, time: string) => wrote(agent, time, "event_msg", { type: "turn_aborted", turn_id: turnId, reason: "interrupted" });
const turnCompletes = (agent: string, turnId: string, time: string) => wrote(agent, time, "event_msg", { type: "task_complete", turn_id: turnId });

const input = (fields: Record<string, unknown>) => JSON.stringify({ session_id: SESSION, turn_id: "p1", transcript_path: "/none/rollout.jsonl", cwd: project, model: "gpt-6-luna", ...fields });

function plannerHook(time: string, hook: (typeof PLANNER_HOOKS)[number] = "user-prompt-submit", session = SESSION): void {
  clock(time);
  adapter.answerHook(hook, input({ session_id: session, prompt: "go on" }), RUN);
}

/** The planner starts `role` at `time`, which opens its run and ends an earlier open one on the same work. */
function spawnAt(time: string, role: "worker" | "reviewer", name: string): string {
  clock(time);
  expect(adapter.answerHook("pre-tool-use", input({ tool_name: "collaborationspawn_agent", tool_input: { agent_type: role, task_name: name, message: "gAAAAA" } }), RUN)).toBe("");
  return withStore((store) => store.openRuns(role)[0]!.id);
}

/** Codex starts the subagent of the run just opened, whose first turn begins. */
function startAt(time: string, role: "worker" | "reviewer", name: string, agent: string): void {
  clock(time);
  wrote(agent, time, "session_meta", { id: agent, model_provider: "openai", source: { subagent: { thread_spawn: { agent_path: `/root/${name}`, parent_thread_id: SESSION } } } });
  turnBegins(agent, "t1", time);
  adapter.answerHook("subagent-start", input({ agent_type: role, agent_id: agent, turn_id: "t1", transcript_path: rolloutFile(agent) }), RUN);
}

function stopAt(time: string, turnId: string): void {
  clock(time);
  adapter.answerHook("subagent-stop", input({ agent_type: "reviewer", agent_id: AGENT, turn_id: turnId, agent_transcript_path: rolloutFile(AGENT) }), RUN);
}

const runOf = (id: string) => withStore((store) => store.getRun(id)!);
const outputOf = (id: string) => runOf(id).cost?.map((each) => each.outputTokens);
const UNMEASURED = { cost: null, usageSource: null, model: null, toolCalls: null };

function reviewerAtWork(): string {
  const run = spawnAt("10:00:00", "reviewer", "feat_x");
  startAt("10:00:01", "reviewer", "feat_x", AGENT);
  worked(AGENT, "10:03:00", 100);
  return run;
}

/** A reviewer Codex interrupted, whose run the start of a second reviewer ended. */
function restartedReviewer(): [first: string, second: string] {
  const first = reviewerAtWork();
  turnAborts(AGENT, "t1", "10:04:00");
  const second = spawnAt("10:05:00", "reviewer", "feat_x__attempt_2");
  startAt("10:05:01", "reviewer", "feat_x__attempt_2", SECOND_AGENT);
  return [first, second];
}

describe("a reviewer interrupted and started again", () => {
  for (const hook of PLANNER_HOOKS) {
    test(`has its usage after the planner's ${hook}, and keeps its end and outcome`, () => {
      const [first, second] = restartedReviewer();
      const ended = runOf(first);
      expect(ended).toMatchObject({ ...UNMEASURED, outcome: "stopped" });
      plannerHook("10:06:00", hook);
      expect(runOf(first)).toMatchObject({ outcome: "stopped", endedAt: ended.endedAt, stopCause: ended.stopCause, model: "gpt-6-luna", effort: "high", effortSource: "transcript", provider: "openai", usageSource: "transcript", toolCalls: 1 });
      expect(outputOf(first)).toEqual([100]);
      expect(runOf(second)).toMatchObject({ endedAt: null, ...UNMEASURED });
    });
  }
});

test("a worker whose task closed while it worked is left until its turn is over, then has all of it", () => {
  const task = withStore((store) => appendOpenTask(store, project, PLANNER));
  const name = withStore((store) => codexWorkerName(store, task));
  const run = spawnAt("10:00:00", "worker", name);
  startAt("10:00:01", "worker", name, AGENT);
  worked(AGENT, "10:03:00", 100);
  clock("10:04:00");
  withStore((store) => {
    store.updateTask(PLANNER, task, { state: "closed", move: { cause: "merged", causeRef: null } });
    store.endRun(PLANNER, run, { outcome: "finished", cost: null });
  });
  plannerHook("10:05:00");
  expect(runOf(run)).toMatchObject({ ...UNMEASURED, endedAt: at("10:04:00") });

  worked(AGENT, "10:06:00", 130);
  turnAborts(AGENT, "t1", "10:07:00");
  plannerHook("10:08:00");
  expect(runOf(run)).toMatchObject({ outcome: "finished", endedAt: at("10:06:00"), toolCalls: 2 });
  expect(outputOf(run)).toEqual([130]);
});

test("a run left unmeasured when its chat ended is filled at the first prompt after the chat is resumed, not in another chat", () => {
  const [first] = restartedReviewer();
  clock("10:30:00");
  withStore((store) => store.endSession("codex", SESSION));
  plannerHook("11:00:00", "user-prompt-submit", LATER_SESSION);
  expect(runOf(first)).toMatchObject(UNMEASURED);
  clock("11:01:00");
  adapter.answerHook("session-start", input({ source: "resume" }), RUN);
  plannerHook("11:02:00");
  expect(outputOf(first)).toEqual([100]);
});

test("a run of an earlier session of the conversation is filled at the turn's end in the later one", () => {
  const [first] = restartedReviewer();
  clock("11:00:00");
  withStore((store) => {
    const later = store.openSession({ host: "codex", hostSessionId: LATER_SESSION, role: "planner" });
    store.conversations.join(PLANNER, later, store.sessionOf("codex", SESSION)!.conversationId!);
  });
  plannerHook("11:01:00", "stop", LATER_SESSION);
  expect(outputOf(first)).toEqual([100]);
});

test("a run whose rollout is gone is left as it is", () => {
  const [first] = restartedReviewer();
  rmSync(rolloutFile(AGENT));
  const before = runOf(first);
  for (const hook of PLANNER_HOOKS) plannerHook("10:06:00", hook);
  expect(runOf(first)).toEqual(before);
});

describe("a subagent with several runs", () => {
  test("its interrupted first run takes only what came before the run of its follow-up turn", () => {
    const first = reviewerAtWork();
    turnAborts(AGENT, "t1", "10:04:00");
    const second = spawnAt("10:05:00", "reviewer", "feat_x__attempt_2");
    turnBegins(AGENT, "t2", "10:06:00");
    worked(AGENT, "10:07:00", 130);
    stopAt("10:08:00", "t2");
    turnCompletes(AGENT, "t2", "10:08:01");
    expect(outputOf(second)).toEqual([30]);
    expect(runOf(first)).toMatchObject(UNMEASURED);
    const measured = runOf(second);

    plannerHook("10:09:00");
    expect(runOf(first)).toMatchObject({ toolCalls: 1, endedAt: at("10:05:00") });
    expect(outputOf(first)).toEqual([100]);
    expect(runOf(second)).toEqual(measured);
  });

  test("a follow-up's stop after the first run was filled counts only its own turn", () => {
    const first = reviewerAtWork();
    turnAborts(AGENT, "t1", "10:04:00");
    const second = spawnAt("10:05:00", "reviewer", "feat_x__attempt_2");
    plannerHook("10:05:30");
    turnBegins(AGENT, "t2", "10:06:00");
    worked(AGENT, "10:07:00", 130);
    stopAt("10:08:00", "t2");
    expect(outputOf(first)).toEqual([100]);
    expect(outputOf(second)).toEqual([30]);
  });

  test("two interrupted runs of it each take their own part", () => {
    const first = reviewerAtWork();
    turnAborts(AGENT, "t1", "10:04:00");
    const second = spawnAt("10:05:00", "reviewer", "feat_x__attempt_2");
    withStore((store) => store.bindRunAgent(PLANNER, second, AGENT));
    turnBegins(AGENT, "t2", "10:06:00");
    worked(AGENT, "10:07:00", 130);
    turnAborts(AGENT, "t2", "10:08:00");
    spawnAt("10:09:00", "reviewer", "feat_x__attempt_3");
    plannerHook("10:10:00");
    expect([outputOf(first), outputOf(second)]).toEqual([[100], [30]]);
    expect([runOf(first).toolCalls, runOf(second).toolCalls]).toEqual([1, 1]);
  });
});

test("a run with a cost, and one whose stop measured nothing, are not written again", () => {
  const [first] = restartedReviewer();
  plannerHook("10:06:00");
  const filled = runOf(first);
  turnBegins(AGENT, "t2", "10:07:00");
  worked(AGENT, "10:08:00", 170);
  turnAborts(AGENT, "t2", "10:09:00");
  plannerHook("10:10:00");
  expect(runOf(first)).toEqual(filled);

  const unmeasuredByStop = withStore((store) => {
    const id = store.appendRun(PLANNER, { role: "reviewer", taskId: null, startedAt: at("10:11:00") });
    store.bindRunAgent(PLANNER, id, SECOND_AGENT);
    store.endRun(PLANNER, id, { outcome: "stopped", usage: { usageSource: "not_measured" } });
    return id;
  });
  const before = runOf(unmeasuredByStop);
  plannerHook("10:12:00");
  expect(runOf(unmeasuredByStop)).toEqual(before);
});

test("looks for no rollout when no run is to be filled", () => {
  const lookup = spyOn(activity, "rolloutOf");
  try {
    const [first] = restartedReviewer();
    for (const hook of PLANNER_HOOKS) plannerHook("10:06:00", hook);
    expect(outputOf(first)).toEqual([100]);
    expect(lookup).toHaveBeenCalledTimes(1);
  } finally {
    lookup.mockRestore();
  }
});
