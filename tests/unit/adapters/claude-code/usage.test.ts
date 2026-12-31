// A Claude Code subagent's cost from its transcript (trustmybot/tmb#133): each message counted
// once by its id, the last line of a message winning, summed per model.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { usageOf, withStartedAgents } from "../../../../src/adapters/common/index.ts";
import { startedAgentsOf } from "../../../../src/adapters/claude-code/subagents.ts";
import { effortOfTranscript, firstPromptOfTranscript, requestsOfTranscriptFile, routeOfTranscript, routeOfTranscriptFile, sessionTranscriptFile, subagentTranscriptFile, toolsOfTranscript, usageOfTranscript, usageOfTranscriptFile } from "../../../../src/adapters/claude-code/usage.ts";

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

describe("the parts of a transcript's usage", () => {
  const DAY = "2026-12-21T10:00:00.000Z";
  /** A message's line at `at`: 10 input and 1 output tokens, with what `usage` adds. */
  const message = (id: string, at: string | undefined, usage: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: "assistant",
      ...(at === undefined ? {} : { timestamp: at }),
      message: { id, model: "m", usage: { input_tokens: 10, output_tokens: 1, service_tier: "standard", speed: "standard", inference_geo: "global", ...usage } },
    });
  const read = (...lines: string[]) => usageOfTranscript(lines.join("\n"))![0]!;
  const base = { tier: "standard", region: null, promptOver: null, promptUpTo: 100_000, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };

  test("are one per UTC day, tier, region and prompt range, each with its lifetimes, and add up to the totals", () => {
    const usage = read(
      message("late", "2026-12-22T00:00:00Z"),
      message("a", DAY, { cache_creation_input_tokens: 30, cache_creation: { ephemeral_5m_input_tokens: 30, ephemeral_1h_input_tokens: 0 } }),
      message("b", "2026-12-21T23:59:59Z", { cache_creation_input_tokens: 50, cache_creation: { ephemeral_5m_input_tokens: 5, ephemeral_1h_input_tokens: 45 } }),
      message("fast", "2026-12-21T11:00:00Z", { speed: "fast" }),
      message("us", "2026-12-21T12:00:00Z", { inference_geo: "us" }),
      message("mid", "2026-12-21T13:00:00Z", { cache_read_input_tokens: 99_991 }),
      message("big", "2026-12-21T14:00:00Z", { input_tokens: 1, cache_read_input_tokens: 200_000 }),
    );
    expect(usage.parts).toEqual([
      { ...base, firstUsedAt: DAY, inputTokens: 20, outputTokens: 2, cacheWriteTokens: 80, cacheWrites: { "5m": 35, "1h": 45 } },
      { ...base, firstUsedAt: "2026-12-21T11:00:00.000Z", tier: "fast", inputTokens: 10 },
      { ...base, firstUsedAt: "2026-12-21T12:00:00.000Z", region: "us", inputTokens: 10 },
      { ...base, firstUsedAt: "2026-12-21T13:00:00.000Z", promptOver: 100_000, promptUpTo: 200_000, inputTokens: 10, cacheReadTokens: 99_991 },
      { ...base, firstUsedAt: "2026-12-21T14:00:00.000Z", promptOver: 200_000, promptUpTo: null, inputTokens: 1, cacheReadTokens: 200_000 },
      { ...base, firstUsedAt: "2026-12-22T00:00:00.000Z", inputTokens: 10 },
    ]);
    expect(usage).toMatchObject({ inputTokens: 61, outputTokens: 7, cacheReadTokens: 299_991, cacheWriteTokens: 80 });
  });

  test("a prompt at a limit is up to it, not over it", () => {
    const range = (input: number) => read(message("a", DAY, { input_tokens: input })).parts!.map((part) => [part.promptOver, part.promptUpTo]);
    expect([100_000, 100_001, 200_000, 200_001].flatMap(range)).toEqual([[null, 100_000], [100_000, 200_000], [100_000, 200_000], [200_000, null]]);
  });

  test("a message over several lines counts once, by its last usage and its first time", () => {
    const usage = read(message("a", "2026-12-21T23:59:59Z", { output_tokens: 1 }), message("a", "2026-12-22T00:00:01Z", { output_tokens: 9 }));
    expect(usage.parts).toEqual([{ ...base, firstUsedAt: "2026-12-21T23:59:59.000Z", inputTokens: 10, outputTokens: 9 }]);
  });

  test("a message that names no tier, region or lifetimes gives nulls and no lifetimes", () => {
    const [part] = read(message("a", DAY, { service_tier: null, speed: null, inference_geo: null, cache_creation_input_tokens: 5 })).parts!;
    expect(part).toEqual({ ...base, firstUsedAt: DAY, tier: null, inputTokens: 10, cacheWriteTokens: 5 });
    expect(part).not.toHaveProperty("cacheWrites");
  });

  test("lifetimes that add up to more than was written are left unknown", () => {
    const usage = read(message("a", DAY, { cache_creation_input_tokens: 5, cache_creation: { ephemeral_5m_input_tokens: 6 } }));
    expect(usage.parts).toEqual([{ ...base, firstUsedAt: DAY, inputTokens: 10, cacheWriteTokens: 5 }]);
  });

  test("one message without a time leaves the model not split, with its totals", () => {
    const usage = read(message("a", DAY), message("b", undefined));
    expect(usage.inputTokens).toBe(20);
    expect(usage).not.toHaveProperty("parts");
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

describe("effortOfTranscript", () => {
  const line = (fields: Record<string, unknown>, model = "claude-opus-5-5") => JSON.stringify({ type: "assistant", message: { id: "m1", model }, ...fields });

  test("gives the effort of the last assistant line that has one", () => {
    expect(effortOfTranscript([line({ effort: "low" }), line({ effort: "xhigh" }), line({}), line({ effort: " " }), line({ effort: 3 }), "not json"].join("\n"))).toBe("xhigh");
  });

  test("skips a <synthetic> message and a line that is not the assistant's", () => {
    expect(effortOfTranscript([line({ effort: "low" }), line({ effort: "max" }, "<synthetic>"), line({ effort: "max", type: "user" })].join("\n"))).toBe("low");
  });

  test("gives none when no assistant line has one", () => {
    expect(effortOfTranscript("")).toBeNull();
    expect(effortOfTranscript(line({}))).toBeNull();
  });
});

describe("the provider in a main session's transcript (trustmybot/tmb#838)", () => {
  const route = (provider: unknown) => JSON.stringify({ type: "api-request-route", provider, credential: "login", sessionId: "s" });

  test("is the last route line's that names one, word for word", () => {
    expect(routeOfTranscript([route("bedrock"), route("anthropic"), ""].join("\n")).provider).toBe("anthropic");
    expect(routeOfTranscript([route("anthropic"), route("unrecorded"), route(""), route(7), route(undefined)].join("\n")).provider).toBe("anthropic");
  });

  test("is null when no route line names one", () => {
    expect(routeOfTranscript("").provider).toBeNull();
    expect(routeOfTranscript(route("unrecorded")).provider).toBeNull();
    expect(routeOfTranscript('{"type":"api-request-route","provider":"anth').provider).toBeNull();
    // Text that quotes a route line is no route line.
    expect(routeOfTranscript(JSON.stringify({ type: "user", provider: "anthropic", message: { role: "user", content: "api-request-route" } })).provider).toBeNull();
    expect(routeOfTranscript(JSON.stringify({ type: "user", provider: "anthropic", kind: "api-request-route" })).provider).toBeNull();
  });

  test("comes with the tokens from one file, and is null with them when the file cannot be read", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-route-"));
    try {
      const file = path.join(dir, "main.jsonl");
      const text = [route("anthropic"), JSON.stringify({ type: "assistant", message: { id: "m1", model: "m", usage: { input_tokens: 1, output_tokens: 2 } } })].join("\n");
      writeFileSync(file, text);
      expect(sessionTranscriptFile(file)).toEqual({ usage: usageOfTranscript(text), requests: requestsOfTranscriptFile(file), provider: "anthropic", billing: "subscription" });
      expect(routeOfTranscriptFile(file)).toEqual({ provider: "anthropic", billing: "subscription" });
      for (const missing of [undefined, path.join(dir, "missing.jsonl")]) {
        expect(sessionTranscriptFile(missing)).toEqual({ usage: null, requests: [], provider: null, billing: null });
        expect(routeOfTranscriptFile(missing)).toEqual({ provider: null, billing: null });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("routeOfTranscriptFile on a transcript longer than one read of 1 MiB", () => {
  const route = (provider: string) => JSON.stringify({ type: "api-request-route", provider, sessionId: "s" });
  const filler = (bytes: number) => JSON.stringify({ type: "user", message: { role: "user", content: "é".repeat(Math.ceil(bytes / 2)) } });
  const MIB = 1_048_576;

  function providerIn(text: string): string | null {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-tail-"));
    try {
      const file = path.join(dir, "main.jsonl");
      writeFileSync(file, text);
      return routeOfTranscriptFile(file).provider;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("finds the last route line that names one, however far from the end, past a line longer than a read", () => {
    expect(providerIn([route("bedrock"), route("anthropic"), filler(2.5 * MIB), route("unrecorded"), filler(10), ""].join("\n"))).toBe("anthropic");
    expect(providerIn([filler(3 * MIB), route("bedrock"), route("anthropic")].join("\n"))).toBe("anthropic");
    expect(providerIn([filler(10), filler(2.5 * MIB), route("unrecorded")].join("\n"))).toBeNull();
    expect(providerIn("")).toBeNull();
  });

  test("reads a route line that lies across two reads, wherever it is cut", () => {
    const line = route("anthropic");
    // The bytes after the line put the start of the last read before, inside and after it.
    for (const inside of [-1, 0, 1, 20, line.length - 1, line.length, line.length + 1, line.length + 2]) {
      const after = "x".repeat(MIB - inside - 1);
      expect(providerIn(`${route("bedrock")}\n${line}\n${after}`)).toBe("anthropic");
    }
  });
});

describe("a session that went on with an answer", () => {
  const line = (id: string, timestamp: string | undefined, input: number) =>
    JSON.stringify({ type: "assistant", timestamp, effort: "low", message: { id, model: "claude-opus-5-5", content: [{ type: "tool_use", id: `t-${id}`, name: "Read" }], usage: { input_tokens: input, output_tokens: 1 } } });

  test("is read from the given time on, with the lines that name no time going with the one before them", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-since-"));
    try {
      const file = path.join(dir, "session.jsonl");
      const [t1, t2, t3] = ["2026-12-25T10:00:00.000Z", "2026-12-25T11:00:00.000Z", "2026-12-25T12:00:00.000Z"] as const;
      writeFileSync(file, [line("m1", t1, 100), line("m2", undefined, 1000), "not json", line("m3", t2, 7), line("m4", undefined, 20), ""].join("\n"));
      const read = (since?: string) => {
        const { usage, tools } = subagentTranscriptFile(file, since);
        return [usage?.[0]?.inputTokens ?? null, tools?.toolCalls];
      };
      expect(read()).toEqual([1127, 4]);
      expect(read(t2)).toEqual([27, 2]);
      expect(read(t3)).toEqual([null, undefined]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("subagentTranscriptFile", () => {
  const user = (content: unknown) => JSON.stringify({ type: "user", message: { role: "user", content } });
  const toolCall = JSON.stringify({ type: "assistant", effort: "medium", message: { id: "m1", model: "claude-opus-5-5", content: [{ type: "tool_use", id: "t1", name: "Read" }], usage: { input_tokens: 5, output_tokens: 6 } } });
  const toolResult = user([{ type: "tool_result", tool_use_id: "t1", content: "abcd" }]);

  test("gives the same usage, effort, tool calls and first prompt as the text functions give for the file's text", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-stop-"));
    try {
      const text = [user("task_id=A"), toolCall, toolResult, "not json", ""].join("\n");
      const file = path.join(dir, "agent.jsonl");
      writeFileSync(file, text);
      expect(subagentTranscriptFile(file)).toEqual({ usage: usageOfTranscript(text), requests: requestsOfTranscriptFile(file), effort: effortOfTranscript(text), provider: null, billing: null, tools: toolsOfTranscript(text), prompt: firstPromptOfTranscript(text) });
      expect(subagentTranscriptFile(file)).toEqual({
        usage: [{ model: "claude-opus-5-5", inputTokens: 5, outputTokens: 6, cacheReadTokens: 0, cacheWriteTokens: 0 }],
        requests: [{ id: "m1", model: "claude-opus-5-5", last: null, request: { firstUsedAt: null, tier: null, region: null, promptOver: null, promptUpTo: 100_000, inputTokens: 5, outputTokens: 6, cacheReadTokens: 0, cacheWriteTokens: 0 } }],
        effort: "medium",
        provider: null,
        billing: null,
        tools: { toolCalls: 1, tools: { Read: { calls: 1, resultChars: 4 } } },
        prompt: "task_id=A",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("gives none of them for no file, a missing file or an empty one", () => {
    const none = { usage: null, requests: [], effort: null, provider: null, billing: null, tools: null, prompt: null };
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
  const part = { tier: null, region: null, promptOver: null, promptUpTo: 100_000, inputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 };
  expect(usage).toEqual([
    { model: "new/model", inputTokens: 2, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: "2026-01-01T00:00:00.000Z", lastUsedAt: "2026-01-02T00:00:00.000Z", parts: [{ ...part, firstUsedAt: "2026-01-01T00:00:00.000Z", outputTokens: 3 }] },
    { model: "other", inputTokens: 2, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: "2026-01-04T00:00:00.000Z", lastUsedAt: "2026-01-04T00:00:00.000Z", parts: [{ ...part, firstUsedAt: "2026-01-04T00:00:00.000Z", outputTokens: 4 }] },
  ]);
});

/** A transcript in Claude Code's JSON lines: an assistant message per tool call, and the user message carrying its result. */
const call = (message: string, id: string, name: string, input = {}) => JSON.stringify({ type: "assistant", message: { id: message, model: "claude-opus-5-5", content: [{ type: "tool_use", id, name, input }], usage: { input_tokens: 10, output_tokens: 5 } } });
const answer = (id: string, content: unknown) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
const TRANSCRIPT = [
  call("m1", "t1", "Read"),
  answer("t1", "12345"),
  call("m2", "t2", "Read"),
  answer("t2", [{ type: "text", text: "abc" }, { type: "image", source: {} }, { type: "text", text: "de" }]),
  call("m3", "t3", "Bash"),
  // The same call repeated on another line of its message counts once.
  call("m3", "t3", "Bash"),
  answer("t3", ""),
  answer("t-unknown", "lost"),
  "not json",
  "",
].join("\n");

describe("the transcript's tool calls (trustmybot/tmb#256)", () => {
  test("counts each tool call once per tool name, with its results' characters", () => {
    expect(toolsOfTranscript(TRANSCRIPT)).toEqual({ toolCalls: 3, tools: { Read: { calls: 2, resultChars: 10 }, Bash: { calls: 1, resultChars: 0 } } });
  });

  test("counts a run by tool_call under the tool it ran", () => {
    const text = [call("m1", "t1", "mcp__tmb__tool_call", { name: "task_list", input: {} }), call("m2", "t2", "mcp__tmb__tool_call", { name: "task_list" })].join("\n");
    expect(toolsOfTranscript(text)?.tools).toEqual({ mcp__tmb__task_list: { calls: 1, resultChars: 0 }, mcp__tmb__tool_call: { calls: 1, resultChars: 0 } });
  });

  test("gives no count for a transcript with no message, or a file that cannot be read", () => {
    expect(toolsOfTranscript("")).toBeNull();
    expect(toolsOfTranscript("not json")).toBeNull();
    expect(subagentTranscriptFile(undefined).tools).toBeNull();
    expect(subagentTranscriptFile("/no/such/transcript.jsonl").tools).toBeNull();
    expect(toolsOfTranscript(JSON.stringify({ type: "user", message: { content: "hi" } }))).toEqual({ toolCalls: 0, tools: {} });
  });
});

describe("the lines another session's transcript was copied from", () => {
  const OWN = "own-session";
  const OTHER = "earlier-session";
  const request = (id: string, inputTokens: number, names: { sessionId?: string; requestSessionId?: string } = {}) =>
    JSON.stringify({ type: "assistant", ...names, message: { id, model: "m", usage: { input_tokens: inputTokens, output_tokens: 1 } } });
  const totals = (inputTokens: number, outputTokens: number) => [{ model: "m", inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }];
  const copiedBySession = request("a", 1, { sessionId: OTHER });
  const copiedByRequest = request("b", 10, { sessionId: OWN, requestSessionId: OTHER });
  const own = request("c", 100, { sessionId: OWN });
  const ownByRequest = request("d", 1_000, { sessionId: OTHER, requestSessionId: OWN });
  const unnamed = request("e", 10_000);

  function withTranscript(lines: string[], use: (file: string) => void): void {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-copied-"));
    try {
      const file = path.join(dir, `${OWN}.jsonl`);
      writeFileSync(file, lines.join("\n"));
      use(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test.each([
    ["one whose sessionId names another session is left out", copiedBySession, totals(100, 1)],
    ["one whose requestSessionId names another session is left out, whatever its sessionId", copiedByRequest, totals(100, 1)],
    ["one whose requestSessionId names this session counts, whatever its sessionId", ownByRequest, totals(1_100, 2)],
    ["one that names no session counts", unnamed, totals(10_100, 2)],
  ])("%s", (_, line, expected) => {
    withTranscript([line, own], (file) => {
      expect(sessionTranscriptFile(file, OWN).usage).toEqual(expected);
      expect(usageOfTranscriptFile(file, OWN)).toEqual(expected);
      expect(subagentTranscriptFile(file, undefined, OWN).usage).toEqual(expected);
    });
  });

  test("give no usage when the transcript holds nothing else", () => {
    withTranscript([copiedBySession, copiedByRequest], (file) => expect(sessionTranscriptFile(file, OWN).usage).toBeNull());
  });

  test("all count in a subagent's transcript, which names its parent's session, and in the search for older splits", () => {
    withTranscript([copiedBySession, copiedByRequest, own], (file) => {
      expect(subagentTranscriptFile(file).usage).toEqual(totals(111, 3));
      expect(requestsOfTranscriptFile(file).map(({ id }) => id)).toEqual(["a", "b", "c"]);
    });
  });
});

describe("the model requests of a run", () => {
  let session: string;
  beforeEach(() => {
    session = path.join(mkdtempSync(path.join(tmpdir(), "tmb-requests-")), "s1");
    mkdirSync(path.join(session, "subagents"), { recursive: true });
  });
  afterEach(() => rmSync(path.dirname(session), { recursive: true, force: true }));

  const at = (time: string, id: string, input: number, output = 1) =>
    JSON.stringify({ type: "assistant", timestamp: `2026-12-21T${time}Z`, message: { id, model: "m", usage: { input_tokens: input, output_tokens: output } } });
  /** Writes a subagent's transcript, and its meta file unless `meta` is null. */
  function subagent(id: string, meta: Record<string, unknown> | null, ...lines: string[]): string {
    const file = path.join(session, "subagents", `agent-${id}.jsonl`);
    writeFileSync(file, lines.join("\n"));
    if (meta !== null) writeFileSync(file.replace(/jsonl$/, "meta.json"), JSON.stringify(meta));
    return file;
  }
  const runOf = (file: string, since?: string) => withStartedAgents(subagentTranscriptFile(file, since).requests, startedAgentsOf(file, since));
  const shown = (file: string, since?: string) => runOf(file, since).requests!.map(({ id, agentId }) => [id, agentId]);

  test("go by the message id, once over several lines and in a copy of the transcript, and add up to the usage", () => {
    const file = subagent("a", { spawnDepth: 1 }, at("10:00:00", "m1", 5, 1), at("10:00:01", "m1", 5, 9), at("10:00:02", "m2", 7));
    const { requests, usage } = subagentTranscriptFile(file);
    expect(requests.map(({ id, request }) => [id, request.outputTokens])).toEqual([["m1", 9], ["m2", 1]]);
    expect(usageOf(requests)).toEqual(usage);
    const copy = path.join(path.dirname(session), "s2.jsonl");
    copyFileSync(file, copy);
    expect(sessionTranscriptFile(copy).requests).toEqual(requests);
  });

  test("hold those of the agents started inside it, at two levels, and of no other agent", () => {
    const run = subagent("run", { spawnDepth: 1 }, at("10:00:00", "own", 1));
    subagent("child", { spawnDepth: 2, parentAgentId: "run" }, at("10:01:00", "own", 1), at("10:01:00", "c", 20));
    subagent("grandchild", { spawnDepth: 3, parentAgentId: "child" }, at("10:02:00", "g", 300));
    subagent("sibling", { spawnDepth: 1 }, at("10:02:00", "s", 4_000));
    subagent("nephew", { spawnDepth: 2, parentAgentId: "sibling" }, at("10:02:00", "n", 4_000));
    // A forked agent's transcript opens with a copy of its starter's request, which stays the starter's.
    expect(shown(run)).toEqual([["own", undefined], ["c", "child"], ["g", "grandchild"]]);
    expect(runOf(run)).not.toHaveProperty("missingRequests");
    expect(shown(run, "2026-12-21T10:02:00.000Z")).toEqual([["g", "grandchild"]]);
  });

  test("of a main session's own run hold those of every agent under it", () => {
    writeFileSync(`${session}.jsonl`, at("10:00:00", "own", 1));
    subagent("child", { spawnDepth: 1 }, at("10:01:00", "c", 20));
    subagent("grandchild", { spawnDepth: 2, parentAgentId: "child" }, at("10:02:00", "g", 300));
    expect(shown(`${session}.jsonl`)).toEqual([["own", undefined], ["c", "child"], ["g", "grandchild"]]);
  });

  test("say what is missing where the starter is not named, or a started agent's transcript is gone", () => {
    const run = subagent("run", { spawnDepth: 1 }, at("10:00:00", "own", 1));
    subagent("deep", { spawnDepth: 2 }, at("10:01:00", "d", 1));
    subagent("old", { agentType: "worker" }, at("10:01:00", "o", 1));
    subagent("bare", null, at("10:01:00", "b", 1));
    subagent("orphan", { spawnDepth: 3, parentAgentId: "lost" }, at("10:01:00", "x", 1));
    rmSync(subagent("gone", { spawnDepth: 2, parentAgentId: "run" }));
    const { requests, missingRequests } = runOf(run);
    expect(requests!.map(({ id }) => id)).toEqual(["own"]);
    expect(missingRequests!.map(({ agentId, cause }) => [agentId, cause]).sort()).toEqual([["bare", "starter_unknown"], ["deep", "starter_unknown"], ["gone", "unreadable"], ["lost", "starter_unknown"], ["old", "starter_unknown"]]);
  });

  test("are the run's own alone, with nothing missing, where Claude Code keeps no subagents beside it", () => {
    expect(startedAgentsOf(undefined)).toEqual({ agents: [], missing: [] });
    expect(startedAgentsOf(path.join(session, "no-folder", "x.jsonl"))).toEqual({ agents: [], missing: [] });
  });
});
