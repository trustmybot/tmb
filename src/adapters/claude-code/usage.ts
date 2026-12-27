// A Claude Code subagent's cost: the tokens in the transcript its stop hook names, per model
// (trustmybot/tmb#133). Claude Code writes the transcript as JSON lines, and one message can span
// several lines that each repeat its usage, so each message is counted once, by its id. The same
// transcript gives the run's tool calls, per tool with the characters of their results
// (trustmybot/tmb#256), each counted once by its block's id. The format is Claude Code's own and
// may change: anything unreadable gives no cost and no count, never an error. Its first user line
// gives the prompt the subagent started with, which its stop is matched to its run by.
import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import type { Billing, ModelUsage } from "../../engine/index.ts";
import { calledTool, isObject, type ModelRequest, promptRange, type RequestUsage, type ToolCounts, toolCountsOf, usageOf } from "../common/index.ts";
import { SYNTHETIC_MODEL } from "../../engine/index.ts";

/** The prompt sizes at which a Claude model's price changes, from https://platform.claude.com/docs/en/about-claude/pricing.md. */
const PROMPT_LIMITS = [100_000, 200_000];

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

/** What Claude Code writes for a request whose route it did not record. */
const UNRECORDED_ROUTE = "unrecorded";
/** The type of a route line, as its JSON holds it. */
const ROUTE_TYPE = '"api-request-route"';
/** How a session is billed by the kind of credential its route line names. Claude Code's other words, such as `token`, `cloud` and `gateway`, do not say. */
const BILLING_OF_CREDENTIAL: ReadonlyMap<unknown, Billing> = new Map([["login", "subscription"], ["key", "api"]]);

/** What a main session's route lines say, each null when none does: who served the model, in Claude Code's own word (trustmybot/tmb#838), and how the session is billed. */
export type SessionRoute = { provider: string | null; billing: Billing | null };
const NO_ROUTE: SessionRoute = { provider: null, billing: null };

/** `later` with what it does not say taken from `earlier`. */
const filledFrom = (later: SessionRoute, earlier: SessionRoute): SessionRoute => ({ provider: later.provider ?? earlier.provider, billing: later.billing ?? earlier.billing });
const isWhole = ({ provider, billing }: SessionRoute): boolean => provider !== null && billing !== null;

/**
 * The provider and the billing of a main session's transcript, each from the last route line that names it.
 * Claude Code writes such a line for each request, so the search starts at the end, and only a line
 * that holds the type is parsed: a long transcript is megabytes.
 */
export function routeOfTranscript(text: string): SessionRoute {
  const lines = text.split("\n");
  let route = NO_ROUTE;
  for (let i = lines.length - 1; i >= 0 && !isWhole(route); i--) {
    const line = lines[i]!;
    if (line.includes(ROUTE_TYPE)) route = filledFrom(route, routeOfLine(line));
  }
  return route;
}

/** What one transcript line says of the route; nothing when it is no route line. The credential's own word goes no further than here. */
function routeOfLine(line: string): SessionRoute {
  try {
    const entry: unknown = JSON.parse(line);
    if (!isObject(entry) || entry.type !== "api-request-route") return NO_ROUTE;
    return { provider: entry.provider === UNRECORDED_ROUTE ? null : named(entry.provider), billing: BILLING_OF_CREDENTIAL.get(entry.credential) ?? null };
  } catch {
    return NO_ROUTE;
  }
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
    if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") nameOfCall.set(block.id, calledTool(block.name, isObject(block.input) ? block.input : {}).tool);
  }
  const resultOfCall = new Map<string, unknown>();
  for (const block of blocks) {
    if (block.type === "tool_result" && typeof block.tool_use_id === "string") resultOfCall.set(block.tool_use_id, block.content);
  }
  return toolCountsOf([...nameOfCall].map(([call, name]) => ({ name, result: resultOfCall.get(call) })));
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

/** What a main session's transcript says before its next prompt: its tokens per model, the provider of its model and how it is billed, each null when it does not. */
export type SessionTranscript = { usage: ModelUsage[] | null } & SessionRoute;

/** The tokens, the provider and the billing in the main session's transcript at `file`, from one read of it. */
export function sessionTranscriptFile(file: string | undefined): SessionTranscript {
  if (file === undefined) return { usage: null, ...NO_ROUTE };
  try {
    const text = readFileSync(file, "utf8");
    return { usage: usageOfTranscript(text), ...routeOfTranscript(text) };
  } catch {
    return { usage: null, ...NO_ROUTE };
  }
}

/** How much of a main session's transcript a subagent's stop reads at a time, from its end. */
const TAIL_BYTES = 1_048_576;

/**
 * The provider and the billing the main session's transcript at `file` names, each null when it cannot be read.
 * A subagent's stop needs nothing else of that file, which is megabytes in a long session, so it is read from its
 * end, no further than the last lines that name both.
 */
export function routeOfTranscriptFile(file: string | undefined): SessionRoute {
  if (file === undefined) return NO_ROUTE;
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    let at = fstatSync(fd).size;
    let route = NO_ROUTE;
    // The end of a line whose start is not read yet.
    let rest = Buffer.alloc(0);
    while (at > 0) {
      const read = Buffer.alloc(Math.min(at, TAIL_BYTES));
      at -= read.length;
      readSync(fd, read, 0, read.length, at);
      const firstLine = at === 0 ? 0 : read.indexOf("\n") + 1;
      const part = Buffer.concat([read, rest]);
      if (at > 0 && firstLine === 0) {
        rest = part;
        continue;
      }
      const lines = part.subarray(firstLine);
      if (lines.includes(ROUTE_TYPE)) route = filledFrom(route, routeOfTranscript(lines.toString("utf8")));
      if (isWhole(route)) return route;
      rest = part.subarray(0, firstLine);
    }
    return route;
  } catch {
    return NO_ROUTE;
  } finally {
    if (fd !== undefined) closeSync(fd);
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

/** What a subagent's stop reads from its transcript: its tokens per model, its effort, the provider of its model, its billing, its tool calls and the prompt it started with. */
export type SubagentTranscript = { usage: ModelUsage[] | null; effort: string | null; tools: ToolCounts | null; prompt: string | null } & SessionRoute;

/** The time a transcript line was written; null for a line that names none or is no JSON. */
function writtenAt(line: string): string | null {
  try {
    const entry: unknown = JSON.parse(line);
    return isObject(entry) ? timestamp(entry.timestamp) : null;
  } catch {
    return null;
  }
}

/** The lines of a transcript's text written at `since` or later, as Claude Code goes on in one file when it resumes a session; a line that names no time goes with the one before it. */
function textSince(text: string, since: string): string {
  let kept = false;
  return text
    .split("\n")
    .filter((line) => {
      const at = writtenAt(line);
      if (at !== null) kept = at >= since;
      return kept;
    })
    .join("\n");
}

/**
 * The tokens, effort, provider, billing, tool calls and first prompt of the transcript at `file`, from one read of the file:
 * a long worker's transcript is megabytes, and the stop hook runs on the host's critical path. With `since`, only of what
 * was written then or later. Each is null when the file cannot be read.
 */
export function subagentTranscriptFile(file: string | undefined, since?: string): SubagentTranscript {
  const unread = { usage: null, effort: null, ...NO_ROUTE, tools: null, prompt: null };
  if (file === undefined) return unread;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return unread;
  }
  if (since !== undefined) text = textSince(text, since);
  return { usage: usageOfTranscript(text), effort: effortOfTranscript(text), ...routeOfTranscript(text), tools: toolsOfTranscript(text), prompt: firstPromptOfTranscript(text) };
}
