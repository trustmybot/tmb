// A Claude Code subagent's cost: the tokens in the transcript its stop hook names, per model
// (trustmybot/tmb#133). Claude Code writes the transcript as JSON lines, and one message can span
// several lines that each repeat its usage, so each message is counted once, by its id. The same
// transcript gives the run's tool calls, per tool with the characters of their results
// (trustmybot/tmb#256), each counted once by its block's id. The format is Claude Code's own and
// may change: anything unreadable gives no cost and no count, never an error. Its first user line
// gives the prompt the subagent started with, which its stop is matched to its run by.
import { readFileSync } from "node:fs";
import type { ModelUsage, ToolUse } from "../../engine/index.ts";
import { isObject, promptRange, type RequestUsage, usageParts } from "../common/index.ts";

/** The prompt sizes at which a Claude model's price changes, from https://platform.claude.com/docs/en/about-claude/pricing.md. */
const PROMPT_LIMITS = [100_000, 200_000];

/** The model Claude Code names on a message it wrote itself, which no model answered. */
const SYNTHETIC_MODEL = "<synthetic>";

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

type TranscriptEntry = { message: Record<string, unknown>; timestamp: unknown; type: unknown; effort: unknown };

/** Each message a transcript's text holds, one per readable line; a line that is no JSON message is skipped. */
function entriesOf(text: string): TranscriptEntry[] {
  const messages: TranscriptEntry[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (isObject(entry) && isObject(entry.message)) messages.push({ message: entry.message, timestamp: entry.timestamp, type: entry.type, effort: entry.effort });
  }
  return messages;
}

function messagesOf(text: string): Record<string, unknown>[] {
  return entriesOf(text).map((entry) => entry.message);
}

function timestamp(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

function named(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** Written tokens by lifetime; none when the message gives no split, or one that is more than it wrote. */
function cacheWritesOf(split: unknown, written: number): { cacheWrites?: Record<string, number> } {
  if (!isObject(split)) return {};
  const cacheWrites = { "5m": count(split.ephemeral_5m_input_tokens), "1h": count(split.ephemeral_1h_input_tokens) };
  return cacheWrites["5m"] + cacheWrites["1h"] > written ? {} : { cacheWrites };
}

/** One message's tokens, with the speed, service tier, region and prompt size its price depends on. */
function requestOf(usage: Record<string, unknown>): Omit<RequestUsage, "firstUsedAt"> {
  const inputTokens = count(usage.input_tokens);
  const cacheReadTokens = count(usage.cache_read_input_tokens);
  const cacheWriteTokens = count(usage.cache_creation_input_tokens);
  const region = named(usage.inference_geo);
  return {
    tier: usage.speed === "fast" ? "fast" : named(usage.service_tier),
    region: region === "global" ? null : region,
    ...promptRange(inputTokens + cacheReadTokens + cacheWriteTokens, PROMPT_LIMITS),
    inputTokens,
    outputTokens: count(usage.output_tokens),
    cacheReadTokens,
    cacheWriteTokens,
    ...cacheWritesOf(usage.cache_creation, cacheWriteTokens),
  };
}

/** One message a model answered: its tokens, and the times of its first and last line. */
export type ModelRequest = { id: string; model: string; request: RequestUsage; last: string | null };

/** The requests a transcript's text holds, each once; none when it holds no usage tmb can read. */
function requestsOf(text: string): ModelRequest[] {
  // The last line of a message carries its final usage, so a later line replaces an earlier one.
  const messages = new Map<string, ModelRequest>();
  for (const entry of entriesOf(text)) {
    const { message } = entry;
    if (entry.type !== undefined && entry.type !== "assistant") continue;
    const { id, model, usage } = message;
    if (typeof id !== "string" || typeof model !== "string" || model.trim() === "" || model === SYNTHETIC_MODEL || !isObject(usage)) continue;
    const at = timestamp(entry.timestamp);
    const previous = messages.get(id);
    const first = previous?.request.firstUsedAt ?? null;
    const last = previous?.last ?? null;
    messages.set(id, {
      id,
      model,
      last: at === null ? last : last === null || at > last ? at : last,
      request: { ...requestOf(usage), firstUsedAt: at === null ? first : first === null || at < first ? at : first },
    });
  }
  return [...messages.values()];
}

/** The tokens per model of these requests; null when there are none. */
export function usageOf(answered: readonly ModelRequest[]): ModelUsage[] | null {
  if (answered.length === 0) return null;
  const perModel = new Map<string, ModelUsage>();
  const requests = new Map<string, RequestUsage[]>();
  for (const { model, request, last } of answered) {
    const first = request.firstUsedAt;
    const sum = perModel.get(model) ?? { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    sum.inputTokens += request.inputTokens;
    sum.outputTokens += request.outputTokens;
    sum.cacheReadTokens += request.cacheReadTokens;
    sum.cacheWriteTokens += request.cacheWriteTokens;
    if (first !== null && (sum.firstUsedAt === undefined || first < sum.firstUsedAt)) sum.firstUsedAt = first;
    if (last !== null && (sum.lastUsedAt === undefined || last > sum.lastUsedAt)) sum.lastUsedAt = last;
    perModel.set(model, sum);
    const held = requests.get(model);
    if (held === undefined) requests.set(model, [request]);
    else held.push(request);
  }
  for (const [model, sum] of perModel) {
    const parts = usageParts(requests.get(model) ?? []);
    if (parts !== undefined) sum.parts = parts;
  }
  return [...perModel.values()].sort((a, b) => a.model.localeCompare(b.model));
}

/** The tokens per model in a transcript's text, or null when it holds no usage tmb can read. */
export function usageOfTranscript(text: string): ModelUsage[] | null {
  return usageOf(requestsOf(text));
}

/** The requests in the transcript at `file`; none when it cannot be read. */
export function requestsOfTranscriptFile(file: string): ModelRequest[] {
  try {
    return requestsOf(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}

/** The effort a transcript's text says its agent ran at: that of the last assistant line that names one; null when none does. */
export function effortOfTranscript(text: string): string | null {
  const last = entriesOf(text).findLast((entry) => entry.type === "assistant" && entry.message.model !== SYNTHETIC_MODEL && named(entry.effort) !== null);
  return last === undefined ? null : named(last.effort);
}

/** A run's tool calls in all, and per tool name its calls and the characters its results held. */
export type ToolCounts = { toolCalls: number; tools: Record<string, ToolUse> };

/** The characters of a tool result's text: its content as text, or the text blocks it holds; an image counts none. */
function resultChars(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((sum: number, block: unknown) => sum + (isObject(block) && typeof block.text === "string" ? block.text.length : 0), 0);
}

/**
 * The tool calls in a transcript's text: each tool_use block once, by its id, under its tool's name,
 * and the characters of the tool_result that answers it. A result whose call is not in the
 * transcript counts for no tool. Null when the text holds no message tmb can read.
 */
export function toolsOfTranscript(text: string): ToolCounts | null {
  const messages = messagesOf(text);
  if (messages.length === 0) return null;
  const blocks = messages.flatMap((message) => (Array.isArray(message.content) ? message.content.filter(isObject) : []));
  const nameOfCall = new Map<string, string>();
  for (const block of blocks) {
    if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") nameOfCall.set(block.id, block.name);
  }
  const charsOfCall = new Map<string, number>();
  for (const block of blocks) {
    if (block.type === "tool_result" && typeof block.tool_use_id === "string" && nameOfCall.has(block.tool_use_id)) charsOfCall.set(block.tool_use_id, resultChars(block.content));
  }
  const tools: Record<string, ToolUse> = {};
  for (const [call, name] of nameOfCall) {
    const tool = (tools[name] ??= { calls: 0, resultChars: 0 });
    tool.calls += 1;
    tool.resultChars += charsOfCall.get(call) ?? 0;
  }
  return { toolCalls: nameOfCall.size, tools };
}

/** The tokens per model in the transcript at `file`, or null when it cannot be read. */
export function usageOfTranscriptFile(file: string | undefined): ModelUsage[] | null {
  if (file === undefined) return null;
  try {
    return usageOfTranscript(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The text of a user message's content: the content as text, or its text parts joined by line; empty when it holds none. */
function promptText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(isObject)
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n");
}

/**
 * The prompt a subagent started with: the text of its transcript's first user line, which names
 * what its start prompt named, such as its task. Null when the text holds no user line with text.
 */
export function firstPromptOfTranscript(text: string): string | null {
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(entry) || entry.type !== "user" || !isObject(entry.message)) continue;
    const prompt = promptText(entry.message.content);
    return prompt.trim() === "" ? null : prompt;
  }
  return null;
}

/** What a subagent's stop reads from its transcript: its tokens per model, its effort, its tool calls and the prompt it started with. */
export type SubagentTranscript = { usage: ModelUsage[] | null; effort: string | null; tools: ToolCounts | null; prompt: string | null };

/**
 * The tokens, effort, tool calls and first prompt of the transcript at `file`, from one read of the file:
 * a long worker's transcript is megabytes, and the stop hook runs on the host's critical path.
 * Each is null when the file cannot be read.
 */
export function subagentTranscriptFile(file: string | undefined): SubagentTranscript {
  const unread = { usage: null, effort: null, tools: null, prompt: null };
  if (file === undefined) return unread;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return unread;
  }
  return { usage: usageOfTranscript(text), effort: effortOfTranscript(text), tools: toolsOfTranscript(text), prompt: firstPromptOfTranscript(text) };
}
