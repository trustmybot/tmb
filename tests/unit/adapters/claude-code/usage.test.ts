// A Claude Code subagent's cost from its transcript (trustmybot/tmb#133): each message counted
// once by its id, the last line of a message winning, summed per model.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { firstPromptOfTranscript, subagentTranscriptFile, toolsOfTranscript, usageOfTranscript, usageOfTranscriptFile } from "../../../../src/adapters/claude-code/usage.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const line = (id: string, model: string, input: number, output: number, cacheRead = 0, cacheWrite = 0) =>
  JSON.stringify({
    type: "assistant",
    message: { id, model, usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite } },
  });

describe("usageOfTranscript", () => {
  test("counts a message that spans several lines once, by its last line, and splits by model", () => {
    const text = [
      JSON.stringify({ type: "user", message: { role: "user", content: "go" } }),
      line("m1", "claude-opus-5-5", 10, 1, 100, 5),
      line("m1", "claude-opus-5-5", 10, 20, 100, 5),
      line("m2", "claude-opus-5-5", 3, 4),
      line("m3", "claude-haiku-5-5", 7, 8),
      "not json",
      "",
    ].join("\n");
    expect(usageOfTranscript(text)).toEqual([
      { model: "claude-haiku-5-5", inputTokens: 7, outputTokens: 8, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { model: "claude-opus-5-5", inputTokens: 13, outputTokens: 24, cacheReadTokens: 100, cacheWriteTokens: 5 },
    ]);
  });

  test("gives no cost for a transcript with no usage, or a file that cannot be read", () => {
    expect(usageOfTranscript(JSON.stringify({ type: "user", message: { content: "hi" } }))).toBeNull();
    expect(usageOfTranscript("")).toBeNull();
    expect(usageOfTranscriptFile(undefined)).toBeNull();
    expect(usageOfTranscriptFile("/no/such/transcript.jsonl")).toBeNull();
  });

  test("reads the file the stop hook names", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-usage-"));
    try {
      const file = path.join(dir, "agent.jsonl");
      writeFileSync(file, `${line("m1", "claude-sonnet-5-5", 1, 2)}\n`);
      expect(usageOfTranscriptFile(file)).toEqual([{ model: "claude-sonnet-5-5", inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("firstPromptOfTranscript", () => {
  const user = (content: unknown) => JSON.stringify({ type: "user", message: { role: "user", content } });

  test("gives the first user message's text, as a string or as its text parts joined", () => {
    const assistant = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "no" }] } });
    expect(firstPromptOfTranscript([assistant, user("task_id=A"), user("task_id=B")].join("\n"))).toBe("task_id=A");
    const parts = [{ type: "text", text: "Carry out" }, { type: "image", source: {} }, { type: "text", text: "task_id=A" }];
    expect(firstPromptOfTranscript(["not json", user(parts)].join("\n"))).toBe("Carry out\ntask_id=A");
  });

  test("gives no prompt for a transcript with no user text, or a file that cannot be read", () => {
    expect(firstPromptOfTranscript("")).toBeNull();
    expect(firstPromptOfTranscript(user([{ type: "tool_result", tool_use_id: "t", content: "x" }]))).toBeNull();
    expect(subagentTranscriptFile(undefined).prompt).toBeNull();
    expect(subagentTranscriptFile("/no/such/transcript.jsonl").prompt).toBeNull();
  });

  test("reads the file the stop hook names", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-prompt-"));
    try {
      const file = path.join(dir, "agent.jsonl");
      writeFileSync(file, `${user("task_id=A")}\n`);
      expect(subagentTranscriptFile(file).prompt).toBe("task_id=A");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("subagentTranscriptFile", () => {
  const user = (content: unknown) => JSON.stringify({ type: "user", message: { role: "user", content } });
  const toolCall = JSON.stringify({ type: "assistant", message: { id: "m1", model: "claude-opus-5-5", content: [{ type: "tool_use", id: "t1", name: "Read" }], usage: { input_tokens: 5, output_tokens: 6 } } });
  const toolResult = user([{ type: "tool_result", tool_use_id: "t1", content: "abcd" }]);

  test("gives the same usage, tool calls and first prompt as the text functions give for the file's text", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-stop-"));
    try {
      const text = [user("task_id=A"), toolCall, toolResult, "not json", ""].join("\n");
      const file = path.join(dir, "agent.jsonl");
      writeFileSync(file, text);
      expect(subagentTranscriptFile(file)).toEqual({ usage: usageOfTranscript(text), tools: toolsOfTranscript(text), prompt: firstPromptOfTranscript(text) });
      expect(subagentTranscriptFile(file)).toEqual({
        usage: [{ model: "claude-opus-5-5", inputTokens: 5, outputTokens: 6, cacheReadTokens: 0, cacheWriteTokens: 0 }],
        tools: { toolCalls: 1, tools: { Read: { calls: 1, resultChars: 4 } } },
        prompt: "task_id=A",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("gives none of them for no file, a missing file or an empty one", () => {
    const none = { usage: null, tools: null, prompt: null };
    expect(subagentTranscriptFile(undefined)).toEqual(none);
    expect(subagentTranscriptFile("/no/such/transcript.jsonl")).toEqual(none);
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-stop-"));
    try {
      const file = path.join(dir, "empty.jsonl");
      writeFileSync(file, "");
      expect(subagentTranscriptFile(file)).toEqual(none);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("message evidence supplies per-model time bounds and excludes synthetic usage", () => {
  const at = (timestamp: string, id: string, model: string, output: number) =>
    JSON.stringify({ type: "assistant", timestamp, message: { id, model, usage: { input_tokens: 2, output_tokens: output } } });
  const usage = usageOfTranscript([
    at("2026-01-01T00:00:00Z", "1", "new/model", 1),
    at("2026-01-02T00:00:00Z", "1", "new/model", 3),
    at("2026-01-03T00:00:00Z", "2", "<synthetic>", 100),
    at("2026-01-04T00:00:00Z", "3", "other", 4),
    "broken",
  ].join("\n"));
  expect(usage).toEqual([
    { model: "new/model", inputTokens: 2, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: "2026-01-01T00:00:00.000Z", lastUsedAt: "2026-01-02T00:00:00.000Z" },
    { model: "other", inputTokens: 2, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: "2026-01-04T00:00:00.000Z", lastUsedAt: "2026-01-04T00:00:00.000Z" },
  ]);
});
