// agy's hooks through the adapter: the main agent's session start as an injected system message, the
// start of a subagent gated, bound by its PostToolUse and ended by its Stop, a subagent's edits and tmb
// tool calls under the role its start named, and the session a tool call's _meta names. The inputs are
// real agy 1.6.1 payloads (fixtures/agy-1.6.1-hooks.json), trimmed and with their paths made generic.
import { expectRequestsAsCostAt, workIn } from "../../../lib/model-requests.ts";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startedConversationId } from "../../../../src/adapters/antigravity/transcript.ts";
import { adapter } from "../../../../src/adapters/antigravity/index.ts";
import { adapterById } from "../../../../src/adapters/index.ts";
import type { HookRun } from "../../../../src/adapters/host-adapter.ts";
import type { Store } from "../../../../src/engine/index.ts";
import { useParentClimb } from "../../../lib/test-flag.ts";
import { changeClaims, openRecord, routeOutsideChanges, withRecordAt } from "../../../lib/record.ts";
import { breakRecord as breakRecordOf } from "../../../lib/project.ts";
import { useGateCalls } from "../../../lib/gate-calls.ts";

/** The engine's headings these tests look for, and the outcome of a run that ran to its end. */
const OPEN_WORK_HEADING = "## Open work in the record";
const OUTSIDE_CHANGES_HEADING = "## Issues and pull requests changed outside this chat";
const FINISHED = "finished";

setDefaultTimeout(30_000);

const gateCalls = useGateCalls();

const FIXTURES = JSON.parse(readFileSync(path.join(import.meta.dir, "fixtures", "agy-1.6.1-hooks.json"), "utf8")) as Record<string, Record<string, unknown>>;
const FIXTURE_PROJECT = "/workspace/project";
const ROOT = "07f3ccfe-cc3b-4716-9723-a1f35232b80e";
const SUBAGENT = "03a43331-c922-4d29-a1fb-68fbcec0c83b";
const TRANSCRIPT = path.join(import.meta.dir, "fixtures", "transcript.jsonl");
const part = (firstUsedAt: string, inputTokens: number, cacheReadTokens: number, outputTokens: number) => ({ firstUsedAt, tier: null, region: null, promptOver: null, promptUpTo: 200_000, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 });
const TRANSCRIPT_USAGE = [
  { model: "gemini-4-neon-medium", inputTokens: 1500, outputTokens: 70, cacheReadTokens: 1000, cacheWriteTokens: 0, firstUsedAt: "2026-12-01T00:00:01.000Z", lastUsedAt: "2026-12-01T00:00:05.000Z", parts: [part("2026-12-01T00:00:01.000Z", 1500, 1000, 70)] },
  { model: "gemini-helium-low", inputTokens: 30, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: "2026-12-01T00:00:07.000Z", lastUsedAt: "2026-12-01T00:00:07.000Z", parts: [part("2026-12-01T00:00:07.000Z", 30, 0, 5)] },
];
const TRANSCRIPT_TOOLS = { toolCalls: 2, tools: { run_command: { calls: 1, resultChars: 2 }, mcp__tmb__task_brief: { calls: 1, resultChars: 5 } } };
const RUN = { unattended: false };

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-antigravity-hook-")));
  const opened = openRecord({}, project);
  opened.store.close();
});

afterEach(() => {
  setSystemTime();
  expectRequestsAsCostAt(project);
  rmSync(project, { recursive: true, force: true });
});

/** Sets the clock before the transcript's first usage, so a run that starts now keeps the times the transcript gives. */
const startBeforeTranscript = () => void setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

function breakRecord(): void {
  breakRecordOf(project);
}

function withStore<T>(read: (store: Store) => T): T {
  return withRecordAt(project, read);
}

/** The fixture's payload, in this test's project, with `fields` over its own. */
function payload(name: string, fields: Record<string, unknown> = {}): string {
  const text = JSON.stringify(FIXTURES[name]).replaceAll(FIXTURE_PROJECT, project);
  return JSON.stringify({ ...(JSON.parse(text) as Record<string, unknown>), ...fields });
}

const spawnCall = (role: string, prompt: string) => ({ toolCall: { args: { Prompt: prompt, Role: role, TypeName: role }, id: "call_15652249895036747809", name: "invoke_subagent" } });
const spawn = (role: string, prompt: string) => payload("preToolUseInvokeSubagent", spawnCall(role, prompt));
const started = (role: string, extra: Record<string, unknown> = {}) => payload("postToolUseInvokeSubagent", { ...spawnCall(role, "Go."), ...extra });
const subagentStop = (fields: Record<string, unknown> = {}) => payload("stopSubagent", fields);
const mcpCall = (tool: string, args: Record<string, unknown>, fixture = "preToolUseCallMcpToolSubagent", extra: Record<string, unknown> = {}) =>
  payload(fixture, { toolCall: { args: { Arguments: args, ServerName: "tmb", ToolName: tool }, id: "call_12945239569233692921", name: "call_mcp_tool" }, ...extra });
const editCall = (tool: string, fixture = "preToolUseCallMcpToolSubagent") => payload(fixture, { toolCall: { args: { TargetFile: path.join(project, "a.txt") }, id: "call_1", name: tool } });

const PLANNER = { kind: "agent", role: "planner", host: "antigravity" } as const;

/** A task in progress whose worktree folder exists. */
function openTask(): { id: string; worktree: string } {
  const worktree = path.join(project, ".tmb", "worktrees", "a");
  mkdirSync(worktree, { recursive: true });
  const id = withStore((store) => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree }));
  return { id, worktree };
}

/** A worker started on an open task, its run bound to the subagent's conversation. */
function boundWorker(): { id: string; worktree: string } {
  const task = openTask();
  adapter.answerHook("pre-tool-use", spawn("worker", `task_id=${task.id}`), RUN);
  adapter.answerHook("post-tool-use", started("worker"), RUN);
  return task;
}

const boundRun = () => withStore((store) => store.boundAgentRun("worker", "antigravity", SUBAGENT));

const decisions = gateCalls;
const lastEvent = () => JSON.parse(decisions().at(-1)!.event) as Record<string, unknown>;

describe("the session start", () => {
  test("of the main agent injects bro's role and the open work as a system message and opens the session under its conversation", () => {
    const answer = JSON.parse(adapter.answerHook("session-start", payload("sessionStartMain"), RUN)) as { injectSteps: { systemMessage: { systemMessage: string } }[] };
    expect(Object.keys(answer)).toEqual(["injectSteps"]);
    expect(answer.injectSteps).toHaveLength(1);
    const text = answer.injectSteps[0]!.systemMessage.systemMessage;
    expect(text).toContain("bro");
    expect(text).toContain(OPEN_WORK_HEADING);
    expect(text).toContain("call the invoke_subagent tool with `TypeName`");
    expect(withStore((store) => store.sessionOf("antigravity", ROOT))).toMatchObject({ host: "antigravity", hostSessionId: ROOT, endedAt: null, launchFolder: "." });
  });

  describe("in a folder of the project", () => {
    // The record is found from a subfolder, a climb the test flag turns off.
    useParentClimb();

    test("records the folder agy names as the one the session was launched in, with a first prompt or without", () => {
      const repo = path.join(project, "shop");
      mkdirSync(repo);
      const named = { cwd: repo, workspacePaths: [repo] };
      adapter.answerHook("session-start", payload("sessionStartMain", { ...named, conversationId: "with", rootConversationId: "with", lastUserInput: "Hello." }), RUN);
      adapter.answerHook("session-start", payload("sessionStartMain", { ...named, conversationId: "without", rootConversationId: "without", lastUserInput: "" }), RUN);
      expect(withStore((store) => ["with", "without"].map((id) => store.sessionOf("antigravity", id)!.launchFolder))).toEqual(["shop", "shop"]);
    });

    test("records the first workspace path as the launch folder when agy names no cwd", () => {
      const repo = path.join(project, "shop");
      mkdirSync(repo);
      const input = payload("sessionStartMain", { cwd: undefined, workspacePaths: [repo] });
      expect(JSON.parse(input)).not.toHaveProperty("cwd");
      adapter.answerHook("session-start", input, RUN);
      expect(withStore((store) => store.sessionOf("antigravity", ROOT)!.launchFolder)).toBe("shop");
    });
  });

  const mainText = (run: HookRun = RUN) =>
    (JSON.parse(adapter.answerHook("session-start", payload("sessionStartMain"), run)) as { injectSteps: { systemMessage: { systemMessage: string } }[] }).injectSteps[0]!.systemMessage.systemMessage;

  test("of the main agent says how to call tmb's tools, before how to start a subagent, and to call one before saying tmb is not connected", () => {
    const text = mainText();
    expect(text).toContain("tmb's own tool names, such as `issue_get`, are never in your tool list, even when tmb is connected.");
    expect(text).toContain("Call each one with the call_mcp_tool tool: `ServerName` set to `tmb`, `ToolName` to the tool's name, and `Arguments`");
    expect(text).toContain("With `call_mcp_tool` in your list, never say tmb is not connected before such a call has failed");
    expect(text.indexOf("Call each one with the call_mcp_tool tool")).toBeLessThan(text.indexOf("call the invoke_subagent tool"));
  });

  test("of the main agent says, before how to call tmb's tools, to set one short timer and end the turn when call_mcp_tool is missing, and to go on in the next", () => {
    const text = mainText();
    const steps = [
      "call `schedule` once, with `DurationSeconds` 3 and a `Prompt` that says to go on with the user's request with tmb's tools",
      "and end the turn.",
      "In the turn the timer starts, go on with the user's request.",
      "Call each one with the call_mcp_tool tool",
    ].map((step) => text.indexOf(step));
    expect(steps).not.toContain(-1);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(text.split("`schedule`")).toHaveLength(2);
  });

  test("of the main agent says no setting is wrong, sets no timer when the tool is there, and stops after a second try", () => {
    const text = mainText();
    expect(text).toContain("First look for `call_mcp_tool` in your tool list. When it is there, set no timer.");
    expect(text).toContain("nothing is wrong and no setting needs a change");
    expect(text).toContain("If `call_mcp_tool` is still missing, do step 1 once more, with 10 seconds.");
    expect(text).toContain("If it is missing after that too, set no more timers: tell the user that tmb's server did not start");
    expect(text).toMatch(/look at MCP Servers in the app or run `tmb\S* doctor`/);
  });

  test.each<[string, HookRun]>([
    ["no one attends", { unattended: true }],
    ["tmb started for a role", { unattended: false, start: { line: "task_id=1", id: "1" } }],
  ])("of a run %s says how to call tmb's tools and nothing of a timer", (_name, run) => {
    const text = mainText(run);
    expect(text).toContain("Call each one with the call_mcp_tool tool");
    expect(text).not.toContain("`schedule`");
    expect(text).not.toContain("timer");
  });

  test("of a subagent answers {} and opens no session of its own", () => {
    expect(adapter.answerHook("session-start", payload("sessionStartSubagent"), RUN)).toBe("{}");
    expect(withStore((store) => store.sessionOf("antigravity", SUBAGENT))).toBeNull();
    expect(withStore((store) => store.sessionOf("antigravity", ROOT))).toBeNull();
  });
});

describe("a subagent's start", () => {
  test("of a worker with no task_id line is denied with decision deny, the engine's reason and how to start one in agy", () => {
    const answer = JSON.parse(adapter.answerHook("pre-tool-use", spawn("worker", "Do the task."), RUN)) as Record<string, string>;
    expect(Object.keys(answer).sort()).toEqual(["decision", "reason"]);
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("task_id=<id>");
    expect(answer.reason).toContain("In Antigravity, call invoke_subagent");
    expect(lastEvent()).toMatchObject({ type: "before-agent-start", role: "worker", action: "Do the task." });
  });

  test("of a worker with a started task's line is allowed, PostToolUse binds the run to its conversation and its Stop ends it", () => {
    const task = openTask();
    expect(adapter.answerHook("pre-tool-use", spawn("worker", `task_id=${task.id}\nGo.`), RUN)).toBe("{}");
    expect(withStore((store) => store.openRuns("worker").map((run) => run.taskId))).toEqual([task.id]);
    expect(decisions().at(-1)!.sessionId).toBe(withStore((store) => store.sessionOf("antigravity", ROOT)!.id));

    expect(adapter.answerHook("post-tool-use", started("worker"), RUN)).toBe("{}");
    expect(withStore((store) => store.boundAgentRun("worker", "antigravity", SUBAGENT))).toMatchObject({ taskId: task.id, endedAt: null, model: null, requestedModel: null });

    expect(adapter.answerHook("session-start", payload("sessionStartSubagent"), RUN)).toBe("{}");
    expect(adapter.answerHook("stop", subagentStop(), RUN)).toBe("{}");
    expect(withStore((store) => store.openRuns("worker"))).toEqual([]);
    expect(withStore((store) => store.agentStoppedRun("worker", "antigravity", SUBAGENT))).toMatchObject({ taskId: task.id, cost: null });
  });

  test("a subagent's final Stop ends its run with its transcript's tokens per model, its model, its tool calls and the usage source transcript", () => {
    startBeforeTranscript();
    const task = boundWorker();
    expect(adapter.answerHook("stop", subagentStop({ transcriptPath: TRANSCRIPT }), RUN)).toBe("{}");
    expect(boundRun()).toMatchObject({ taskId: task.id, endedAt: expect.any(String), cost: TRANSCRIPT_USAGE, model: "gemini-4-neon-medium", effort: "medium", effortSource: "transcript", usageSource: "transcript", provider: null, ...TRANSCRIPT_TOOLS });
  });

  test("a Stop after the run ended with its task writes the tokens and model onto that ended run", () => {
    startBeforeTranscript();
    boundWorker();
    // The run ends after the transcript's last usage, as a run that held it would.
    setSystemTime(new Date("2026-12-01T00:01:00.000Z"));
    withStore((store) => store.endRun({ kind: "tmb", source: "lifecycle" }, boundRun()!.id, { outcome: FINISHED }));
    const ended = boundRun()!;
    expect(adapter.answerHook("stop", subagentStop({ transcriptPath: TRANSCRIPT }), RUN)).toBe("{}");
    expect(boundRun()).toMatchObject({ id: ended.id, endedAt: ended.endedAt, outcome: FINISHED, cost: TRANSCRIPT_USAGE, model: "gemini-4-neon-medium", effort: "medium", effortSource: "transcript", usageSource: "transcript" });
  });

  test.each([
    ["gemini-4-neon-xhigh", "xhigh", "transcript"],
    ["gemini-pro-orchestrator", null, null],
  ] as const)("a run asks for no effort, as agy's agent files take none, and one on %s ends with effort %p", (model, effort, effortSource) => {
    const task = boundWorker();
    expect(boundRun()).toMatchObject({ taskId: task.id, endedAt: null, effort: null, effortSource: null });
    const file = path.join(project, "transcript.jsonl");
    writeFileSync(file, JSON.stringify({ step_index: 1, model, input_tokens: 1, output_tokens: 1 }));
    adapter.answerHook("stop", subagentStop({ transcriptPath: file }), RUN);
    expect(boundRun()).toMatchObject({ taskId: task.id, endedAt: expect.any(String), model, effort, effortSource });
  });

  test("a Stop with no readable transcript, or no path to one, ends the run as not measured", () => {
    for (const transcriptPath of [path.join(import.meta.dir, "absent.jsonl"), undefined]) {
      boundWorker();
      expect(adapter.answerHook("stop", subagentStop({ transcriptPath }), RUN)).toBe("{}");
      expect(boundRun()).toMatchObject({ endedAt: expect.any(String), cost: null, model: null, usageSource: "not_measured", toolCalls: null, tools: null });
    }
  });

  test("a Stop with fullyIdle false leaves the run open, and the next one with fullyIdle true ends it", () => {
    startBeforeTranscript();
    boundWorker();
    const before = decisions().length;
    expect(adapter.answerHook("stop", subagentStop({ fullyIdle: false, transcriptPath: TRANSCRIPT }), RUN)).toBe("{}");
    expect(boundRun()).toMatchObject({ endedAt: null, outcome: null, cost: null });
    expect(decisions()).toHaveLength(before);

    adapter.answerHook("stop", subagentStop({ fullyIdle: true, transcriptPath: TRANSCRIPT }), RUN);
    expect(boundRun()).toMatchObject({ endedAt: expect.any(String), cost: TRANSCRIPT_USAGE });
  });

  test("a Stop that says nothing of fullyIdle ends the run", () => {
    boundWorker();
    adapter.answerHook("stop", subagentStop({ fullyIdle: undefined }), RUN);
    expect(boundRun()!.endedAt).not.toBeNull();
  });

  test("the main agent's Stop saves its session's tokens whatever fullyIdle says, and ends no run", () => {
    adapter.answerHook("session-start", payload("sessionStartMain"), RUN);
    boundWorker();
    const session = () => withStore((store) => store.sessionOf("antigravity", ROOT)!);
    const events = () => withStore((store) => store.history(session().id).length);
    withStore((store) => workIn(store, "antigravity", ROOT));
    const unmeasured = events();
    expect(adapter.answerHook("stop", payload("stopMain", { fullyIdle: false, transcriptPath: TRANSCRIPT }), RUN)).toBe("{}");
    expect(session()).toMatchObject({ endedAt: null, cost: TRANSCRIPT_USAGE, provider: null });
    // A reading alone is no event.
    expect(events()).toBe(unmeasured);

    for (const transcriptPath of [TRANSCRIPT, path.join(import.meta.dir, "absent.jsonl")]) {
      expect(adapter.answerHook("stop", payload("stopMain", { fullyIdle: true, transcriptPath }), RUN)).toBe("{}");
    }
    expect(session()).toMatchObject({ endedAt: expect.any(String), cost: TRANSCRIPT_USAGE });
    expect(boundRun()!.endedAt).toBeNull();
  });

  // `agy --print` raises no event at its end but its last Stop, which no field tells from a turn's end of a session that goes on.
  test("the main agent's Stop with nothing left running ends its session's row, as the last one of an `agy --print` run must", () => {
    adapter.answerHook("session-start", payload("sessionStartMain"), RUN);
    const session = () => withStore((store) => store.sessionOf("antigravity", ROOT)!);
    withStore((store) => workIn(store, "antigravity", ROOT));
    adapter.answerHook("stop", payload("stopMain", { fullyIdle: false, transcriptPath: TRANSCRIPT }), RUN);
    expect(session().endedAt).toBeNull();
    for (const idle of [{ fullyIdle: true }, { fullyIdle: undefined }]) {
      adapter.answerHook("pre-tool-use", mcpCall("feature_brief", { name: "x" }, "preToolUseCallMcpToolMain", { conversationId: ROOT, rootConversationId: ROOT }), RUN);
      expect(session().endedAt).toBeNull();
      adapter.answerHook("stop", payload("stopMain", { ...idle, transcriptPath: TRANSCRIPT }), RUN);
      expect(session()).toMatchObject({ endedAt: expect.any(String), cost: TRANSCRIPT_USAGE, role: "planner" });
    }
    expect(withStore((store) => store.unendedSessions())).toEqual([]);
  });

  test("the main agent's Stop leaves a pending outside change for the next session start to tell", () => {
    const planned = withStore((store) => store.createIssue(PLANNER, { title: "Planned" }));
    const pending = (tell: () => string) => {
      withStore((store) => store.appendComment({ kind: "human" }, { issueId: planned, kind: "note", body: "Check the contrast." }));
      adapter.answerHook("stop", payload("stopMain", { transcriptPath: TRANSCRIPT }), RUN);
      expect(tell()).toContain(OUTSIDE_CHANGES_HEADING);
    };
    adapter.answerHook("session-start", payload("sessionStartMain"), RUN);
    pending(() => adapter.answerHook("session-start", payload("sessionStartMain"), RUN) as string);
  });

  test("the main agent's Stop ends no run and records no decision", () => {
    const task = openTask();
    adapter.answerHook("pre-tool-use", spawn("worker", `task_id=${task.id}`), RUN);
    const before = decisions().length;
    expect(adapter.answerHook("stop", payload("stopMain"), RUN)).toBe("{}");
    expect(withStore((store) => store.openRuns("worker"))).toHaveLength(1);
    expect(decisions()).toHaveLength(before);
  });

  test("a stop of a subagent tmb saw no start of ends nothing", () => {
    const task = openTask();
    adapter.answerHook("pre-tool-use", spawn("worker", `task_id=${task.id}`), RUN);
    expect(adapter.answerHook("stop", subagentStop({ transcriptPath: TRANSCRIPT }), RUN)).toBe("{}");
    expect(withStore((store) => store.openRuns("worker"))).toHaveLength(1);
    expect(withStore((store) => store.sessionOf("antigravity", ROOT)!.cost)).toBeNull();
  });

  test("a failed start, or a result that names no subagent, binds nothing and records no role", () => {
    const task = openTask();
    adapter.answerHook("pre-tool-use", spawn("worker", `task_id=${task.id}`), RUN);
    expect(adapter.answerHook("post-tool-use", started("worker", { error: "subagent not found", result: "" }), RUN)).toBe("{}");
    expect(adapter.answerHook("post-tool-use", started("worker", { result: "Something else happened." }), RUN)).toBe("{}");
    expect(withStore((store) => store.boundAgentRun("worker", "antigravity", SUBAGENT))).toBeNull();
    adapter.answerHook("stop", subagentStop(), RUN);
    expect(withStore((store) => store.openRuns("worker"))).toHaveLength(1);
  });

  test("a start from inside a subagent raises nothing", () => {
    expect(adapter.answerHook("pre-tool-use", payload("preToolUseCallMcpToolSubagent", spawnCall("worker", "Do it.")), RUN)).toBe("{}");
    expect(decisions()).toEqual([]);
  });

  test("is denied when the record cannot be read, as the gates fail closed", () => {
    breakRecord();
    const answer = JSON.parse(adapter.answerHook("pre-tool-use", spawn("reviewer", "Review it."), RUN)) as Record<string, string>;
    expect(answer).toMatchObject({ decision: "deny", reason: expect.stringContaining("cannot read the project's record") });
  });
});

describe("a subagent whose transcript opens with its starter's lines", () => {
  const INNER = "03a43331-c922-4d29-a1fb-68fbcec0c83c";
  const conversation = (id: string) => path.join(project, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
  const write = (id: string, ...lines: Record<string, unknown>[]) => {
    mkdirSync(path.dirname(conversation(id)), { recursive: true });
    writeFileSync(conversation(id), lines.map((line, step_index) => JSON.stringify({ step_index, created_at: `2026-12-01T00:00:0${step_index}.000Z`, ...line })).join("\n"));
  };
  const response = (input_tokens: number, more: Record<string, unknown> = {}) => ({ type: "PLANNER_RESPONSE", model: "gemini-helium-low", input_tokens, cache_read_tokens: 0, output_tokens: 1, ...more });
  const startResult = (id: string) => `Created the following subagent:\n${JSON.stringify({ conversationId: id })}`;
  const starts = (id: string) => [response(7, { tool_calls: [{ name: "invoke_subagent", args: {} }] }), { type: "GENERIC", content: startResult(id) }];
  const stopMain = () => adapter.answerHook("stop", payload("stopMain", { transcriptPath: conversation(ROOT) }), RUN);
  const stopAgent = (id: string) => {
    if (withStore((store) => store.agentRuns("reviewer", "antigravity", id)).length === 0) {
      adapter.answerHook("pre-tool-use", spawn("reviewer", "Review it."), RUN);
      adapter.answerHook("post-tool-use", started("reviewer", { result: startResult(id) }), RUN);
    }
    adapter.answerHook("stop", subagentStop({ conversationId: id, transcriptPath: conversation(id) }), RUN);
  };
  const inputOf = (cost: readonly { inputTokens: number }[] | null) => (cost ?? []).reduce((sum, { inputTokens }) => sum + inputTokens, 0);
  const held = (...agents: string[]) => withStore((store) => [inputOf(store.sessionOf("antigravity", ROOT)!.cost), ...agents.map((id) => inputOf(store.agentRuns("reviewer", "antigravity", id)[0]!.cost))]);

  beforeEach(() => {
    startBeforeTranscript();
    adapter.answerHook("session-start", payload("sessionStartMain"), RUN);
    withStore((store) => workIn(store, "antigravity", ROOT));
  });

  for (const [name, hooks] of [["the session's reading first", [stopMain, () => stopAgent(SUBAGENT)]], ["its stop first", [() => stopAgent(SUBAGENT), stopMain]]] as const) {
    test.each([["a response id", { response_id: "r-1" }], ["no response id", {}]])(`has its own requests alone, ${name}, by %s`, (_, more) => {
      const copy = [response(3000, more), ...starts(SUBAGENT)];
      write(ROOT, ...copy);
      write(SUBAGENT, ...copy, response(50));
      for (const hook of [...hooks, ...hooks]) hook();
      expect(held(SUBAGENT)).toEqual([3007, 50]);
    });
  }

  test("leaves a starter that is a subagent its requests too", () => {
    const main = [response(3000), ...starts(SUBAGENT)];
    const outer = [...main, response(50), ...starts(INNER)];
    write(ROOT, ...main);
    write(SUBAGENT, ...outer);
    write(INNER, ...outer, response(2));
    stopAgent(INNER);
    stopAgent(SUBAGENT);
    stopMain();
    expect(held(SUBAGENT, INNER)).toEqual([3007, 57, 2]);
    expect(withStore((store) => [SUBAGENT, INNER].map((id) => store.agentRuns("reviewer", "antigravity", id)[0]!.missingRequests))).toEqual([null, null]);
  });

  test("has the own requests alone of an agent inside it that has no run", () => {
    const main = [response(3000), ...starts(SUBAGENT)];
    const outer = [...main, response(50), ...starts(INNER)];
    write(ROOT, ...main);
    write(SUBAGENT, ...outer);
    write(INNER, ...outer, response(2));
    stopMain();
    stopAgent(SUBAGENT);
    expect(held(SUBAGENT)).toEqual([3007, 59]);
  });
});

describe("a subagent's edit", () => {
  test("by a reviewer, edit_file or write_file, is denied, naming the role", () => {
    adapter.answerHook("post-tool-use", started("reviewer"), RUN);
    for (const tool of ["edit_file", "write_file"]) {
      const answer = JSON.parse(adapter.answerHook("pre-tool-use", editCall(tool), RUN)) as Record<string, string>;
      expect(answer).toEqual({ decision: "deny", reason: expect.stringContaining("The reviewer role may not edit files") });
    }
  });

  test("by a worker, the main agent or a subagent tmb saw no start of is allowed", () => {
    expect(adapter.answerHook("pre-tool-use", editCall("edit_file"), RUN)).toBe("{}");
    expect(adapter.answerHook("pre-tool-use", editCall("write_file", "preToolUseCallMcpToolMain"), RUN)).toBe("{}");
    adapter.answerHook("post-tool-use", started("worker"), RUN);
    expect(adapter.answerHook("pre-tool-use", editCall("edit_file"), RUN)).toBe("{}");
  });

  test("another tool, such as read_file, is not judged", () => {
    adapter.answerHook("post-tool-use", started("reviewer"), RUN);
    expect(adapter.answerHook("pre-tool-use", editCall("read_file"), RUN)).toBe("{}");
  });
});

describe("a definition of a new agent", () => {
  const defineCall = (fixture: string) =>
    payload(fixture, {
      toolCall: { args: { Name: "my_worker", Description: "Edits.", SystemPrompt: "Edit.", EnableWriteTools: true, EnableMCPTools: true, EnableSubagentTools: false }, id: "call_2", name: "define_subagent" },
    });

  test("by the main agent, a subagent tmb started or one it saw no start of, is denied, naming invoke_subagent and tmb's roles", () => {
    adapter.answerHook("post-tool-use", started("worker"), RUN);
    for (const fixture of ["preToolUseCallMcpToolMain", "preToolUseCallMcpToolSubagent", "preToolUseInvokeSubagent"]) {
      const answer = JSON.parse(adapter.answerHook("pre-tool-use", defineCall(fixture), RUN)) as Record<string, string>;
      expect(answer).toEqual({ decision: "deny", reason: expect.stringContaining("invoke_subagent") });
      expect(answer.reason).toContain(".agents/agents (worker, reviewer)");
    }
  });

  test("is denied even when the record cannot be read", () => {
    breakRecord();
    expect(JSON.parse(adapter.answerHook("pre-tool-use", defineCall("preToolUseCallMcpToolMain"), RUN))).toMatchObject({ decision: "deny" });
  });
});

describe("a tmb tool call", () => {
  test("from a bound reviewer raises agent-tool-call under its role and conversation, reopening the run its stop ended", () => {
    withStore((store) => store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "0".repeat(40) }));
    expect(adapter.answerHook("pre-tool-use", spawn("reviewer", "feature=feat/x\nReview it."), RUN)).toBe("{}");
    adapter.answerHook("post-tool-use", started("reviewer"), RUN);
    adapter.answerHook("stop", subagentStop(), RUN);
    expect(withStore((store) => store.openRuns("reviewer"))).toHaveLength(0);

    expect(adapter.answerHook("pre-tool-use", mcpCall("feature_brief", { name: "feat/x" }), RUN)).toBe("{}");
    expect(lastEvent()).toMatchObject({ type: "agent-tool-call", role: "reviewer", action: "feature_brief" });
    expect(decisions().at(-1)!.createdBy).toMatchObject({ kind: "agent", role: "reviewer", host: "antigravity" });
    expect(withStore((store) => store.openRuns("reviewer"))).toHaveLength(1);
  });

  test("from the main agent, from a subagent tmb saw no start of, to another server or of another tool raises nothing", () => {
    adapter.answerHook("post-tool-use", started("reviewer"), RUN);
    const quiet = [
      mcpCall("feature_brief", { name: "x" }, "preToolUseCallMcpToolMain"),
      mcpCall("feature_brief", { name: "x" }, "preToolUseCallMcpToolSubagent", { conversationId: "11111111-2222-3333-4444-555555555555" }),
      payload("preToolUseCallMcpToolSubagent"),
      mcpCall("issue_list", {}),
    ];
    for (const input of quiet) expect(adapter.answerHook("pre-tool-use", input, RUN)).toBe("{}");
    expect(decisions()).toEqual([]);
    breakRecord();
    for (const input of quiet) expect(adapter.answerHook("pre-tool-use", input, RUN)).toBe("{}");
  });
});

describe("a worker's tmb tool call naming its task", () => {
  // A worker's folder is its worktree, inside the project; tmb climbs from it to the record, which a test run turns off.
  useParentClimb();

  test("from a worker in the project folder agy gives it is no folder gate; from a worktree it is", () => {
    const task = openTask();
    adapter.answerHook("post-tool-use", started("worker"), RUN);
    expect(adapter.answerHook("pre-tool-use", mcpCall("task_brief", { id: task.id, role: "worker" }), RUN)).toBe("{}");
    expect(decisions().map((row) => JSON.parse(row.event).type)).not.toContain("worker-in-folder");

    expect(adapter.answerHook("pre-tool-use", mcpCall("task_close", { id: task.id.toLowerCase() }, "preToolUseCallMcpToolSubagent", { cwd: task.worktree }), RUN)).toBe("{}");
    expect(lastEvent()).toMatchObject({ type: "worker-in-folder", role: "worker", task: task.id, action: task.worktree, closing: true });
  });

  test("from another task's worktree once its own task closed opens a run there, which takes the transcript after the first run alone", () => {
    const at = (time: string) => `2026-12-01T00:00:${time}Z`;
    setSystemTime(new Date(at("00")));
    const first = boundWorker();
    const file = path.join(project, "transcript.jsonl");
    const response = (step_index: number, time: string, output_tokens: number) => JSON.stringify({ step_index, type: "PLANNER_RESPONSE", created_at: at(time), model: "gemini-4-neon-medium", input_tokens: 0, output_tokens, tool_calls: [{ name: "run_command", args: {} }] });
    const lines = [response(1, "01", 10)];
    const stop = (time: string) => {
      setSystemTime(new Date(at(time)));
      writeFileSync(file, lines.join("\n"));
      adapter.answerHook("stop", subagentStop({ transcriptPath: file }), RUN);
    };
    withStore((store) => store.updateTask(PLANNER, first.id, { state: "in_review", move: { cause: "checks_passed", causeRef: null } }));
    stop("10");
    const before = boundRun();
    expect(before).toMatchObject({ outcome: FINISHED, toolCalls: 1, cost: [{ outputTokens: 10 }] });

    const worktree = path.join(project, ".tmb", "worktrees", "b");
    mkdirSync(worktree, { recursive: true });
    const second = withStore((store) => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree }));
    lines.push(response(2, "20", 3));
    setSystemTime(new Date(at("21")));
    adapter.answerHook("pre-tool-use", mcpCall("task_brief", { id: second }, "preToolUseCallMcpToolSubagent", { cwd: worktree }), RUN);
    lines.push(response(3, "30", 4));
    stop("40");
    expect(boundRun()).toMatchObject({ taskId: second, resumedFrom: before!.id, outcome: "stopped", toolCalls: 2, cost: [{ outputTokens: 7 }] });
    expect(withStore((store) => store.getRun(before!.id))).toEqual(before);
  });

  test("from another task's worktree in the same turn counts a helper started there on that task's run alone", () => {
    const HELPER = "03a43331-c922-4d29-a1fb-68fbcec0c83c";
    const at = (time: string) => `2026-12-01T00:00:${time}Z`;
    const conversation = (id: string) => path.join(project, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
    const write = (id: string, ...lines: Record<string, unknown>[]) => {
      mkdirSync(path.dirname(conversation(id)), { recursive: true });
      writeFileSync(conversation(id), lines.map((line, step_index) => JSON.stringify({ step_index, ...line })).join("\n"));
    };
    const response = (time: string, output_tokens: number) => ({ type: "PLANNER_RESPONSE", created_at: at(time), model: "gemini-4-neon-medium", input_tokens: 0, output_tokens });
    setSystemTime(new Date(at("00")));
    const first = boundWorker();
    const worktree = path.join(project, ".tmb", "worktrees", "b");
    mkdirSync(worktree, { recursive: true });
    const second = withStore((store) => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree }));
    setSystemTime(new Date(at("10")));
    withStore((store) => {
      store.updateTask(PLANNER, first.id, { state: "in_review", move: { cause: "checks_passed", causeRef: null } });
      for (const { id } of store.openRuns("worker", first.id)) store.endRun(PLANNER, id, { outcome: FINISHED, cost: null });
    });
    setSystemTime(new Date(at("20")));
    adapter.answerHook("pre-tool-use", mcpCall("task_brief", { id: second }, "preToolUseCallMcpToolSubagent", { cwd: worktree }), RUN);
    write(SUBAGENT, response("05", 10), { ...response("25", 3), tool_calls: [{ name: "invoke_subagent", args: {} }] }, { type: "GENERIC", created_at: at("26"), content: `Created the following subagent:\n${JSON.stringify({ conversationId: HELPER })}` });
    write(HELPER, response("27", 5000));
    setSystemTime(new Date(at("40")));
    adapter.answerHook("stop", subagentStop({ transcriptPath: conversation(SUBAGENT) }), RUN);
    const costs = (task: string) => withStore((store) => store.listTaskRuns(task)).map((run) => run.cost!.reduce((sum, { outputTokens }) => sum + outputTokens, 0));
    expect([costs(first.id), costs(second)]).toEqual([[10], [5003]]);
  });

  test("whose arguments come as JSON text is read the same", () => {
    const task = openTask();
    adapter.answerHook("post-tool-use", started("worker"), RUN);
    adapter.answerHook("pre-tool-use", payload("preToolUseCallMcpToolSubagent", { cwd: task.worktree, toolCall: { args: { Arguments: JSON.stringify({ id: task.id }), ServerName: "tmb", ToolName: "task_brief" }, id: "c", name: "call_mcp_tool" } }), RUN);
    expect(lastEvent()).toMatchObject({ type: "worker-in-folder", task: task.id });
  });
});

describe("what the command line reads from agy's input", () => {
  test("the project is the input's cwd, else its first workspace path, and the session is the root conversation", () => {
    expect(adapter.sessionProject(payload("preToolUseCallMcpToolSubagent"))).toBe(project);
    expect(adapter.sessionProject(JSON.stringify({ workspacePaths: [project] }))).toBe(project);
    expect(adapter.sessionId(payload("stopSubagent"))).toBe(ROOT);
    expect(adapter.sessionId(JSON.stringify({ cwd: project }))).toBeNull();
    expect(adapter.sessionProject("{not json")).toBeNull();
    expect(adapter.sessionId("{not json")).toBeNull();
  });

  test("a tool call's session is its _meta's root conversation, none when the call names none", () => {
    const meta = {
      "antigravity.google/conversation_id": SUBAGENT,
      "antigravity.google/parent_conversation_id": ROOT,
      "antigravity.google/root_conversation_id": ROOT,
      progressToken: "2cfa7ff2-2f70-43b6-8934-0ef91737ad1b:4",
    };
    expect(adapter.toolCallSessionId(meta)).toBe(ROOT);
    for (const other of [undefined, null, "x", { "antigravity.google/root_conversation_id": " " }, { sessionId: ROOT }]) expect(adapter.toolCallSessionId(other)).toBeNull();
  });

  test("the new subagent's conversation is read from the JSON object in a start's result", () => {
    const result = (JSON.parse(payload("postToolUseInvokeSubagent")) as { result: string }).result;
    expect(startedConversationId(result)).toBe(SUBAGENT);
    expect(startedConversationId("Created the following subagent:\nnot json")).toBeUndefined();
    expect(startedConversationId('{"conversationId":"x"}')).toBeUndefined();
  });

  test("an unknown hook or input that is no JSON throws, for `tmb hook` to report", () => {
    expect(() => adapter.answerHook("session-end", payload("stopMain"), RUN)).toThrow("unknown hook event 'session-end'");
    expect(() => adapter.answerHook("pre-tool-use", "{not json", RUN)).toThrow();
  });
});

describe("the session start's attribution lines", () => {
  const given = (fields: Record<string, unknown>) =>
    (JSON.parse(adapter.answerHook("session-start", payload("sessionStartMain", fields), RUN)) as { injectSteps: { systemMessage: { systemMessage: string } }[] }).injectSteps[0]!.systemMessage.systemMessage;

  test("name the Human's and the family of the model agy names in modelName, else Gemini", () => {
    expect(given({})).toContain("\nPowered by [Trust My Bot](https://trustmy.bot)\n");
    expect(given({})).toContain("\nPosted by Gemini via [Trust My Bot](https://trustmy.bot)\n");
    expect(given({ modelName: "claude-sonnet-5-5" })).toContain("\nPosted by Claude via [Trust My Bot](https://trustmy.bot)\n");
    expect(given({ modelName: undefined })).toContain("\nPosted by Gemini via [Trust My Bot](https://trustmy.bot)\n");
  });
});

describe("before a model call", () => {
  const OTHER = { host: "claude-code", input: () => JSON.stringify({ session_id: "other", cwd: project, prompt: "go on" }) };
  /** agy 1.6.1's fixtures hold no PreInvocation: this one is the main agent's Stop with the fields Antigravity's docs name. */
  const preInvocation = (fields: Record<string, unknown> = {}) =>
    payload("stopMain", { hookEventName: "PreInvocation", invocationNum: 0, initialNumSteps: 1, lastUserInput: "Go on.", ...fields });
  const answer = (fields?: Record<string, unknown>, run: HookRun = RUN) => adapter.answerHook("pre-invocation", preInvocation(fields), run) as string;
  /** Another session claims a change this one was told of; returns the change. */
  const claimByOther = () =>
    withStore((store) => {
      const [own, other] = [store.sessionOf("antigravity", ROOT)!.id, store.sessionOf(OTHER.host, "other")!.id];
      const change = store.history(store.createIssue({ kind: "human" }, { title: "Export" }))[0]!.id;
      routeOutsideChanges(store, own);
      store.deliveries.markTold(own, [change]);
      changeClaims(store, { ...PLANNER, host: OTHER.host, session: other }, {}).claim(change);
      return change;
    });

  beforeEach(() => {
    adapter.answerHook("session-start", payload("sessionStartMain"), RUN);
    adapterById(OTHER.host).answerHook("session-start", OTHER.input(), RUN);
  });

  test("news is injected as one system message, once", () => {
    const change = claimByOther();
    const told = JSON.parse(answer()) as { injectSteps: { systemMessage: { systemMessage: string } }[] };
    expect(told).toEqual({ injectSteps: [{ systemMessage: { systemMessage: expect.stringContaining(`claimed the change ${change}`) } }] });
    expect(answer()).toBe("{}");
  });

  test("a later call of the same turn tells what arrived meanwhile, and the next one nothing", () => {
    expect(answer()).toBe("{}");
    const change = claimByOther();
    expect(answer({ invocationNum: 1 })).toContain(change);
    expect(answer({ invocationNum: 2 })).toBe("{}");
  });

  test("only a turn's first call judges the prompt", () => {
    const before = decisions().length;
    const line = { conversationId: "new", rootConversationId: "new", lastUserInput: `task_id=${openTask().id}` };
    answer({ ...line, invocationNum: 1 });
    expect(decisions()).toHaveLength(before);
    answer(line);
    expect(decisions()).toHaveLength(before + 1);
  });

  test("a session tmb started for a role is judged at a turn's first call alone", () => {
    const run: HookRun = { unattended: true, start: { line: `task_id=${openTask().id}`, id: "01KA0000000000000000000000" } };
    const before = decisions().length;
    expect(answer({ invocationNum: 1 }, run)).toBe("{}");
    expect(decisions()).toHaveLength(before);
  });

  test("with nothing unread, or from a subagent while news waits, injects nothing", () => {
    expect(answer()).toBe("{}");
    const change = claimByOther();
    expect(answer({ conversationId: SUBAGENT })).toBe("{}");
    expect(answer()).toContain(change);
  });

  test("after an idle Stop leaves the session's row with no end time", () => {
    const endedAt = () => withStore((store) => store.sessionOf("antigravity", ROOT)!.endedAt);
    adapter.answerHook("stop", payload("stopMain", { fullyIdle: true }), RUN);
    expect(endedAt()).not.toBeNull();
    answer();
    expect(endedAt()).toBeNull();
  });

  test("a change for an open Antigravity session waits for its next turn and is offered to no other", () => {
    withStore((store) => {
      const actor = { ...PLANNER, session: store.sessionOf("antigravity", ROOT)!.id };
      const issueId = store.createIssue(actor, { title: "Export" });
      store.appendTask(actor, { issueId, title: "Work" });
      store.appendComment({ kind: "human" }, { issueId, kind: "note", body: "Look at this" });
    });
    expect(adapterById(OTHER.host).answerHook("user-prompt-submit", OTHER.input(), RUN)).not.toContain("Look at this");
    expect(answer()).toContain("Look at this");
  });
});

test("a planner's conversation holds the main conversation's id", () => {
  adapter.answerHook("session-start", payload("sessionStartMain"), RUN);
  withStore((store) => {
    const { id } = store.sessionOf("antigravity", ROOT)!;
    expect(store.conversations.ofSession(id)).toMatchObject({ hostConversationId: ROOT, sessionIds: [id], isOpen: true });
  });
});
