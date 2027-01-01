// The reader of an agy transcript: the tokens per model of its model responses and its tool calls, from invented lines with the
// shape of real agy 1.6.1 transcripts.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runRequestsOf } from "../../../../src/adapters/antigravity/conversations.ts";
import { usageOf } from "../../../../src/adapters/common/index.ts";
import { effortOfUsage, plainPair, readTranscript, toolsOfTranscript, usageOfTranscript } from "../../../../src/adapters/antigravity/transcript.ts";

setDefaultTimeout(30_000);

const response = (step: number | undefined, fields: Record<string, unknown> = {}) =>
  JSON.stringify({ step_index: step, model: "m", input_tokens: 10, cache_read_tokens: 4, output_tokens: 2, ...fields });
const usage = (model: string, inputTokens: number, cacheReadTokens: number, outputTokens: number) => ({ model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 });

/** One part of usage first used `at`, of prompts up to 200,000 tokens unless `over` says otherwise. */
const part = (at: string, inputTokens: number, cacheReadTokens: number, outputTokens: number, over = {}) => ({ firstUsedAt: at, tier: null, region: null, promptOver: null, promptUpTo: 200_000, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0, ...over });

describe("effortOfUsage", () => {
  test("is the level that ends the name of the model with the most output tokens", () => {
    expect(effortOfUsage([usage("gemini-4-neon-high", 900, 0, 1), usage("gemini-4-neon-low", 1, 0, 2)])).toBe("low");
  });

  test("is each level agy lists, xhigh apart from high", () => {
    for (const level of ["low", "medium", "high", "xhigh"]) expect(effortOfUsage([usage(`gemini-4-neon-${level}`, 1, 0, 1)])).toBe(level);
  });

  test("is none when that name ends in no known level", () => {
    for (const model of ["gemini-4-neon", "gemini-4-high-neon", "gemini-4-neon-turbo", "gemini-4-neon-minimal", "gemini-pro-orchestrator", "low"]) expect(effortOfUsage([usage(model, 1, 0, 9), usage("x-high", 1, 0, 1)])).toBeNull();
    expect(effortOfUsage([])).toBeNull();
  });
});

describe("plainPair", () => {
  test("drops the effort beside an id that ends in one, whatever effort it is", () => {
    for (const effort of ["medium", "high"]) expect(plainPair({ model: "gemini-4-neon-medium", effort })).toEqual({ model: "gemini-4-neon-medium" });
  });

  test("keeps the pair of an id with no effort at its end, an alias, an unknown model or a local server", () => {
    for (const model of ["gemini-pro-orchestrator", "pro", "own-model-medium"]) expect(plainPair({ model, effort: "medium" })).toEqual({ model, effort: "medium" });
    const local = { model: "gemini-4-neon-medium", effort: "medium", server: "http://127.0.0.1:11434" };
    expect(plainPair(local)).toEqual(local);
  });
});

describe("usageOfTranscript", () => {
  test("sums each model's responses with nothing taken off the input, sorted by name, with first and last times", () => {
    const text = [
      response(1, { model: "z", created_at: "2026-12-01T00:00:09Z" }),
      response(2, { model: "a", input_tokens: 3, cache_read_tokens: 900, created_at: "2026-12-01T00:00:05Z" }),
      response(3, { model: "z", created_at: "2026-12-01T00:00:02Z" }),
    ].join("\n");
    expect(usageOfTranscript(text)).toEqual([
      { ...usage("a", 3, 900, 2), firstUsedAt: "2026-12-01T00:00:05.000Z", lastUsedAt: "2026-12-01T00:00:05.000Z", parts: [part("2026-12-01T00:00:05.000Z", 3, 900, 2)] },
      { ...usage("z", 20, 8, 4), firstUsedAt: "2026-12-01T00:00:02.000Z", lastUsedAt: "2026-12-01T00:00:09.000Z", parts: [part("2026-12-01T00:00:02.000Z", 20, 8, 4)] },
    ]);
  });

  test("splits a model's tokens by day and by whether input and cached input together pass 200,000", () => {
    const text = [
      response(1, { input_tokens: 50_000, cache_read_tokens: 150_000, created_at: "2026-12-01T10:00:00Z" }),
      response(2, { input_tokens: 50_001, cache_read_tokens: 150_000, created_at: "2026-12-01T11:00:00Z" }),
      response(3, { created_at: "2026-12-02T00:00:00Z" }),
    ].join("\n");
    expect(usageOfTranscript(text)).toEqual([
      {
        ...usage("m", 100_011, 300_004, 6), firstUsedAt: "2026-12-01T10:00:00.000Z", lastUsedAt: "2026-12-02T00:00:00.000Z",
        parts: [
          part("2026-12-01T10:00:00.000Z", 50_000, 150_000, 2),
          part("2026-12-01T11:00:00.000Z", 50_001, 150_000, 2, { promptOver: 200_000, promptUpTo: null }),
          part("2026-12-02T00:00:00.000Z", 10, 4, 2),
        ],
      },
    ]);
  });

  test("one response with tokens and no time leaves its model with no parts, and another model with its own", () => {
    const text = [response(1), response(2, { created_at: "2026-12-01T10:00:00Z" }), response(3, { model: "n", created_at: "2026-12-01T10:00:00Z" })].join("\n");
    expect(usageOfTranscript(text)!.map(({ model, parts }) => [model, parts?.length])).toEqual([["m", undefined], ["n", 1]]);
  });

  test("a step written again replaces the earlier line, and lines with no step each count", () => {
    expect(usageOfTranscript([response(1), response(1, { output_tokens: 7 })].join("\n"))).toEqual([usage("m", 10, 4, 7)]);
    expect(usageOfTranscript([response(undefined), response(undefined)].join("\n"))).toEqual([usage("m", 20, 8, 4)]);
  });

  test("a repeated step that is no model response does not remove the counted one", () => {
    expect(usageOfTranscript([response(1), JSON.stringify({ step_index: 1, content: "x" })].join("\n"))).toEqual([usage("m", 10, 4, 2)]);
  });

  test("a line counts on one good number, and a bad one beside it counts as 0", () => {
    expect(usageOfTranscript(response(1, { input_tokens: -1, cache_read_tokens: "4", output_tokens: 0 }))).toEqual([usage("m", 0, 0, 0)]);
  });

  test("an invalid created_at gives no times", () => {
    expect(usageOfTranscript(response(1, { created_at: "soon" }))).toEqual([usage("m", 10, 4, 2)]);
  });

  test("lines that are no JSON object, name no model or hold no valid count are skipped, and none counted gives null", () => {
    const skipped = ["", "not json", "[1]", "null", '{"partial"', response(1, { model: " " }), response(2, { model: 5 }), JSON.stringify({ step_index: 3, model: "m" }), response(4, { input_tokens: -1, cache_read_tokens: null, output_tokens: "2" })];
    expect(usageOfTranscript(skipped.join("\n"))).toBeNull();
    expect(usageOfTranscript([...skipped, response(5)].join("\r\n"))).toEqual([usage("m", 10, 4, 2)]);
  });
});

describe("toolsOfTranscript", () => {
  const calling = (step: number, ...calls: unknown[]) => response(step, { type: "PLANNER_RESPONSE", tool_calls: calls });
  const result = (step: number, content: string) => JSON.stringify({ step_index: step, type: "GENERIC", content });
  const tool = (name: string, args: Record<string, unknown> = {}) => ({ name, args });
  const lines = (...all: string[]) => toolsOfTranscript(all.join("\n"));

  test("counts each call under its tool's name, with the result steps after a response answering its calls in order", () => {
    expect(lines(calling(1, tool("read_file"), tool("run_command")), result(2, "four"), result(3, "ok"), calling(4, tool("read_file")), result(5, "x"))).toEqual({
      toolCalls: 3,
      tools: { read_file: { calls: 2, resultChars: 5 }, run_command: { calls: 1, resultChars: 2 } },
    });
  });

  test("a tool server's tool goes by its server and name; a call that names neither by agy's own tool", () => {
    expect(lines(calling(1, tool("call_mcp_tool", { ServerName: "tmb", ToolName: "issue_get", Arguments: {} }), tool("call_mcp_tool")))).toEqual({
      toolCalls: 2,
      tools: { mcp__tmb__issue_get: { calls: 1, resultChars: 0 }, call_mcp_tool: { calls: 1, resultChars: 0 } },
    });
  });

  test("a step written twice counts once, and a result left over from an unanswered response answers no later call", () => {
    expect(lines(calling(1, tool("a")), calling(1, tool("a")), result(2, "ok"), result(2, "okay"))).toEqual({ toolCalls: 1, tools: { a: { calls: 1, resultChars: 4 } } });
    expect(lines(calling(1, tool("a")), calling(2, tool("b")), result(3, "ok"), result(4, "more"))).toEqual({ toolCalls: 2, tools: { a: { calls: 1, resultChars: 0 }, b: { calls: 1, resultChars: 2 } } });
  });

  test("a transcript with no call counts 0, and one with no line tmb can read gives null", () => {
    expect(lines(response(1), "not json")).toEqual({ toolCalls: 0, tools: {} });
    expect(lines(calling(1, null, {}, { name: " " }))).toEqual({ toolCalls: 0, tools: {} });
    for (const text of ["", "not json", "[1]"]) expect(toolsOfTranscript(text)).toBeNull();
  });
});

describe("readTranscript", () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "tmb-agy-transcript-"));
  });
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  test("reads the file at the path", () => {
    const file = path.join(folder, "transcript.jsonl");
    writeFileSync(file, `${response(1)}\n`);
    expect(readTranscript(file)).toEqual({ usage: [usage("m", 10, 4, 2)], requests: [expect.objectContaining({ id: `${file}/step 1`.slice(folder.length + 1), model: "m" })], started: [], effort: null, tools: { toolCalls: 0, tools: {} } });
  });

  test("a missing path, a missing or empty file and a folder give null", () => {
    const empty = path.join(folder, "empty.jsonl");
    writeFileSync(empty, "");
    for (const file of [undefined, path.join(folder, "absent.jsonl"), empty, folder]) expect(readTranscript(file)).toEqual({ usage: null, requests: [], started: [], effort: null, tools: null });
  });
});

describe("the model requests of a conversation", () => {
  let brain: string;
  beforeEach(() => {
    brain = mkdtempSync(path.join(tmpdir(), "tmb-agy-brain-"));
  });
  afterEach(() => {
    rmSync(brain, { recursive: true, force: true });
  });

  function conversation(id: string, ...lines: string[]): string {
    const file = path.join(brain, id, ".system_generated", "logs", "transcript_full.jsonl");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, lines.join("\n"));
    return file;
  }
  /** The two steps of a start: the response that calls for it, with `tokens` of input, and the result. */
  const starts = (step: number, result: string, tokens = 1) => [
    response(step, { response_id: `r${step}-${result.length}-${tokens}`, input_tokens: tokens, tool_calls: [{ name: "invoke_subagent", args: { TypeName: "worker", Prompt: "go" } }] }),
    JSON.stringify({ step_index: step + 1, type: "GENERIC", content: result }),
  ];
  const created = (id: string) => `Created the following subagent:\n${JSON.stringify({ conversationId: id })}\nIt will send a message.`;
  const runOf = (file: string) => runRequestsOf(file, readTranscript(file));

  test("go by the response's own id, which a copy keeps, else by the conversation and the step, and add up to the usage", () => {
    const file = conversation("c1", response(1, { response_id: "r1" }), response(1, { response_id: "r1", output_tokens: 9 }), response(2));
    const { usage: used, requests } = readTranscript(file);
    expect(requests.map(({ id }) => id)).toEqual(["r1", "c1/step 2"]);
    expect(usageOf(requests)).toEqual(used);
    expect(readTranscript(file).requests).toEqual(requests);
    const copy = path.join(path.dirname(conversation("c2")), "transcript_full.jsonl");
    copyFileSync(file, copy);
    expect(readTranscript(copy).requests[0]).toEqual(requests[0]!);
  });

  test("of a run hold those of the agents started inside it, at two levels, each under its agent", () => {
    conversation("child", ...starts(1, created("grandchild"), 20));
    conversation("grandchild", response(1, { response_id: "deep", input_tokens: 300 }));
    conversation("other", response(1, { response_id: "other" }));
    const { requests, missingRequests } = runOf(conversation("run", ...starts(1, created("child"), 4_000)));
    expect(requests!.map(({ agentId, request }) => [agentId, request.inputTokens])).toEqual([[undefined, 4_000], ["child", 20], ["grandchild", 300]]);
    expect(missingRequests).toBeUndefined();
  });

  test("of a run say what is missing for a start that names no conversation, or one whose transcript is gone", () => {
    const { requests, missingRequests } = runOf(conversation("run", ...starts(1, created("gone")), ...starts(3, "no such agent")));
    expect(requests).toHaveLength(2);
    expect(missingRequests).toEqual([{ agentId: "gone", cause: "unreadable" }, { agentId: null, cause: "unreadable" }]);
  });
});
