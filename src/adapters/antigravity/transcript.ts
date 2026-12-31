// What an agy transcript holds that tmb records: the tokens of each model response, summed per model, and
// its tool calls. The file is JSON lines, one per step of the conversation, and only grows; a line of neither
// kind, or that cannot be read, is skipped and never an error.
import { readFileSync } from "node:fs";
import path from "node:path";
import { mainModelOf, type ModelUsage, type RoleModel, type SessionReading } from "../../engine/index.ts";
import { isObject, type JsonObject, type ModelRequest, promptRange, type ToolCall, type ToolCounts, toolCountsOf, usageOf } from "../common/index.ts";
import { CONVERSATION_TRANSCRIPT, EFFORT_LEVELS, MCP_FIELDS, MCP_TOOL, MODEL_IDS, PROMPT_LIMITS, SPAWN_RESULT_PREFIX, SPAWN_TOOL } from "./host.ts";

const COUNTERS = ["input_tokens", "cache_read_tokens", "output_tokens"] as const;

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

/** What tells a step written twice from another; a line with no step is a step of its own, told by its place. */
const stepOf = (entry: JsonObject, line: number): string => (typeof entry.step_index === "number" ? `step ${entry.step_index}` : `line ${line}`);

/** The model response a line holds, as the request `id`; null when it names no model or counts no tokens. */
function requestOf(entry: JsonObject, id: string): ModelRequest | null {
  const { model } = entry;
  if (typeof model !== "string" || model.trim() === "") return null;
  const counts = COUNTERS.map((key) => {
    const count = entry[key];
    return typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : null;
  });
  if (counts.every((count) => count === null)) return null;
  const [inputTokens, cacheReadTokens, outputTokens] = counts.map((count) => count ?? 0) as [number, number, number];
  const at = timestamp(entry.created_at);
  // The input leaves out the cached tokens, so the whole prompt is both.
  const range = promptRange(inputTokens + cacheReadTokens, PROMPT_LIMITS);
  return { id, model, last: at, request: { firstUsedAt: at, tier: null, region: null, ...range, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 } };
}

/**
 * The model responses of a transcript's text, a step written twice counted once. A response goes by its `response_id`, which a copy
 * of the line keeps; one with none by the conversation that holds it and its step there.
 */
function requestsOf(transcript: string, conversation: string): ModelRequest[] {
  const steps = new Map<string, ModelRequest>();
  for (const [line, entry] of entriesOf(transcript).entries()) {
    const step = stepOf(entry, line);
    const responseId = typeof entry.response_id === "string" && entry.response_id.trim() !== "" ? entry.response_id : null;
    const request = requestOf(entry, responseId ?? `${conversation}/${step}`);
    if (request !== null) steps.set(step, request);
  }
  return [...new Map([...steps.values()].map((request) => [request.id, request])).values()];
}

/** The folder a kept transcript's conversation has, which its id names; null when `file` is not where agy keeps one. */
export function conversationFolderOf(file: string): string | null {
  const [dir, kept] = [path.dirname(file), path.dirname(CONVERSATION_TRANSCRIPT)];
  return dir.endsWith(path.sep + kept) ? dir.slice(0, -kept.length - 1) : null;
}

/** The conversation whose transcript is at `file`: the name of its folder, else of the file, where agy keeps none. */
const conversationAt = (file: string): string => path.basename(conversationFolderOf(file) ?? file);

/** The tokens per model of a transcript's text, split into parts; null when it holds no model response. */
export function usageOfTranscript(transcript: string): ModelUsage[] | null {
  return usageOf(requestsOf(transcript, ""));
}

/** The model responses in the transcript at `file`; none when it cannot be read. */
export function requestsOfTranscriptFile(file: string): ModelRequest[] {
  try {
    return requestsOf(readFileSync(file, "utf8"), conversationAt(file));
  } catch {
    return [];
  }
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
 * The tool calls in a transcript's lines, a step written twice counted once. A response lists its calls, and
 * the result steps after it answer them in the same order, as they name no call.
 */
function callsOf(entries: readonly JsonObject[]): ToolCall[] {
  const steps = new Map<string, JsonObject>();
  for (const [line, entry] of entries.entries()) if (Array.isArray(entry.tool_calls) || entry.type === RESULT_STEP) steps.set(stepOf(entry, line), entry);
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
  return calls;
}

/** The count of the tool calls of a transcript's text; null when the text holds no line tmb can read. */
export function toolsOfTranscript(transcript: string): ToolCounts | null {
  const entries = entriesOf(transcript);
  return entries.length === 0 ? null : toolCountsOf(callsOf(entries));
}

/** The new subagent's conversationId from a start's result: the JSON object after SPAWN_RESULT_PREFIX. Undefined when the result names none. */
export function startedConversationId(result: string): string | undefined {
  const at = result.indexOf(SPAWN_RESULT_PREFIX);
  if (at < 0) return undefined;
  const open = result.indexOf("{", at + SPAWN_RESULT_PREFIX.length);
  if (open < 0) return undefined;
  for (let close = result.indexOf("}", open); close >= 0; close = result.indexOf("}", close + 1)) {
    let named: unknown;
    try {
      named = JSON.parse(result.slice(open, close + 1));
    } catch {
      continue;
    }
    const id = isObject(named) ? named.conversationId : undefined;
    return typeof id === "string" && id.trim() !== "" ? id : undefined;
  }
  return undefined;
}

/** The conversations of the agents a transcript's text says its agent started, null for a start whose result names none. */
const startedIn = (transcript: string): (string | null)[] =>
  callsOf(entriesOf(transcript)).flatMap(({ name, result }) => (name === SPAWN_TOOL ? [startedConversationId(typeof result === "string" ? result : "") ?? null] : []));

/** The effort a model's name ends in; null when it ends in none of EFFORT_LEVELS. */
export function effortOfModel(model: string | null): string | null {
  return EFFORT_LEVELS.find((level) => model?.endsWith(`-${level}`)) ?? null;
}

/** `pair` without the effort beside an id that ends in one: agy runs such an id at its own effort alone. */
export function plainPair(pair: RoleModel): RoleModel {
  if (pair.server !== undefined || !MODEL_IDS.includes(pair.model) || effortOfModel(pair.model) === null) return pair;
  const { effort: _effort, ...plain } = pair;
  return plain;
}

/** The effort a run's usage shows: the one its main model's name ends in. */
export function effortOfUsage(usage: readonly ModelUsage[]): string | null {
  return effortOfModel(mainModelOf(usage));
}

/** What an agent's stop reads from its transcript: its tokens per model and its own requests, which they are the sum of, its effort, its tool calls, and the conversations of the agents it started, null for a start that names none. */
export type TranscriptReading = { usage: ModelUsage[] | null; requests: ModelRequest[]; started: (string | null)[]; effort: string | null; tools: ToolCounts | null };

/** Reads the transcript at `file` once; each part is null or empty when the path is missing or the file is empty or unreadable. */
export function readTranscript(file: string | undefined): TranscriptReading {
  const unread = { usage: null, requests: [], started: [], effort: null, tools: null };
  if (file === undefined) return unread;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return unread;
  }
  const requests = requestsOf(text, conversationAt(file));
  const usage = usageOf(requests);
  return { usage, requests, started: startedIn(text), effort: usage === null ? null : effortOfUsage(usage), tools: toolsOfTranscript(text) };
}

/** What a main session's own transcript says of it: its tokens, effort and tool calls. */
export const sessionReadingOf = ({ usage: cost, requests, effort, tools }: TranscriptReading): SessionReading => ({ cost, requests, effort, ...(tools ?? {}) });
