// The reader of a Codex rollout: model, effort, token total, tool calls and open question cards, from fixture files in a temp folder.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { rolloutOf } from "../../../../src/adapters/codex/activity.ts";
import { usageOf } from "../../../../src/adapters/common/index.ts";
import { openCardsOf, readRollout, sessionReadingOf, totalBefore, turnTimesOf, watchThread } from "../../../../src/adapters/codex/rollout.ts";
import { ASK_WAIT_MS, holdReason } from "../../../../src/adapters/codex/host.ts";
import type { UsagePart } from "../../../../src/engine/index.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";

setDefaultTimeout(30_000);

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tmb-codex-rollout-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const turn = (payload: Record<string, unknown>) => JSON.stringify({ timestamp: "2026-12-01T00:00:00Z", type: "turn_context", payload: { turn_id: "t", cwd: "/p", ...payload } });
const tokens = (info: unknown) => JSON.stringify({ timestamp: "2026-12-01T00:00:01Z", type: "event_msg", payload: { type: "token_count", info, rate_limits: {} } });
/** The one part of a usage whose events give no prompt size. */
const unknownRange = (counts: Pick<UsagePart, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">) => [{ firstUsedAt: "2026-12-01T00:00:01.000Z", tier: null, region: null, promptOver: null, promptUpTo: null, ...counts }];
const total = { input_tokens: 1200, cached_input_tokens: 800, output_tokens: 90, reasoning_output_tokens: 40, total_tokens: 1290 };

function rollout(...lines: string[]): string {
  const file = path.join(folder, "rollout.jsonl");
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

describe("readRollout", () => {
  test("a full rollout gives the last turn's model and effort and the last total, cached input as cache read", () => {
    const file = rollout(
      turn({ model: "gpt-5-codex", effort: "low" }),
      tokens({ total_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1 }, last_token_usage: {}, model_context_window: 272000 }),
      turn({ model: "gpt-5-codex", effort: "high" }),
      tokens({ total_token_usage: total, last_token_usage: {}, model_context_window: 272000 }),
    );
    expect(readRollout(file)).toEqual({ model: "gpt-5-codex", effort: "high", providerId: null, provider: null, billing: null, requests: [expect.objectContaining({ isTotal: true }), expect.objectContaining({ isTotal: true })], usage: [{ model: "gpt-5-codex", inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0, firstUsedAt: "2026-12-01T00:00:01.000Z", lastUsedAt: "2026-12-01T00:00:01.000Z", parts: unknownRange({ inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0 }) }], tools: { toolCalls: 0, tools: {} } });
  });

  test("a token_count with a null info is skipped, and the earlier total stays", () => {
    const file = rollout(turn({ model: "m", effort: "medium" }), tokens({ total_token_usage: total }), tokens(null));
    expect(readRollout(file).usage).toEqual([{ model: "m", inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0, firstUsedAt: "2026-12-01T00:00:01.000Z", lastUsedAt: "2026-12-01T00:00:01.000Z", parts: unknownRange({ inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0 }) }]);
  });

  test("input leaves out both the cached and the written tokens, and never falls below 0", () => {
    const read = (input: number, cached: number, written: number) =>
      readRollout(rollout(turn({ model: "m" }), tokens({ total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: written, output_tokens: 1 } }))).usage?.[0];
    expect(read(1200, 800, 7)).toMatchObject({ inputTokens: 393, cacheReadTokens: 800, cacheWriteTokens: 7 });
    expect(read(100, 40, 60)).toMatchObject({ inputTokens: 0, cacheReadTokens: 40, cacheWriteTokens: 60 });
    expect(read(100, 40, 70)).toMatchObject({ inputTokens: 0, cacheReadTokens: 40, cacheWriteTokens: 70 });
  });

  test("a turn_context with no effort gives a null effort", () => {
    expect(readRollout(rollout(turn({ model: "m" }), tokens({ total_token_usage: total })))).toMatchObject({ model: "m", effort: null });
  });

  test("a rollout with no turn_context gives no usage, as there is no model to put it under", () => {
    expect(readRollout(rollout(tokens({ total_token_usage: total })))).toEqual({ model: null, effort: null, providerId: null, provider: null, billing: null, usage: null, requests: [], tools: { toolCalls: 0, tools: {} } });
  });

  test("a rollout with a model and no token_count gives the model with no usage", () => {
    expect(readRollout(rollout(turn({ model: "m", effort: "low" })))).toEqual({ model: "m", effort: "low", providerId: null, provider: null, billing: null, usage: null, requests: [], tools: { toolCalls: 0, tools: {} } });
  });

  test("a bad line and unknown fields are skipped without an error", () => {
    const file = rollout("not json", "[1]", JSON.stringify({ type: "turn_context" }), turn({ model: "m", extra: { a: 1 } }), tokens({ total_token_usage: { input_tokens: "x" } }));
    expect(readRollout(file)).toEqual({ model: "m", effort: null, providerId: null, provider: null, billing: null, usage: null, requests: [], tools: { toolCalls: 0, tools: {} } });
  });

  test("a missing file, a null path and an undefined path give nothing", () => {
    const nothing = { model: null, effort: null, providerId: null, provider: null, billing: null, usage: null, requests: [], tools: null };
    expect(readRollout(path.join(folder, "absent.jsonl"))).toEqual(nothing);
    expect(readRollout(null)).toEqual(nothing);
    expect(readRollout(undefined)).toEqual(nothing);
  });
});

describe("a rollout's tool calls", () => {
  const item = (payload: Record<string, unknown>) => JSON.stringify({ timestamp: "2026-12-01T00:00:02Z", type: "response_item", payload });
  const call = (call_id: string, name: string, fields: Record<string, unknown> = {}) => item({ type: "function_call", call_id, name, arguments: "{}", ...fields });
  const output = (call_id: string, value: unknown, type = "function_call_output") => item({ type, call_id, output: value });
  const toolsIn = (...lines: string[]) => readRollout(rollout(...lines)).tools;

  test("count each function and custom call under its tool's name, with the characters of its output's text", () => {
    expect(
      toolsIn(
        call("c1", "exec", { type: "custom_tool_call", input: "ls" }),
        output("c1", [{ type: "input_text", text: "four" }, { type: "input_image", image_url: "data:" }], "custom_tool_call_output"),
        call("c2", "exec", { type: "custom_tool_call", input: "ls" }),
        output("c2", "ok", "custom_tool_call_output"),
        call("c3", "wait"),
      ),
    ).toEqual({ toolCalls: 3, tools: { exec: { calls: 2, resultChars: 6 }, wait: { calls: 1, resultChars: 0 } } });
  });

  test("name a namespaced tool as Codex's hooks do", () => {
    expect(toolsIn(call("c1", "spawn_agent", { namespace: "collaboration" }), call("c2", "task_brief", { namespace: "mcp__tmb__" }))?.tools).toEqual({
      collaborationspawn_agent: { calls: 1, resultChars: 0 },
      mcp__tmb__task_brief: { calls: 1, resultChars: 0 },
    });
  });

  test("name a run by tool_call as the tool it ran, and a read of a definition as tool_call", () => {
    const byName = (id: string, given: string) => call(id, "tool_call", { namespace: "mcp__tmb__", arguments: given });
    expect(toolsIn(byName("c1", '{"name":"task_list","input":{}}'), byName("c2", '{"name":"task_list"}'), byName("c3", "{"))?.tools).toEqual({
      mcp__tmb__task_list: { calls: 1, resultChars: 0 },
      mcp__tmb__tool_call: { calls: 2, resultChars: 0 },
    });
  });

  test("count a call_id once and skip an output with no call, a call with no name and other lines", () => {
    const other = JSON.stringify({ type: "event_msg", payload: { type: "item_completed", item: { type: "CommandExecution", id: "x" } } });
    expect(toolsIn(call("c1", "wait"), call("c1", "wait"), output("c1", "ok"), output("c9", "lost"), item({ type: "function_call", call_id: "c2" }), other)).toEqual({ toolCalls: 1, tools: { wait: { calls: 1, resultChars: 2 } } });
  });

  test("leave out the parent's history that opens a forked thread's rollout", () => {
    const meta = (payload: Record<string, unknown>) => JSON.stringify({ type: "session_meta", payload });
    const own = JSON.stringify({ type: "event_msg", payload: { type: "thread_settings_applied", thread_id: "child" } });
    const history = [call("p1", "exec"), output("p1", "parent's")];
    expect(toolsIn(meta({ id: "child", forked_from_id: "parent" }), meta({ id: "parent" }), ...history, own, call("c1", "wait"), output("c1", "ok"))).toEqual({ toolCalls: 1, tools: { wait: { calls: 1, resultChars: 2 } } });
    expect(toolsIn(meta({ id: "child" }), ...history, own, call("c1", "wait"))?.toolCalls).toBe(2);
  });
});

test("cumulative advances belong to the active model across switches and repeats", () => {
  const file = rollout(
    turn({ model: "A" }),
    tokens({ total_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10, cache_write_input_tokens: 2 } }),
    turn({ model: "B" }),
    tokens({ total_token_usage: { input_tokens: 150, cached_input_tokens: 60, output_tokens: 15, cache_write_input_tokens: 3 } }),
    turn({ model: "A" }),
    tokens({ total_token_usage: { input_tokens: 150, cached_input_tokens: 60, output_tokens: 15, cache_write_input_tokens: 3 } }),
    "broken",
    tokens({ total_token_usage: { input_tokens: 180, cached_input_tokens: 70, output_tokens: 20, cache_write_input_tokens: 4 } }),
    '{"partial"',
  );
  const usage = readRollout(file).usage;
  expect(usage).toEqual([
    { model: "A", inputTokens: 77, outputTokens: 15, cacheReadTokens: 50, cacheWriteTokens: 3, firstUsedAt: "2026-12-01T00:00:01.000Z", lastUsedAt: "2026-12-01T00:00:01.000Z", parts: unknownRange({ inputTokens: 77, outputTokens: 15, cacheReadTokens: 50, cacheWriteTokens: 3 }) },
    { model: "B", inputTokens: 29, outputTokens: 5, cacheReadTokens: 20, cacheWriteTokens: 1, firstUsedAt: "2026-12-01T00:00:01.000Z", lastUsedAt: "2026-12-01T00:00:01.000Z", parts: unknownRange({ inputTokens: 29, outputTokens: 5, cacheReadTokens: 20, cacheWriteTokens: 1 }) },
  ]);
});

describe("the parts of a rollout's usage", () => {
  /** A token_count at `at`, with the session's totals so far and the prompt of its last request. */
  const event = (at: string | undefined, [input, cached, written, output]: [number, number, number, number], prompt?: unknown) =>
    JSON.stringify({
      ...(at === undefined ? {} : { timestamp: at }),
      type: "event_msg",
      payload: { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: written, output_tokens: output }, ...(prompt === undefined ? {} : { last_token_usage: { input_tokens: prompt } }) } },
    });

  test("are one per UTC day and prompt range, with no tier, region or lifetime, and add up to the totals", () => {
    const usage = readRollout(
      rollout(
        turn({ model: "m" }),
        event("2026-12-01T10:00:00Z", [272_000, 200_000, 2_000, 10], 272_000),
        event("2026-12-01T11:00:00Z", [544_001, 400_000, 4_000, 20], 272_001),
        event("2026-12-01T23:59:59Z", [545_001, 400_000, 4_000, 30], 1_000),
        event("2026-12-02T00:00:00Z", [546_001, 400_500, 4_100, 40], 1_000),
        event("2026-12-02T00:00:01Z", [546_101, 400_500, 4_100, 41]),
        event("2026-12-02T00:00:02Z", [546_201, 400_500, 4_100, 42], "x"),
      ),
    ).usage!;
    const none = { tier: null, region: null };
    expect(usage[0]!.parts).toEqual([
      { firstUsedAt: "2026-12-01T10:00:00.000Z", ...none, promptOver: null, promptUpTo: 272_000, inputTokens: 71_000, outputTokens: 20, cacheReadTokens: 200_000, cacheWriteTokens: 2_000 },
      { firstUsedAt: "2026-12-01T11:00:00.000Z", ...none, promptOver: 272_000, promptUpTo: null, inputTokens: 70_001, outputTokens: 10, cacheReadTokens: 200_000, cacheWriteTokens: 2_000 },
      { firstUsedAt: "2026-12-02T00:00:00.000Z", ...none, promptOver: null, promptUpTo: 272_000, inputTokens: 400, outputTokens: 10, cacheReadTokens: 500, cacheWriteTokens: 100 },
      { firstUsedAt: "2026-12-02T00:00:01.000Z", ...none, promptOver: null, promptUpTo: null, inputTokens: 200, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ]);
    expect(usage[0]).toMatchObject({ inputTokens: 141_601, outputTokens: 42, cacheReadTokens: 400_500, cacheWriteTokens: 4_100 });
  });

  test("are absent for a model with an event that has no time, and stay on the others", () => {
    const usage = readRollout(rollout(turn({ model: "a" }), event("2026-12-01T10:00:00Z", [10, 0, 0, 1], 10), event(undefined, [20, 0, 0, 2], 10), turn({ model: "b" }), event("2026-12-01T10:00:02Z", [30, 0, 0, 3], 10))).usage!;
    expect(usage.map((u) => [u.model, u.inputTokens, u.parts?.length])).toEqual([["a", 20, undefined], ["b", 10, 1]]);
  });
});

describe("the part of a resumed thread's rollout from a time on", () => {
  const at = (time: string, type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: `2026-12-01T${time}Z`, type, payload });
  const totals = (time: string, input: number, output: number) => at(time, "event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: output } } });
  const call = (time: string, call_id: string) => at(time, "response_item", { type: "function_call", call_id, name: "exec" });
  const output = (time: string, call_id: string) => at(time, "response_item", { type: "function_call_output", call_id, output: "ok" });
  const SINCE = "2026-12-01T11:00:00.000Z";
  const FIRST = [at("10:00:00", "session_meta", { id: "t", model_provider: "openai" }), at("10:00:00", "turn_context", { model: "m", effort: "low" }), call("10:00:01", "c1"), totals("10:00:02", 100, 5)];

  test("holds only the advances and calls written then or later, and leaves out a total said again and a late output of an earlier call", () => {
    const file = rollout(...FIRST, totals("11:00:00", 100, 5), output("11:00:01", "c1"), call("11:00:02", "c2"), output("11:00:03", "c2"), totals("11:00:04", 130, 7));
    const whole = readRollout(file);
    const part = readRollout(file, SINCE);
    expect(part).toMatchObject({ model: "m", effort: "low", provider: "openai", usage: [{ inputTokens: 30, outputTokens: 2, parts: [{ inputTokens: 30, outputTokens: 2 }] }], tools: { toolCalls: 1, tools: { exec: { calls: 1, resultChars: 2 } } } });
    expect(part.usage![0]!.parts).toHaveLength(1);
    expect(whole).toMatchObject({ usage: [{ inputTokens: 130, outputTokens: 7 }], tools: { toolCalls: 2 } });
    expect(totalBefore(file, SINCE)).toEqual({ input_tokens: 100, cached_input_tokens: 0, output_tokens: 5 });
  });

  test("is empty when nothing was written since, and the total before is empty when there was none, and unknown with no file", () => {
    expect(readRollout(rollout(...FIRST), SINCE)).toMatchObject({ usage: null, requests: [], tools: { toolCalls: 0, tools: {} } });
    expect(totalBefore(rollout(FIRST[0]!, totals("11:00:04", 30, 2)), SINCE)).toEqual({});
    expect(totalBefore(path.join(folder, "absent.jsonl"), SINCE)).toBeNull();
    expect(totalBefore(null, SINCE)).toBeNull();
  });

  test("ends at a given time: nothing written after it counts, for tokens, tool calls, model and effort", () => {
    const second = [at("11:00:00", "turn_context", { model: "m", effort: "high" }), call("11:00:02", "c2"), output("11:00:03", "c2"), totals("11:00:04", 130, 7), at("11:00:05", "event_msg", { type: "task_complete", turn_id: "t2" })];
    const third = [at("12:00:00", "turn_context", { model: "n", effort: "max" }), call("12:00:01", "c3"), totals("12:00:02", 190, 12)];
    const file = rollout(...FIRST, ...second, ...third);
    const UNTIL = "2026-12-01T11:00:05.000Z";
    const part = readRollout(file, SINCE, UNTIL);
    expect(part).toEqual(readRollout(rollout(...FIRST, ...second), SINCE));
    expect(part).toMatchObject({ model: "m", effort: "high", usage: [{ model: "m", inputTokens: 30, outputTokens: 2 }], tools: { toolCalls: 1 } });
    expect(readRollout(file, undefined, UNTIL)).toMatchObject({ model: "m", effort: "high", usage: [{ model: "m", inputTokens: 130, outputTokens: 7 }], tools: { toolCalls: 2 } });
    expect(readRollout(file, undefined, "2026-12-01T11:00:04.000Z").usage).toMatchObject([{ inputTokens: 130, outputTokens: 7 }]);
    expect(readRollout(file, "2026-12-01T12:00:00.000Z", UNTIL)).toMatchObject({ usage: null, requests: [], tools: { toolCalls: 0 } });
  });
});

describe("the pages of a thread with edited messages", () => {
  isolateCodexHome();
  const THREAD = "0198c0de-0000-7000-8000-000000000001";
  const PAGES = ["0198c0df-0000-7000-8000-000000000001", "0198c0e0-0000-7000-8000-000000000001"] as const;
  type Page = "first" | 0 | 1;
  const at = (time: string, type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: `2026-12-01T${time}Z`, type, payload });
  const counts = (input: number, output: number) => ({ input_tokens: input, cached_input_tokens: 0, output_tokens: output });
  const totals = (time: string, total: [number, number], last?: [number, number]) =>
    at(time, "event_msg", { type: "token_count", info: { total_token_usage: counts(...total), ...(last === undefined ? {} : { last_token_usage: counts(...last) }) } });
  const call = (time: string, call_id: string) => at(time, "response_item", { type: "function_call", call_id, name: "exec" });
  const model = (time: string, name = "m") => at(time, "turn_context", { model: name, effort: "low" });
  const opening = (time: string, base?: string) => at(time, "session_meta", { id: THREAD, model_provider: "openai", ...(base === undefined ? {} : { history_base: { thread_id: base, end_ordinal_exclusive: 3, end_byte_offset: 90 } }) });

  function write(page: Page, ...lines: string[]): string {
    const day = page === "first" ? "01" : "02";
    const file = path.join(process.env.CODEX_HOME!, "sessions", "2026", "12", day, `rollout-2026-12-${day}T10-00-00-${THREAD}${page === "first" ? "" : `_${PAGES[page]}`}.jsonl`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${lines.join("\n")}\n`);
    return file;
  }
  const writeFirst = () => write("first", opening("10:00:00"), model("10:00:00"), call("10:00:01", "c1"), totals("10:00:02", [100, 5], [100, 5]), call("10:00:03", "c2"), totals("10:00:04", [250, 12], [150, 7]));
  const writeSecond = () => write(0, opening("11:00:00", THREAD), model("11:00:00"), call("11:00:01", "c3"), totals("11:00:02", [300, 15], [50, 3]), totals("11:00:03", [300, 15], [50, 3]), totals("11:00:04", [360, 19], [60, 4]));
  const writeThird = () => write(1, opening("12:00:00", PAGES[0]), model("12:00:00", "n"), call("12:00:01", "c4"), totals("12:00:02", [400, 21], [40, 2]));
  const usageOf = (file: string, since?: string) => readRollout(file, since).usage?.map((usage) => [usage.model, usage.inputTokens, usage.outputTokens]);

  test("are read up to the one given, the dropped turn included, each request and call once", () => {
    const first = writeFirst();
    const second = writeSecond();
    expect(usageOf(second)).toEqual([["m", 360, 19]]);
    expect(readRollout(second)).toMatchObject({ model: "m", effort: "low", provider: "openai", tools: { toolCalls: 3 } });
    const third = writeThird();
    expect(usageOf(third)).toEqual([["m", 360, 19], ["n", 40, 2]]);
    expect(readRollout(third).tools?.toolCalls).toBe(4);
    expect(usageOf(second)).toEqual([["m", 360, 19]]);
    expect(usageOf(first)).toEqual([["m", 250, 12]]);
    expect(readRollout(first).tools?.toolCalls).toBe(2);
  });

  test("count only what was written since a time inside a page, before it or in an earlier one", () => {
    writeFirst();
    writeSecond();
    const third = writeThird();
    const partSince = (time: string) => [usageOf(third, `2026-12-01T${time}.000Z`), readRollout(third, `2026-12-01T${time}.000Z`).tools?.toolCalls];
    expect(partSince("12:00:03")).toEqual([undefined, 0]);
    expect(partSince("12:00:00")).toEqual([[["n", 40, 2]], 1]);
    expect(partSince("11:00:03")).toEqual([[["m", 60, 4], ["n", 40, 2]], 1]);
    expect(partSince("10:30:00")).toEqual([[["m", 110, 7], ["n", 40, 2]], 2]);
    expect(partSince("10:00:03")).toEqual([[["m", 260, 14], ["n", 40, 2]], 3]);
  });

  test("give the last total before a time from the page that holds it", () => {
    writeFirst();
    const second = writeSecond();
    expect(totalBefore(second, "2026-12-01T11:00:00.000Z")).toEqual(counts(250, 12));
    expect(totalBefore(second, "2026-12-01T11:00:03.000Z")).toEqual(counts(300, 15));
  });

  test("give no total before a time when the first page is gone and no later page holds one", () => {
    const second = writeSecond();
    expect(totalBefore(second, "2026-12-01T11:00:00.000Z")).toBeNull();
    expect(totalBefore(second, "2026-12-01T11:00:03.000Z")).toEqual(counts(300, 15));
  });

  test("add nothing for a total of an earlier page said again at a page's start", () => {
    writeFirst();
    const second = write(0, opening("11:00:00", THREAD), model("11:00:00"), totals("11:00:01", [250, 12], [150, 7]), totals("11:00:02", [300, 15], [50, 3]));
    expect(usageOf(second)).toEqual([["m", 300, 15]]);
    expect(usageOf(second, "2026-12-01T11:00:00.000Z")).toEqual([["m", 50, 3]]);
  });

  test("count each request once when the total went back to the edited turn, said again there or not", () => {
    writeFirst();
    const next = [totals("11:00:02", [130, 7], [30, 2]), totals("11:00:03", [170, 10], [40, 3])];
    for (const again of [[], [totals("11:00:01", [100, 5], [100, 5])]]) {
      expect(usageOf(write(0, opening("11:00:00", THREAD), model("11:00:00"), ...again, ...next))).toEqual([["m", 320, 17]]);
    }
  });

  test("keep the last known total as the base when the first new total names no last request", () => {
    writeFirst();
    expect(usageOf(write(0, opening("11:00:00", THREAD), model("11:00:00"), totals("11:00:02", [300, 15])))).toEqual([["m", 300, 15]]);
  });

  test("leave out one that is gone or unreadable, and count only the others' own use", async () => {
    const second = writeSecond();
    expect(usageOf(second)).toEqual([["m", 110, 7]]);
    const third = writeThird();
    expect(usageOf(third)).toEqual([["m", 110, 7], ["n", 40, 2]]);
    writeFirst();
    rmSync(second);
    await Bun.sleep(0);
    mkdirSync(second);
    expect(usageOf(third)).toEqual([["m", 250, 12], ["n", 40, 2]]);
    expect(totalBefore(third, "2026-12-01T12:00:00.000Z")).toEqual(counts(250, 12));
  });

  test("are not looked for from the first one: no listing is made, which would hide a page written before the code yields", () => {
    const first = writeFirst();
    expect(usageOf(first)).toEqual([["m", 250, 12]]);
    expect(totalBefore(first, "2026-12-01T10:00:03.000Z")).toEqual(counts(100, 5));
    const second = writeSecond();
    expect(rolloutOf(THREAD)).toBe(second);
  });

  test("are not looked for from a file outside a sessions folder", () => {
    writeFirst();
    const outside = path.join(folder, path.basename(writeSecond()));
    copyFileSync(writeSecond(), outside);
    expect(usageOf(outside)).toEqual([["m", 110, 7]]);
  });

  test("are watched as one file, the newest, for its own use", () => {
    writeFirst();
    writeSecond();
    expect(watchThread(THREAD)()).toMatchObject({ provider: "openai", cost: [{ model: "m", inputTokens: 110, outputTokens: 7 }] });
  });
});

describe("the times of a turn", () => {
  const mark = (time: string, type: string, turn_id: string) => JSON.stringify({ timestamp: `2026-12-01T${time}Z`, type: "event_msg", payload: { type, turn_id } });
  const TURNS = [mark("10:00:00", "task_started", "t1"), mark("10:05:00", "task_complete", "t1"), mark("10:10:00", "task_started", "t2")];

  test("are those of the turn that is named, else of the last one, with no end while it has none", () => {
    const file = rollout(...TURNS);
    expect(turnTimesOf(file, "t1")).toEqual({ startedAt: "2026-12-01T10:00:00.000Z", endedAt: "2026-12-01T10:05:00.000Z" });
    expect(turnTimesOf(file, "t2")).toEqual({ startedAt: "2026-12-01T10:10:00.000Z" });
    expect(turnTimesOf(file, undefined)).toEqual({ startedAt: "2026-12-01T10:10:00.000Z" });
    expect(turnTimesOf(rollout(...TURNS, mark("10:15:00", "task_complete", "t2")), undefined)).toEqual({ startedAt: "2026-12-01T10:10:00.000Z", endedAt: "2026-12-01T10:15:00.000Z" });
  });

  test("are unknown for a turn the rollout does not name, a start with no time, no turn and no file", () => {
    expect(turnTimesOf(rollout(...TURNS), "t3")).toBeNull();
    expect(turnTimesOf(rollout(JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: "t1" } })), "t1")).toBeNull();
    expect(turnTimesOf(rollout(turn({ model: "m" })), undefined)).toBeNull();
    expect(turnTimesOf(path.join(folder, "absent.jsonl"), "t1")).toBeNull();
    expect(turnTimesOf(undefined, "t1")).toBeNull();
  });
});

describe("watchThread", () => {
  isolateCodexHome();
  const THREAD = "0198c0de-0000-7000-8000-000000000001";
  const fileOn = (day: string) => path.join(process.env.CODEX_HOME!, "sessions", "2026", "12", day, `rollout-2026-12-26T10-00-00-${THREAD}.jsonl`);
  const write = (file: string, provider = "p") => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ type: "session_meta", payload: { id: THREAD, model_provider: provider } })}\n`);
  };
  /** A watch whose every look lists the sessions folder anew, as a listing is kept until the running code yields. */
  function watched() {
    const look = watchThread(THREAD);
    return async () => {
      await Bun.sleep(0);
      return look();
    };
  }

  test("gives nothing before the file is there, then its provider once, then unchanged until the next write", async () => {
    const look = watched();
    expect(await look()).toBeNull();
    write(fileOn("26"));
    expect(await look()).toEqual({ provider: "p", cost: null });
    expect(await look()).toBe("unchanged");
    expect(await look()).toBe("unchanged");
    write(fileOn("26"), "another");
    expect(await look()).toEqual({ provider: "another", cost: null });
  });

  const aside = () => path.join(folder, "aside.jsonl");
  test.each([
    ["moved away", (file: string) => renameSync(file, aside()), (file: string) => renameSync(aside(), file), true],
    ["replaced by a folder", (file: string) => (renameSync(file, aside()), mkdirSync(file)), (file: string) => (rmSync(file, { recursive: true }), renameSync(aside(), file)), true],
    ["made unreadable", (file: string) => chmodSync(file, 0o000), (file: string) => chmodSync(file, 0o600), process.platform !== "win32" && process.getuid?.() !== 0],
  ] as const)("tells a file that is %s from an unchanged one, and reads it when it is back", async (_how, lose, restore, runs) => {
    if (!runs) return;
    const file = fileOn("26");
    write(file);
    const look = watched();
    await look();
    lose(file);
    expect(await look()).toBeNull();
    expect(await look()).toBeNull();
    restore(file);
    expect(await look()).toBe("unchanged");
    write(file, "back");
    expect(await look()).toEqual({ provider: "back", cost: null });
  });

  test("takes a deleted file as gone", async () => {
    write(fileOn("26"));
    const look = watched();
    await look();
    rmSync(fileOn("26"));
    expect(await look()).toBeNull();
  });

  /** Puts a copy of `file`, its size and times the same, in its place, as a sync or backup program does; the first file goes aside. */
  function replaceByCopy(file: string): void {
    const { atime, mtime } = statSync(file);
    renameSync(file, aside());
    copyFileSync(aside(), file);
    utimesSync(file, atime, mtime);
    utimesSync(aside(), atime, mtime);
  }

  test("takes a file replaced by a copy as gone, whatever is written to the copy, and goes on with the first file once it is found again", async () => {
    const file = fileOn("26");
    write(file);
    const look = watched();
    await look();
    replaceByCopy(file);
    expect(await look()).toBeNull();
    write(file, "copy");
    expect(await look()).toBeNull();

    appendFileSync(aside(), `${turn({ model: "m" })}\n${tokens({ total_token_usage: total })}\n`);
    rmSync(file);
    mkdirSync(path.dirname(fileOn("27")), { recursive: true });
    renameSync(aside(), fileOn("27"));
    expect(await look()).toMatchObject({ provider: "p", cost: [{ model: "m", outputTokens: 90 }] });
  });

  test("goes on reading a file that is appended to", async () => {
    const file = fileOn("26");
    write(file);
    const look = watched();
    await look();
    appendFileSync(file, `${turn({ model: "m" })}\n${tokens({ total_token_usage: total })}\n`);
    expect(await look()).toMatchObject({ provider: "p", cost: [{ model: "m", outputTokens: 90 }] });
  });

  test("follows a file that moved", async () => {
    write(fileOn("26"));
    const look = watched();
    await look();
    mkdirSync(path.dirname(fileOn("27")), { recursive: true });
    renameSync(fileOn("26"), fileOn("27"));
    expect(await look()).toBe("unchanged");
    write(fileOn("27"), "another");
    expect(await look()).toEqual({ provider: "another", cost: null });
  });
});

describe("the open question cards of a turn", () => {
  const TURN = "turn-2";
  const at = (second: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, second)).toISOString();
  const line = (second: number, type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: at(second), type, payload });
  const started = (turn_id: string, second = 0) => line(second, "event_msg", { type: "task_started", turn_id });
  const ask = (second: number, call_id: string, count: number) =>
    line(second, "response_item", { type: "function_call", name: "request_user_input_async", call_id, arguments: JSON.stringify({ questions: Array.from({ length: count }, (_, i) => ({ title: `Question ${i}?`, options: ["Yes", "No"] })) }) });
  const output = (second: number, call_id: string, value: unknown = '{"accepted":true}') => line(second, "response_item", { type: "function_call_output", call_id, output: value });
  const message = (second: number, texts: string[], kinds?: string[]) =>
    line(second, "response_item", {
      type: "message",
      role: "user",
      content: texts.map((text) => ({ type: "input_text", text })),
      ...(kinds === undefined ? {} : { internal_chat_message_metadata_passthrough: { content_item_kinds: kinds } }),
    });
  const replyText = (call: string, ...indexes: number[]) =>
    `<send_user_message_question_reply>\n${JSON.stringify(indexes.map((index) => ({ answer: "Yes", question: `Question ${index}?`, questionItemId: JSON.stringify(["request_user_input_async", call, index]) })))}\n</send_user_message_question_reply>`;
  const reply = (second: number, call: string, ...indexes: number[]) => message(second, [replyText(call, ...indexes)], ["user.text"]);
  const hookPrompt = (second: number, text: string) => message(second, [`<hook_prompt hook_run_id="stop:0:hooks.json">${text}</hook_prompt>`], ["unknown"]);
  const cardsIn = (...lines: string[]) => openCardsOf(rollout(started(TURN), ...lines), TURN, false);
  const since = (second: number, holds = 0) => ({ waitingSince: Date.parse(at(second)), holds });
  const asked = [ask(1, "c1", 3), output(2, "c1")];

  test("hold an accepted card from its ask, and one with no output yet or a refusal not at all", () => {
    expect(cardsIn(...asked)).toEqual([since(1)]);
    expect(cardsIn(ask(1, "c1", 1))).toEqual([]);
    for (const refused of ["questions must not be empty", '{"accepted":false}', "", null, [{ type: "input_text", text: "no" }]]) expect(cardsIn(ask(1, "c1", 1), output(2, "c1", refused))).toEqual([]);
  });

  test("wait from the last reply while one question is open, each answer a message of its own, and close with the last", () => {
    expect(cardsIn(...asked, reply(10, "c1", 0))).toEqual([since(10)]);
    expect(cardsIn(...asked, reply(10, "c1", 0), reply(20, "c1", 2))).toEqual([since(20)]);
    expect(cardsIn(...asked, reply(10, "c1", 0), reply(20, "c1", 2), reply(30, "c1", 1))).toEqual([]);
    expect(cardsIn(...asked, reply(10, "c1", 0, 1, 2))).toEqual([]);
  });

  test("are read apart, each from its own replies, and a reply behind the editor's context counts", () => {
    expect(cardsIn(...asked, ask(5, "c2", 1), output(6, "c2"), reply(10, "c1", 0))).toEqual([since(10), since(5)]);
    expect(cardsIn(...asked, message(10, [`# Context from my IDE setup:\nfile.ts\n## My request for Codex:\n${replyText("c1", 0, 1, 2)}`]))).toEqual([]);
  });

  test("end when the user types instead, or sends a reply of a shape tmb does not know", () => {
    expect(cardsIn(...asked, message(10, ["Never mind"], ["user.text"]))).toEqual([]);
    expect(cardsIn(...asked, message(10, ["Never mind"]))).toEqual([]);
    expect(cardsIn(...asked, message(10, ["<send_user_message_question_reply>{</send_user_message_question_reply>"]))).toEqual([]);
    expect(cardsIn(...asked, message(10, ['<send_user_message_question_reply>[{"questionItemId":"c1"}]</send_user_message_question_reply>']))).toEqual([]);
    expect(cardsIn(...asked, message(10, ["Never mind"]), ask(11, "c2", 1), output(12, "c2"))).toEqual([since(11)]);
  });

  test("stay open past what Codex itself writes as a user message", () => {
    expect(cardsIn(...asked, message(10, ["<environment_context></environment_context>"], ["environments.environment_context"]))).toEqual([since(1)]);
  });

  test("count the holds of tmb after the ask, and no other hook's prompt", () => {
    const hold = (second: number) => hookPrompt(second, holdReason(ASK_WAIT_MS));
    expect(cardsIn(hold(0), ...asked, hold(3), hookPrompt(4, "Run the tests first."), hold(5))).toEqual([since(1, 2)]);
  });

  test("are none for a turn a hook held whose prompt the rollout does not show", () => {
    expect(openCardsOf(rollout(started(TURN), ...asked), TURN, true)).toEqual([]);
    expect(openCardsOf(rollout(started(TURN), ...asked, hookPrompt(3, holdReason(1))), TURN, true)).toEqual([since(1, 1)]);
  });

  test("leave out a card of an earlier turn", () => {
    expect(openCardsOf(rollout(started("turn-1"), ...asked, started(TURN, 5)), TURN, false)).toEqual([]);
  });

  test("are none with no file, no turn, an unknown turn or lines of another shape", () => {
    const file = rollout(started(TURN), ...asked);
    expect(openCardsOf(undefined, TURN, false)).toEqual([]);
    expect(openCardsOf(path.join(folder, "none.jsonl"), TURN, false)).toEqual([]);
    expect(openCardsOf(file, undefined, false)).toEqual([]);
    expect(openCardsOf(file, "turn-9", false)).toEqual([]);
    const call = (fields: Record<string, unknown>) => line(1, "response_item", { type: "function_call", name: "request_user_input_async", call_id: "c1", ...fields });
    for (const other of [call({ arguments: "{" }), call({ arguments: '{"questions":"one"}' }), call({ arguments: '{"questions":[]}' }), call({ call_id: 7 }), "not json", "null"]) expect(cardsIn(other, output(2, "c1"))).toEqual([]);
    expect(cardsIn(...asked, line(3, "response_item", { type: "message", role: "user", content: 7 }))).toEqual([]);
  });
});

describe("the model requests of a rollout", () => {
  isolateCodexHome();
  const RUN = "0198c0de-0000-7000-8000-000000000011";
  const CHILD = "0198c0de-0000-7000-8000-000000000012";
  const GRANDCHILD = "0198c0de-0000-7000-8000-000000000013";
  const OTHER = "0198c0de-0000-7000-8000-000000000014";
  type Counts = [input: number, output: number];
  const counts = ([input, output]: Counts) => ({ input_tokens: input, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: output });
  const at = (time: string, type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: `2026-12-01T${time}Z`, type, payload });
  const model = at("10:00:00", "turn_context", { model: "m" });
  const meta = (id: string, more: Record<string, unknown> = {}) => at("10:00:00", "session_meta", { id, session_id: RUN, ...more });
  const startedBy = (parent: string | null) => ({ source: { subagent: parent === null ? "review" : { thread_spawn: { parent_thread_id: parent, depth: 1 } } } });
  const counted = (time: string, total: Counts, last?: Counts) =>
    at(time, "event_msg", { type: "token_count", info: { total_token_usage: counts(total), ...(last === undefined ? {} : { last_token_usage: counts(last) }) } });
  const recorded = (time: string, thread: string, response: string, usage: Counts) => at(time, "token_usage_record", { thread_id: thread, response_id: response, usage: counts(usage) });
  const shown = (file: string, since?: string) => readRollout(file, since).requests.map(({ id, isTotal, request }) => [id, request.inputTokens, request.outputTokens, ...(isTotal ? ["total"] : [])]);
  const mark = (thread: string, [input, output]: Counts) => `${thread}/${input}-0-${output}-0`;

  function write(thread: string, ...lines: string[]): string {
    const file = path.join(process.env.CODEX_HOME!, "sessions", "2026", "12", "01", `rollout-2026-12-01T10-00-00-${thread}.jsonl`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${lines.join("\n")}\n`);
    return file;
  }

  test("go by the response id Codex records before a token_count of the same tokens, else by the thread and its total", () => {
    const file = write(RUN, meta(RUN), model, recorded("10:00:01", RUN, "resp_1", [10, 1]), counted("10:00:01", [10, 1], [10, 1]), counted("10:00:02", [30, 3], [20, 2]), recorded("10:00:03", RUN, "resp_3", [9, 9]), counted("10:00:03", [35, 4], [5, 1]));
    expect(shown(file)).toEqual([["resp_1", 10, 1], [mark(RUN, [30, 3]), 20, 2], [mark(RUN, [35, 4]), 5, 1]]);
    expect(shown(file)).toEqual(shown(file));
    expect(shown(file, "2026-12-01T10:00:02.000Z")).toEqual(shown(file).slice(1));
  });

  test("hold what the total grew by beyond the last request, or with none to tell, as a total, and add up to the usage", () => {
    const file = write(RUN, meta(RUN), model, counted("10:00:01", [100, 10], [40, 4]), counted("10:00:02", [110, 11], [50, 5]), counted("10:00:03", [130, 13]), counted("10:00:04", [130, 13], [20, 2]));
    expect(shown(file)).toEqual([
      [mark(RUN, [100, 10]), 40, 4],
      [`${mark(RUN, [100, 10])}/total`, 60, 6, "total"],
      [`${mark(RUN, [110, 11])}/total`, 10, 1, "total"],
      [`${mark(RUN, [130, 13])}/total`, 20, 2, "total"],
    ]);
    const { usage, requests } = readRollout(file);
    expect(usage).toMatchObject([{ inputTokens: 130, outputTokens: 13 }]);
    expect(usageOf(requests)).toEqual(usage);
  });

  test("leave out the copy that opens a fork's rollout, whether it holds the first thread's metadata and turn_context or not", () => {
    write(RUN, meta(RUN), model, counted("10:00:01", [10, 1], [10, 1]), counted("10:00:02", [30, 3], [20, 2]));
    const copy = [counted("11:00:00", [10, 1], [10, 1]), counted("11:00:00", [30, 3], [20, 2])];
    const own = [at("11:00:01", "event_msg", { type: "thread_settings_applied", thread_id: CHILD }), at("11:00:01", "turn_context", { model: "m" }), counted("11:00:02", [35, 4], [5, 1])];
    for (const copiedMeta of [[], [meta(RUN)], [model], [meta(RUN), model]]) {
      const fork = write(CHILD, meta(CHILD, { forked_from_id: RUN }), ...copiedMeta, ...copy, ...own);
      expect(shown(fork)).toEqual([[mark(CHILD, [35, 4]), 5, 1]]);
      // The copy's lines have the fork's time, so a time alone does not tell them.
      expect(shown(fork, "2026-12-01T10:30:00.000Z")).toEqual([[mark(CHILD, [35, 4]), 5, 1]]);
      expect(readRollout(fork).usage).toMatchObject([{ inputTokens: 5, outputTokens: 1 }]);
    }
  });

  test("that no line tells from the copy are told by the first thread's rollout, and without it say that they may be copies", () => {
    const first = write(RUN, meta(RUN), model, counted("10:00:01", [10, 1], [10, 1]));
    const fork = write(CHILD, meta(CHILD, { forked_from_id: RUN }), model, counted("11:00:00", [10, 1], [10, 1]), counted("11:00:02", [35, 4], [25, 3]));
    expect(shown(fork)).toEqual([[mark(RUN, [35, 4]), 25, 3]]);
    rmSync(first);
    expect(readRollout(fork).requests.map(({ id, mayBeCopy }) => [id, mayBeCopy])).toEqual([[mark(RUN, [10, 1]), true], [mark(RUN, [35, 4]), true]]);
  });

  test("of a fork that builds on its parent's page are all its own", () => {
    const fork = write(CHILD, meta(CHILD, { forked_from_id: RUN, history_base: { thread_id: RUN } }), model, counted("11:00:02", [35, 4], [5, 1]), at("11:00:03", "event_msg", { type: "thread_settings_applied", thread_id: CHILD }));
    expect(shown(fork)).toEqual([[mark(CHILD, [35, 4]), 5, 1]]);
  });

  test("are told apart when a thread that went back reaches a total again, from its start and from later on", () => {
    write(RUN, meta(RUN), model, counted("10:00:01", [10, 1], [10, 1]), counted("10:00:02", [30, 3], [20, 2]));
    const file = write(`${RUN}_0198c0df-0000-7000-8000-000000000011`, at("11:00:00", "session_meta", { id: RUN, history_base: { thread_id: RUN } }), counted("11:00:01", [15, 2], [5, 1]), counted("11:00:02", [30, 3], [15, 1]));
    const all = shown(file).map(([id]) => id);
    expect(new Set(all).size).toBe(4);
    expect(shown(file, "2026-12-01T11:00:00.000Z").map(([id]) => id)).toEqual(all.slice(2));
  });

  test("of a run hold those of the threads started inside it, at two levels, and say which thread names no starter", () => {
    const run = write(RUN, meta(RUN), model, counted("10:00:01", [1, 1], [1, 1]));
    write(CHILD, meta(CHILD, startedBy(RUN)), model, counted("10:01:00", [20, 1], [20, 1]));
    write(GRANDCHILD, meta(GRANDCHILD, startedBy(CHILD)), model, counted("10:02:00", [300, 1], [300, 1]));
    write(OTHER, meta(OTHER, startedBy(null)), model, counted("10:02:00", [4_000, 1], [4_000, 1]));
    write("0198c0de-0000-7000-8000-000000000015", meta("0198c0de-0000-7000-8000-000000000015", { ...startedBy(null), session_id: "another" }), model);
    const { cost, requests, missingRequests } = sessionReadingOf(run, undefined, true);
    expect(requests!.map(({ agentId, request }) => [agentId, request.inputTokens])).toEqual([[undefined, 1], [CHILD, 20], [GRANDCHILD, 300]]);
    expect(missingRequests).toEqual([{ agentId: OTHER, cause: "starter_unknown" }]);
    expect(cost).toMatchObject([{ inputTokens: 1 }]);
    expect(sessionReadingOf(run, "2026-12-01T10:02:00.000Z", true).requests!.map(({ agentId }) => agentId)).toEqual([GRANDCHILD]);
    expect(sessionReadingOf(run).requests).toHaveLength(1);
  });
});
