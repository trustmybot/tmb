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
import type { SessionRequest } from "../host-adapter.ts";

/** The prompt sizes at which a Claude model's price changes, from https://platform.claude.com/docs/en/about-claude/pricing.md. */
const PROMPT_LIMITS = [100_000, 200_000];

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

type TranscriptEntry = { message: Record<string, unknown>; timestamp: unknown; type: unknown; effort: unknown; requestId: string | null; session: string | null; isSubagents: boolean };

/**
 * Each message a transcript's text holds, one per readable line; a line that is no JSON message is skipped.
 * `session` is the one its request was made in: a line copied from another session may name its new one in `sessionId`, so `requestSessionId` goes first.
 */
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
    if (isObject(entry) && isObject(entry.message)) messages.push({ message: entry.message, timestamp: entry.timestamp, type: entry.type, effort: entry.effort, requestId: named(entry.requestId), session: named(entry.requestSessionId) ?? named(entry.sessionId), isSubagents: entry.isSidechain === true });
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

/**
 * The requests a transcript's text holds, each once; none when it holds no usage tmb can read. With `mainSessionId`, the
 * text is that main session's, and a line that names another session is left out: an edited or forked chat's
 * transcript opens with a copy of the earlier session's lines (trustmybot/tmb#1435).
 */
function requestsOf(text: string, mainSessionId?: string): ModelRequest[] {
  return requestsIn(entriesOf(text), mainSessionId);
}

function requestsIn(entries: readonly TranscriptEntry[], mainSessionId?: string): ModelRequest[] {
  // The last line of a message carries its final usage, so a later line replaces an earlier one.
  const messages = new Map<string, ModelRequest>();
  for (const entry of entries) {
    const { message } = entry;
    if (mainSessionId !== undefined && entry.session !== null && entry.session !== mainSessionId) continue;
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

/** The tokens per model in a transcript's text, or null when it holds no usage tmb can read; with `mainSessionId`, only of the requests that main session made. */
export function usageOfTranscript(text: string, mainSessionId?: string): ModelUsage[] | null {
  return usageOf(requestsOf(text, mainSessionId));
}

/** The requests in the transcript at `file`, only those of what was written from `since` to `until`, each open when left out; null when it cannot be read. */
export function requestsSince(file: string, since?: string, until?: string): ModelRequest[] | null {
  try {
    return requestsOf(textBetween(readFileSync(file, "utf8"), since, until));
  } catch {
    return null;
  }
}

/**
 * The requests `requestsSince` gives, each with the id its provider reports it by and whether its answer ended. Claude Code adds to an
 * answer's lines while it is streamed, so it ended once one of them gives its stop reason or another message follows them.
 */
export function sessionRequestsSince(file: string, since?: string): SessionRequest[] | null {
  try {
    const text = readFileSync(file, "utf8");
    const entries = entriesOf(textBetween(text, since));
    const providerIds = new Map(entries.flatMap(({ message, requestId }) => (requestId === null ? [] : [[message.id, requestId]])));
    const stopped = new Set(entries.flatMap(({ message }) => (named(message.stop_reason) === null ? [] : [message.id])));
    const newest = entries.at(-1)?.message.id;
    return requestsIn(entries).map(({ id }) => ({ id, providerRequestId: providerIds.get(id) ?? null, isEnded: stopped.has(id) || id !== newest }));
  } catch {
    return null;
  }
}

/**
 * The ids of these requests of a subagent that its starter made, which the starter's transcript at `file` holds; null when that cannot
 * be read. With `isMains`, that is the main session's, where a line marked as a subagent's is none of the starter's own. A copy opens
 * the subagent's transcript, so without its first request there is none, and the starter's, which is megabytes, is not parsed.
 */
export function requestsCopiedFrom(file: string, requests: readonly ModelRequest[], isMains: boolean): ReadonlySet<string> | null {
  const [first] = requests;
  if (first === undefined) return new Set();
  try {
    const held = readFileSync(file);
    if (!held.includes(first.id)) return new Set();
    const own = new Set(entriesOf(held.toString("utf8")).flatMap(({ message, isSubagents }) => (isMains && isSubagents ? [] : [message.id])));
    return new Set(requests.map(({ id }) => id).filter((id) => own.has(id)));
  } catch {
    return null;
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

/** What a main session's last route line that names a provider says: who served the model, in Claude Code's own word (trustmybot/tmb#838), and how the session is billed, null when its credential does not say. Both are null when no line names a provider. */
export type SessionRoute = { provider: string | null; billing: Billing | null };
const NO_ROUTE: SessionRoute = { provider: null, billing: null };

/**
 * The provider and the billing of a main session's transcript, both from the last route line that names a provider.
 * Claude Code writes such a line for each request, so the search starts at the end, and only a line
 * that holds the type is parsed: a long transcript is megabytes. It ends at that line even when the
 * credential does not say the billing, as in a session on a gateway or a token no line does.
 */
export function routeOfTranscript(text: string): SessionRoute {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes(ROUTE_TYPE)) continue;
    const route = routeOfLine(line);
    if (route.provider !== null) return route;
  }
  return NO_ROUTE;
}

/** What one transcript line says of the route; nothing when it is no route line or names no provider. The credential's own word goes no further than here. */
function routeOfLine(line: string): SessionRoute {
  try {
    const entry: unknown = JSON.parse(line);
    if (!isObject(entry) || entry.type !== "api-request-route") return NO_ROUTE;
    const provider = named(entry.provider);
    if (provider === null || provider === UNRECORDED_ROUTE) return NO_ROUTE;
    return { provider, billing: BILLING_OF_CREDENTIAL.get(entry.credential) ?? null };
  } catch {
    return NO_ROUTE;
  }
}

/**
 * The tool calls in a transcript's text: each tool_use block once, by its id, under its tool's name,
 * and the characters of the tool_result that answers it. A result whose call is not in the
 * transcript counts for no tool. Null when the text holds no message tmb can read. The results are looked for in `whole`, as the
 * result of a part's last call can come after that part.
 */
export function toolsOfTranscript(text: string, whole = text): ToolCounts | null {
  const messages = messagesOf(text);
  if (messages.length === 0) return null;
  const blocksOf = (held: Record<string, unknown>[]) => held.flatMap((message) => (Array.isArray(message.content) ? message.content.filter(isObject) : []));
  const blocks = blocksOf(messages);
  const nameOfCall = new Map<string, string>();
  for (const block of blocks) {
    if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") nameOfCall.set(block.id, calledTool(block.name, isObject(block.input) ? block.input : {}).tool);
  }
  const resultOfCall = new Map<string, unknown>();
  for (const block of whole === text ? blocks : blocksOf(messagesOf(whole))) {
    if (block.type === "tool_result" && typeof block.tool_use_id === "string") resultOfCall.set(block.tool_use_id, block.content);
  }
  return toolCountsOf([...nameOfCall].map(([call, name]) => ({ name, result: resultOfCall.get(call) })));
}

/** The tokens per model in the transcript at `file`, or null when it cannot be read; with `mainSessionId`, only of the requests that main session made. */
export function usageOfTranscriptFile(file: string | undefined, mainSessionId?: string): ModelUsage[] | null {
  if (file === undefined) return null;
  try {
    return usageOfTranscript(readFileSync(file, "utf8"), mainSessionId);
  } catch {
    return null;
  }
}

/** What a main session's transcript says before its next prompt: its tokens per model and the requests they are the sum of, the provider of its model and how it is billed, each null when it does not. */
export type SessionTranscript = { usage: ModelUsage[] | null; requests: ModelRequest[] } & SessionRoute;

/** The tokens of the requests the main session `mainSessionId` made, the provider and the billing in its transcript at `file`, from one read of it. */
export function sessionTranscriptFile(file: string | undefined, mainSessionId?: string): SessionTranscript {
  if (file === undefined) return { usage: null, requests: [], ...NO_ROUTE };
  try {
    const text = readFileSync(file, "utf8");
    const requests = requestsOf(text, mainSessionId);
    return { usage: usageOf(requests), requests, ...routeOfTranscript(text) };
  } catch {
    return { usage: null, requests: [], ...NO_ROUTE };
  }
}

/** How much of a main session's transcript a subagent's stop reads at a time, from its end. */
const TAIL_BYTES = 1_048_576;

/**
 * The provider and the billing the main session's transcript at `file` names, each null when it cannot be read.
 * A subagent's stop needs nothing else of that file, which is megabytes in a long session, so it is read from its
 * end, no further than the last route line that names a provider.
 */
export function routeOfTranscriptFile(file: string | undefined): SessionRoute {
  if (file === undefined) return NO_ROUTE;
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    let at = fstatSync(fd).size;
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
      const route = lines.includes(ROUTE_TYPE) ? routeOfTranscript(lines.toString("utf8")) : NO_ROUTE;
      if (route.provider !== null) return route;
      rest = part.subarray(0, firstLine);
    }
    return NO_ROUTE;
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

/** What a subagent's stop reads from its transcript: its tokens per model and its own requests, which they are the sum of, its effort, the provider of its model, its billing, its tool calls and the prompt it started with. */
export type SubagentTranscript = { usage: ModelUsage[] | null; requests: ModelRequest[]; effort: string | null; tools: ToolCounts | null; prompt: string | null } & SessionRoute;

/** The time a transcript line was written; null for a line that names none or is no JSON. */
function writtenAt(line: string): string | null {
  try {
    const entry: unknown = JSON.parse(line);
    return isObject(entry) ? timestamp(entry.timestamp) : null;
  } catch {
    return null;
  }
}

/** The lines of a transcript's text written from `since` to `until`, both included and each open when left out, as Claude Code goes on in one file when it resumes a session or a subagent; a line that names no time goes with the one before it. */
function textBetween(text: string, since?: string, until?: string): string {
  if (since === undefined && until === undefined) return text;
  let kept = since === undefined;
  return text
    .split("\n")
    .filter((line) => {
      const at = writtenAt(line);
      if (at !== null) kept = (since === undefined || at >= since) && (until === undefined || at <= until);
      return kept;
    })
    .join("\n");
}

/**
 * The tokens, effort, provider, billing, tool calls and first prompt of the transcript at `file`, from one read of the file:
 * a long worker's transcript is megabytes, and the stop hook runs on the host's critical path. With `since` and
 * `until`, only of what was written between them, both included. Each is null when the file cannot be read. A subagent's lines name its parent's session, so
 * all its requests count; `mainSessionId` is given only for that main session's own transcript, whose tokens are then of the requests it made.
 */
export function subagentTranscriptFile(file: string | undefined, since?: string, mainSessionId?: string, until?: string): SubagentTranscript {
  const unread = { usage: null, requests: [], effort: null, ...NO_ROUTE, tools: null, prompt: null };
  if (file === undefined) return unread;
  let whole: string;
  try {
    whole = readFileSync(file, "utf8");
  } catch {
    return unread;
  }
  const text = textBetween(whole, since, until);
  const requests = requestsOf(text, mainSessionId);
  return { usage: usageOf(requests), requests, effort: effortOfTranscript(text), ...routeOfTranscript(text), tools: toolsOfTranscript(text, whole), prompt: firstPromptOfTranscript(text) };
}
