// The reader of a Codex rollout: model, effort, token total and tool calls, from fixture files in a temp folder.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readRollout, totalBefore, watchThread } from "../../../../src/adapters/codex/rollout.ts";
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
    expect(readRollout(file)).toEqual({ model: "gpt-5-codex", effort: "high", providerId: null, provider: null, billing: null, usage: [{ model: "gpt-5-codex", inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0, firstUsedAt: "2026-12-01T00:00:01.000Z", lastUsedAt: "2026-12-01T00:00:01.000Z", parts: unknownRange({ inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0 }) }], tools: { toolCalls: 0, tools: {} } });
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
    expect(readRollout(rollout(tokens({ total_token_usage: total })))).toEqual({ model: null, effort: null, providerId: null, provider: null, billing: null, usage: null, tools: { toolCalls: 0, tools: {} } });
  });

  test("a rollout with a model and no token_count gives the model with no usage", () => {
    expect(readRollout(rollout(turn({ model: "m", effort: "low" })))).toEqual({ model: "m", effort: "low", providerId: null, provider: null, billing: null, usage: null, tools: { toolCalls: 0, tools: {} } });
  });

  test("a bad line and unknown fields are skipped without an error", () => {
    const file = rollout("not json", "[1]", JSON.stringify({ type: "turn_context" }), turn({ model: "m", extra: { a: 1 } }), tokens({ total_token_usage: { input_tokens: "x" } }));
    expect(readRollout(file)).toEqual({ model: "m", effort: null, providerId: null, provider: null, billing: null, usage: null, tools: { toolCalls: 0, tools: {} } });
  });

  test("a missing file, a null path and an undefined path give nothing", () => {
    const nothing = { model: null, effort: null, providerId: null, provider: null, billing: null, usage: null, tools: null };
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
    expect(readRollout(rollout(...FIRST), SINCE)).toMatchObject({ usage: null, tools: { toolCalls: 0, tools: {} } });
    expect(totalBefore(rollout(FIRST[0]!, totals("11:00:04", 30, 2)), SINCE)).toEqual({});
    expect(totalBefore(path.join(folder, "absent.jsonl"), SINCE)).toBeNull();
    expect(totalBefore(null, SINCE)).toBeNull();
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
