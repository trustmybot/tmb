// What each host's reader takes from the output of a run tmb started, proved on one recorded run per host, and how
// it takes an event it does not know, a line that is no event and a run cut short (trustmybot/tmb#802).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { usageOf } from "../../../src/adapters/common/index.ts";
import { adapterById, HOST_ADAPTERS, type HostRunReader } from "../../../src/adapters/index.ts";
import type { HostRunReading } from "../../../src/engine/index.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { hostRunLines, hostRunSession } from "../../lib/host-runs/index.ts";

setDefaultTimeout(30_000);

function readingOf(host: string, lines: readonly (string | object)[], continues = false): HostRunReading {
  const reader = adapterById(host).runReader(continues);
  for (const line of lines) reader.read(typeof line === "string" ? line : JSON.stringify(line));
  return reader.end();
}

const ANSWER = "<final answer>";

describe("a recorded run", () => {
  test("of Claude Code names its models, tokens by class, cost, calls, turns and times", () => {
    const { report, usage, ...rest } = readingOf("claude-code", hostRunLines("claude-code"));
    expect(rest).toEqual({ answer: ANSWER, model: "claude-haiku-5-5", provider: "firstParty", tools: { toolCalls: 1, tools: { Bash: { calls: 1, resultChars: 8 } } }, nestedTools: null });
    expect(usage).toMatchObject([{ model: "claude-haiku-5-5", inputTokens: 4, outputTokens: 95, cacheReadTokens: 68279, cacheWriteTokens: 21784, parts: [{ tier: "standard", region: null, cacheWrites: { "1h": 21784 } }] }]);
    expect(report).toMatchObject({
      hostSessionId: hostRunSession("claude-code"),
      models: ["claude-haiku-5-5"],
      tokens: [{ model: "claude-haiku-5-5", thinkingTokens: 0, cacheCreationEphemeral1hInputTokens: 21784, costUSD: 0.00508749 }],
      vendorReportedCost: { amount: 0.00508749, currency: "USD" },
      turns: 2,
      durationMs: 1919,
      timeToFirstTokenMs: 944,
      stopReason: "end_turn",
      status: "success",
      isError: false,
      error: null,
      serviceTier: "standard",
    });
    expect(report.events["system/init"]!.kept[0]).toMatchObject({ permissionMode: "acceptEdits", claude_code_version: "2.1.353" });
    expect(report.events.assistant).toEqual({ count: 2, kept: [] });
    expect(JSON.stringify(report)).not.toContain(ANSWER);
  });

  test("of Codex names its tokens by class and counts its exec call once, not again as the command it ran, and no model or cost", () => {
    const { report, usage, ...rest } = readingOf("codex", hostRunLines("codex"));
    expect(rest).toEqual({ answer: ANSWER, model: null, provider: null, tools: { toolCalls: 1, tools: { exec: { calls: 1, resultChars: 0 } } }, nestedTools: null });
    expect(usage).toMatchObject([{ model: null, inputTokens: 4897, outputTokens: 72, cacheReadTokens: 27293, cacheWriteTokens: 0 }]);
    expect(report).toMatchObject({
      hostSessionId: hostRunSession("codex"),
      models: [],
      tokens: [{ model: null, input_tokens: 32190, cached_input_tokens: 27293, cache_write_input_tokens: 0, output_tokens: 72, reasoning_output_tokens: 0 }],
      vendorReportedCost: null,
      turns: 1,
      status: "completed",
      isError: false,
      error: null,
    });
    expect(JSON.stringify(report)).not.toContain(ANSWER);
  });

  test("of Antigravity names its model, tokens by class, calls, turns and duration, and no cost, and its totals are not split", () => {
    const reading: ReturnType<HostRunReader["end"]> = readingOf("antigravity", hostRunLines("antigravity"));
    const { report, usage, requests, ...rest } = reading;
    expect(rest).toEqual({ answer: `${ANSWER}\n`, model: "gemini-4-hydrogen-low", provider: null, tools: { toolCalls: 1, tools: { run_command: { calls: 1, resultChars: 8 } } }, nestedTools: null });
    expect(usage).toMatchObject([{ model: "gemini-4-hydrogen-low", inputTokens: 4180, outputTokens: 116, cacheReadTokens: 21835, cacheWriteTokens: 0 }]);
    expect(usage![0]).not.toHaveProperty("parts");
    expect(requests!.map(({ id }) => id)).toEqual([1, 3].map((step) => `${hostRunSession("antigravity")}/step ${step}`));
    expect(usageOf(requests!)).toMatchObject([{ model: "gemini-4-hydrogen-low", inputTokens: 4180, outputTokens: 116, cacheReadTokens: 21835 }]);
    expect(report).toMatchObject({
      hostSessionId: hostRunSession("antigravity"),
      models: ["gemini-4-hydrogen-low"],
      tokens: [{ model: "gemini-4-hydrogen-low", thinking_tokens: 75, total_tokens: 4296 }],
      vendorReportedCost: null,
      turns: 1,
      durationMs: 4146,
      status: "SUCCESS",
      isError: false,
    });
    expect(JSON.stringify(report)).not.toContain(ANSWER);
  });
});

for (const { id, name } of HOST_ADAPTERS) {
  describe(`the reader of ${name}`, () => {
    const kindField = id === "antigravity" ? "event" : "type";

    test("keeps an event it does not know, with a long text cut, and refuses a line that is no event", () => {
      const reader = adapterById(id).runReader();
      expect(reader.read("Loading…")).toBe(false);
      expect(reader.read("[1]")).toBe(false);
      expect(reader.read(JSON.stringify({ [kindField]: "brand_new", detail: { level: 3 }, long: "x".repeat(5_000) }))).toBe(true);
      const { events } = reader.end().report;
      expect(events.brand_new).toMatchObject({ count: 1, kept: [{ detail: { level: 3 } }] });
      expect(JSON.stringify(events).length).toBeLessThan(1_500);
    });

    test("keeps a new field of an event it knows, and leaves out the rest of it", () => {
      const [line] = hostRunLines(id).filter((each) => /"assistant"|"agent_message"|"step_update"/u.test(each));
      const { events } = readingOf(id, [{ ...(JSON.parse(line!) as object), rerouted_to: "model-z" }]).report;
      expect(Object.values(events)).toEqual([{ count: 1, kept: [{ rerouted_to: "model-z" }] }]);
    });

    test("bounds how many events of one kind it keeps, and counts them all", () => {
      const { events } = readingOf(id, Array.from({ length: 500 }, (_, n) => ({ [kindField]: "tick", n }))).report;
      expect(events.tick!.count).toBe(500);
      expect(events.tick!.kept.length).toBeLessThanOrEqual(20);
    });

    test("gives what a run cut short before its end had said, and an empty one nothing", () => {
      const cut = readingOf(id, hostRunLines(id).filter((line) => !/turn\.completed|"result":|"type": "result"/u.test(line)));
      expect(cut.report).toMatchObject({ hostSessionId: hostRunSession(id), status: null, isError: null });
      expect(cut.tools!.toolCalls).toBeGreaterThan(0);
      const empty = readingOf(id, []);
      expect(empty).toMatchObject({ answer: null, model: null, usage: null, tools: null });
      expect(empty.report).toMatchObject({ hostSessionId: null, isError: null, events: {} });
    });
  });
}

describe("the tokens and cost of a Claude Code run", () => {
  const MODEL = "claude-haiku-5-5";
  const used = (inputTokens: number, outputTokens: number, cacheReadInputTokens: number, cacheCreationInputTokens: number, costUSD: number) => ({ inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens, costUSD, contextWindow: 200000, maxOutputTokens: 32000, provider: "firstParty" });
  // Measured on 2.1.353: a run of $0.005025065, then `claude -p --resume` of its conversation.
  const own = used(8, 886, 125197, 2857, 0.002052895);
  const continued = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.00707796, num_turns: 3, duration_ms: 900, ttft_ms: 40, modelUsage: { [MODEL]: used(16, 1628, 150000, 30000, 0.00707796) }, model_usage_since_last_result: { [MODEL]: own } };

  test("are those of its own process when it continues a conversation", () => {
    const { report, usage, model, provider } = readingOf("claude-code", [continued], true);
    expect(report).toMatchObject({ vendorReportedCost: { amount: 0.002052895, currency: "USD" }, tokens: [{ ...own, model: MODEL }], turns: 3, durationMs: 900 });
    expect(usage).toMatchObject([{ model: MODEL, inputTokens: 8, outputTokens: 886, cacheReadTokens: 125197, cacheWriteTokens: 2857 }]);
    expect({ model, provider }).toEqual({ model: MODEL, provider: "firstParty" });
  });

  test.each([false, true])("are the sum of what each result line added, each once (continued: %p)", (continues) => {
    const other = used(1, 2, 3, 4, 0.5);
    const second = { ...continued, total_cost_usd: 9, num_turns: 1, duration_ms: 100, ttft_ms: 70, stop_reason: "end_turn", modelUsage: {}, model_usage_since_last_result: { [MODEL]: used(2, 14, 3, 143, 0.25), other } };
    const idle = { ...continued, num_turns: 0, duration_ms: 0, model_usage_since_last_result: {} };
    const { report, usage } = readingOf("claude-code", [continued, idle, second], continues);
    expect(report).toMatchObject({ turns: 4, durationMs: 1000, timeToFirstTokenMs: 40, stopReason: "end_turn", tokens: [{ model: MODEL, inputTokens: 10, outputTokens: 900, contextWindow: 200000, maxOutputTokens: 32000 }, { ...other, model: "other" }] });
    expect(report.vendorReportedCost!.amount).toBeCloseTo(0.752052895, 12);
    expect(usage).toMatchObject([{ inputTokens: 10, outputTokens: 900, cacheReadTokens: 125200, cacheWriteTokens: 3000 }, { model: "other", inputTokens: 1 }]);
  });

  test("from a version that gives the conversation's totals alone are a first run's last ones, and unknown for a continued run", () => {
    const { model_usage_since_last_result: _, ...older } = continued;
    const lines = [{ ...older, total_cost_usd: 0.001 }, older];
    expect(readingOf("claude-code", lines)).toMatchObject({ report: { vendorReportedCost: { amount: 0.00707796 }, tokens: [{ inputTokens: 16, outputTokens: 1628 }] }, usage: [{ inputTokens: 16, outputTokens: 1628 }] });
    expect(readingOf("claude-code", lines, true)).toMatchObject({ report: { vendorReportedCost: null, tokens: [], models: [], turns: 6 }, usage: null, model: null });
  });
});

test("Claude Code: a failed run names its error, and a subagent's calls are not the run's", () => {
  const call = (parent: string | null, id: string) => ({ type: "assistant", parent_tool_use_id: parent, message: { model: "m", content: [{ type: "tool_use", id, name: "Bash" }] } });
  const failed = readingOf("claude-code", [call(null, "a"), call("a", "b"), { type: "result", subtype: "error_during_execution", is_error: true, api_error_status: 529, result: "Overloaded" }]);
  expect(failed.tools).toEqual({ toolCalls: 1, tools: { Bash: { calls: 1, resultChars: 0 } } });
  expect(failed.report).toMatchObject({ isError: true, status: "error_during_execution", error: "API error 529: Overloaded" });
});

test("Claude Code: names the source of its key once its first event does, and a run at its spending limit names that as its stop", () => {
  const reader = adapterById("claude-code").runReader();
  reader.read(JSON.stringify({ type: "system", subtype: "hook_started" }));
  expect(reader.apiKeySource!()).toBeUndefined();
  expect(reader.end().report).not.toHaveProperty("apiKeySource");
  reader.read(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" }));
  expect(reader.apiKeySource!()).toBe("none");
  reader.read(JSON.stringify({ type: "result", subtype: "error_max_budget_usd", is_error: true, errors: ["Reached maximum budget ($1)"] }));
  expect(reader.end()).toMatchObject({ report: { apiKeySource: "none", status: "error_max_budget_usd" }, stop: { cause: "max_budget", detail: "Reached maximum budget ($1)" } });
});

test.each([
  [{ is_error: true, errors: ["Reached maximum number of turns (1)"] }, "Reached maximum number of turns (1)"],
  [{ is_error: false }, "the run reached its turn limit"],
])("Claude Code: a run at its turn limit is failed and names that as its stop, however its result says so (%j)", (result, detail) => {
  const reading = readingOf("claude-code", [{ type: "result", subtype: "error_max_turns", num_turns: 1, ...result }]);
  expect(reading).toMatchObject({ report: { status: "error_max_turns", isError: true, error: detail }, stop: { cause: "max_turns", detail } });
});

test("Codex: a script's calls of tool servers are named as elsewhere, its command is no second call, a call outside one is not nested, and a failed turn names its error", () => {
  const item = (event: string, body: object) => ({ type: `item.${event}`, item: body });
  const failed = readingOf("codex", [
    item("completed", { id: "0", type: "command_execution", aggregated_output: "abc" }),
    item("started", { id: "1", type: "tool_call", tool: "exec" }),
    item("started", { id: "2", type: "mcp_tool_call", server: "tmb", tool: "task_brief" }),
    item("completed", { id: "2", type: "mcp_tool_call", server: "tmb", tool: "task_brief", result: { content: [{ type: "text", text: "brief" }] } }),
    item("started", { id: "4", type: "command_execution", aggregated_output: "" }),
    item("completed", { id: "1", type: "tool_call", tool: "exec" }),
    item("completed", { id: "4", type: "command_execution", aggregated_output: "late" }),
    item("completed", { id: "3", type: "reasoning", text: "…" }),
    { type: "turn.failed", error: { message: "usage limit" } },
  ]);
  expect(failed.nestedTools).toEqual({ toolCalls: 1, tools: { mcp__tmb__task_brief: { calls: 1, resultChars: 5 } } });
  expect(failed.tools!.toolCalls).toBe(3);
  expect(failed.report).toMatchObject({ isError: true, status: "failed", error: "usage limit" });
});

describe("Codex: the tokens of a run that goes on with a thread", () => {
  isolateCodexHome();
  const THREAD = "0198c0de-0000-7000-8000-000000000003";
  const OUTPUT = [
    { type: "thread.started", thread_id: THREAD },
    { type: "turn.completed", usage: { input_tokens: 150, cached_input_tokens: 60, output_tokens: 9, reasoning_output_tokens: 4 } },
  ];
  const holdRollout = (...payloads: object[]) => {
    const day = path.join(process.env.CODEX_HOME!, "sessions", "2026", "12", "01");
    mkdirSync(day, { recursive: true });
    writeFileSync(path.join(day, `rollout-2026-12-01T10-00-00-${THREAD}.jsonl`), payloads.map((payload) => `${JSON.stringify({ timestamp: "2026-12-01T10:00:00Z", type: "event_msg", payload })}\n`).join(""));
  };
  const total = (input: number, cached: number, output: number) => ({ type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: 1 } } });

  test("are the thread's totals less the last one its rollout held before the run", () => {
    holdRollout(total(40, 10, 2), total(100, 40, 5));
    const { report, usage } = readingOf("codex", OUTPUT, true);
    expect(usage).toMatchObject([{ inputTokens: 30, cacheReadTokens: 20, outputTokens: 4, parts: [{ inputTokens: 30 }] }]);
    expect(report.tokens).toEqual([{ model: null, input_tokens: 50, cached_input_tokens: 20, output_tokens: 4, reasoning_output_tokens: 3 }]);
    expect(readingOf("codex", OUTPUT).usage).toMatchObject([{ inputTokens: 90, cacheReadTokens: 60, outputTokens: 9 }]);
  });

  test("are unknown when Codex no longer has its rollout", () => {
    expect(readingOf("codex", OUTPUT, true)).toMatchObject({ usage: null, report: { tokens: [], status: "completed" } });
  });

  test("are all of them when the thread had used none before", () => {
    holdRollout({ type: "token_count", info: null });
    expect(readingOf("codex", OUTPUT, true).usage).toMatchObject([{ inputTokens: 90, cacheReadTokens: 60, outputTokens: 9 }]);
  });
});

test("Antigravity: a run cut short has the sum of its steps' tokens", () => {
  const steps = hostRunLines("antigravity").filter((line) => !line.includes('"result":'));
  expect(readingOf("antigravity", steps).usage).toMatchObject([{ inputTokens: 4180, outputTokens: 116, cacheReadTokens: 21835 }]);
});
