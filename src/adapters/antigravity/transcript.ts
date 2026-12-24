// What an agy transcript holds that tmb records: the tokens of each model response, summed per model, and
// its tool calls. The file is JSON lines, one per step of the conversation, and only grows; a line of neither
// kind, or that cannot be read, is skipped and never an error.
import { readFileSync } from "node:fs";
import { mainModelOf, type ModelUsage } from "../../engine/index.ts";
import { isObject, type JsonObject, type ToolCall, type ToolCounts, toolCountsOf } from "../common/index.ts";
import { EFFORT_LEVELS, MCP_FIELDS, MCP_TOOL } from "./host.ts";

const COUNTERS = ["input_tokens", "cache_read_tokens", "output_tokens"] as const;

type Response = { model: string; input: number; cacheRead: number; output: number; at: string | null };

function timestamp(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

/** The transcript's lines that hold a JSON object, in order; any other is skipped. */
function entriesOf(transcript: string): JsonObject[] {
  return transcript.split("\n").flatMap((line) => {
    try {
      const entry: unknown = JSON.parse(line);
      return isObject(entry) ? [entry] : [];
    } catch {
      return [];
    }
  });
}

/** What tells a step written twice from another; a line with no step is a step of its own. */
const stepOf = (entry: JsonObject): unknown => (typeof entry.step_index === "number" ? entry.step_index : Symbol());

/** The model response a line holds; null when it names no model or counts no tokens. */
function responseOf(entry: JsonObject): Response | null {
  const { model } = entry;
  if (typeof model !== "string" || model.trim() === "") return null;
  const counts = COUNTERS.map((key) => {
    const count = entry[key];
    return typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : null;
  });
  if (counts.every((count) => count === null)) return null;
  const [input, cacheRead, output] = counts;
  return { model, input: input ?? 0, cacheRead: cacheRead ?? 0, output: output ?? 0, at: timestamp(entry.created_at) };
}

/** The tokens per model of a transcript's text, a step written twice counted once; null when it holds no model response. */
export function usageOfTranscript(transcript: string): ModelUsage[] | null {
  const responses = new Map<unknown, Response>();
  for (const entry of entriesOf(transcript)) {
    const response = responseOf(entry);
    if (response !== null) responses.set(stepOf(entry), response);
  }
  const perModel = new Map<string, ModelUsage>();
  for (const { model, input, cacheRead, output, at } of responses.values()) {
    const usage = perModel.get(model) ?? { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    usage.inputTokens += input;
    usage.cacheReadTokens += cacheRead;
    usage.outputTokens += output;
    if (at !== null) {
      if (usage.firstUsedAt === undefined || at < usage.firstUsedAt) usage.firstUsedAt = at;
      if (usage.lastUsedAt === undefined || at > usage.lastUsedAt) usage.lastUsedAt = at;
    }
    perModel.set(model, usage);
  }
  return perModel.size === 0 ? null : [...perModel.values()].sort((a, b) => a.model.localeCompare(b.model));
}

/** The `type` of the step that holds one tool call's result. */
const RESULT_STEP = "GENERIC";

/** A call's tool; one called through agy's MCP tool is named `mcp__<server>__<tool>`, as the other hosts name it. Null when the call names none. */
export function toolNameOf(call: unknown): string | null {
  if (!isObject(call) || typeof call.name !== "string" || call.name.trim() === "") return null;
  const args = isObject(call.args) ? call.args : {};
  const [server, tool] = [args[MCP_FIELDS.server], args[MCP_FIELDS.tool]];
  return call.name === MCP_TOOL && typeof server === "string" && typeof tool === "string" ? `mcp__${server}__${tool}` : call.name;
}

/**
 * The tool calls of a transcript's text, a step written twice counted once. A response lists its calls, and
 * the result steps after it answer them in the same order, as they name no call. Null when the text holds no line tmb can read.
 */
export function toolsOfTranscript(transcript: string): ToolCounts | null {
  const entries = entriesOf(transcript);
  if (entries.length === 0) return null;
  const steps = new Map<unknown, JsonObject>();
  for (const entry of entries) if (Array.isArray(entry.tool_calls) || entry.type === RESULT_STEP) steps.set(stepOf(entry), entry);
  const calls: ToolCall[] = [];
  let unanswered: number[] = [];
  for (const step of steps.values()) {
    if (Array.isArray(step.tool_calls)) {
      unanswered = step.tool_calls.flatMap((call) => {
        const name = toolNameOf(call);
        return name === null ? [] : [calls.push({ name }) - 1];
      });
      continue;
    }
    const answered = unanswered.shift();
    if (answered !== undefined) calls[answered] = { ...calls[answered]!, result: step.content };
  }
  return toolCountsOf(calls);
}

/** The effort a model's name ends in; null when it ends in none of EFFORT_LEVELS. */
export function effortOfModel(model: string | null): string | null {
  return EFFORT_LEVELS.find((level) => model?.endsWith(`-${level}`)) ?? null;
}

/** The effort a run's usage shows: the one its main model's name ends in. */
export function effortOfUsage(usage: readonly ModelUsage[]): string | null {
  return effortOfModel(mainModelOf(usage));
}

/** What an agent's stop reads from its transcript: its tokens per model, its effort and its tool calls. */
export type TranscriptReading = { usage: ModelUsage[] | null; effort: string | null; tools: ToolCounts | null };

/** Reads the transcript at `file` once; each part is null when the path is missing or the file is empty or unreadable. */
export function readTranscript(file: string | undefined): TranscriptReading {
  const unread = { usage: null, effort: null, tools: null };
  if (file === undefined) return unread;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return unread;
  }
  const usage = usageOfTranscript(text);
  return { usage, effort: usage === null ? null : effortOfUsage(usage), tools: toolsOfTranscript(text) };
}
