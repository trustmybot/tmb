// What a Codex rollout file holds that tmb records: the model and effort of the last turn_context, the provider, how it is billed,
// the session's token total from the last token_count with a total, the model's tool calls and its open question cards. A rollout
// is JSON lines; its shapes may change, so anything unreadable gives null for what is missing and never an error.
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import type { Billing, ModelUsage, SessionReading, TmbEvent } from "../../engine/index.ts";
import { calledTool, isObject, type JsonObject, promptRange, type RequestUsage, type ToolCall, type ToolCounts, toolCountsOf, usageParts } from "../common/index.ts";
import type { SessionLook } from "../host-adapter.ts";
import { pagesUpTo, rolloutOf } from "./activity.ts";
import { API_RUN, ASK_TOOL, HOLD_OPENING, HOOK_PROMPT_TAG, REPLY_TAG } from "./host.ts";

/** What a rollout shows: each field null when the file has no line for it, and `tools` only when it has no line tmb can read. `providerId` is Codex's own id of the thread's provider, and `provider` what the record calls it. */
export type RolloutReading = { model: string | null; effort: string | null; providerId: string | null; provider: string | null; billing: Billing | null; usage: ModelUsage[] | null; tools: ToolCounts | null };

const NOTHING: RolloutReading = { model: null, effort: null, providerId: null, provider: null, billing: null, usage: null, tools: null };

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** Whether `id` is one tmb made for a start's inline provider of `prefix`. */
export const isInlineProviderId = (prefix: string, id: string): boolean => id.startsWith(`${prefix}_`) && /^[0-9a-f]{16}$/u.test(id.slice(prefix.length + 1));

/** The prompt size at which an OpenAI model's price changes, from https://developers.openai.com/api/docs/pricing.md. */
const PROMPT_LIMITS = [272_000];

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** The whole prompt of the one request a token_count reports, cached and written tokens included; null when it does not say. */
function promptTokens(info: JsonObject): number | null {
  const prompt = isObject(info.last_token_usage) ? info.last_token_usage.input_tokens : undefined;
  return isCount(prompt) ? prompt : null;
}

const COUNTERS = ["input_tokens", "cached_input_tokens", "output_tokens", "cache_write_input_tokens"] as const;

function timestamp(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

type RolloutLine = JsonObject & { payload: JsonObject };

/** The rollout's lines that hold a payload, in order; any other is skipped. */
function linesOf(rollout: string): RolloutLine[] {
  return rollout.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      const entry: unknown = JSON.parse(line);
      return isObject(entry) && isObject(entry.payload) ? [entry as RolloutLine] : [];
    } catch {
      return [];
    }
  });
}

/** The lines of each page of the thread up to the one at `file`, in order; a page that cannot be read is left out. */
function pagesOfRollout(file: string): RolloutLine[][] {
  return pagesUpTo(file).flatMap((page) => {
    try {
      return [linesOf(readFileSync(page, "utf8"))];
    } catch {
      return [];
    }
  });
}

/** The rollout's own metadata: its first session_meta, as a fork's own comes before the copy of its parent's. */
const metaOf = (lines: readonly RolloutLine[]): JsonObject | undefined => lines.find(({ type }) => type === "session_meta")?.payload;

/** Whether the page builds on an earlier one, as each page an edit starts does. */
const buildsOnHistory = (page: readonly RolloutLine[]): boolean => isObject(metaOf(page)?.history_base);

/** Whether the thread's first page is not among `pages`, those found in order: the earliest of them still builds on another. */
const lacksFirstPage = ([earliest]: readonly RolloutLine[][]): boolean => earliest !== undefined && buildsOnHistory(earliest);

/** Whether the first page of the thread whose rollout is at `file` cannot be found or read, so that its use is not known. */
export const firstPageMissing = (file: string): boolean => lacksFirstPage(pagesOfRollout(file));

/**
 * The lines the rollout's own thread wrote; null when a fork's cannot be told from its parent's. A forked thread's
 * rollout opens with a copy of its parent's history, which names no thread; its own part starts at the first line that names it.
 */
function ownLines(lines: readonly RolloutLine[]): readonly RolloutLine[] | null {
  const meta = metaOf(lines);
  if (meta === undefined || text(meta.forked_from_id) === null) return lines;
  const start = lines.findIndex(({ payload }) => payload.thread_id !== undefined && payload.thread_id === meta.id);
  return start === -1 ? null : lines.slice(start);
}

/** The index of the first line whose time `matches`; the number of lines when there is none. */
function firstLineAt(lines: readonly RolloutLine[], matches: (at: string) => boolean): number {
  const first = lines.findIndex((line) => {
    const at = timestamp(line.timestamp);
    return at !== null && matches(at);
  });
  return first === -1 ? lines.length : first;
}

/** The index of the first line written at `since` or later, as Codex goes on in one file when it resumes a thread; the number of lines when there is none. */
const firstLineSince = (lines: readonly RolloutLine[], since: string): number => firstLineAt(lines, (at) => at >= since);

/** The lines before the first one written after `until`. */
const linesUntil = (lines: readonly RolloutLine[], until: string): readonly RolloutLine[] => lines.slice(0, firstLineAt(lines, (at) => at > until));

const isTokenCount = ({ type, payload }: RolloutLine): boolean => type === "event_msg" && payload.type === "token_count";

/** The thread's token total a line reports; null for any other line. */
function totalOf(line: RolloutLine): { info: JsonObject; total: JsonObject } | null {
  const { info } = line.payload;
  if (!isTokenCount(line) || !isObject(info) || !isObject(info.total_token_usage)) return null;
  return { info, total: info.total_token_usage };
}

/**
 * Codex's plan words that prove no subscription: three plans billed by use, and `unknown`, its word for any plan it does not recognise.
 * `PlanType` in codex-rs/protocol/src/account.rs lists them.
 */
const PLANS_NOT_SUBSCRIPTIONS: readonly string[] = ["self_serve_business_usage_based", "enterprise_cbp_usage_based", "hc_consumption", "unknown"];

/**
 * How the thread whose own lines are `lines` is billed: by a subscription when a token count names a plan, by the API when the thread
 * used tokens on OpenAI's own provider under rate limits that name none. Null when they do not say, as when any names one of `PLANS_NOT_SUBSCRIPTIONS`.
 */
function billingOfLines(lines: readonly RolloutLine[], provider: string | null): Billing | null {
  const counts = lines.filter(isTokenCount);
  const limits = counts.map(({ payload }) => payload.rate_limits).filter(isObject);
  const plans = limits.map(({ plan_type }) => text(plan_type)).filter((plan) => plan !== null);
  if (plans.some((plan) => PLANS_NOT_SUBSCRIPTIONS.includes(plan))) return null;
  if (plans.length > 0) return "subscription";
  return provider === API_RUN.recordedProvider && limits.length > 0 && counts.some((line) => totalOf(line) !== null) ? "api" : null;
}

/** The response items that are the model's calls of a tool. A script the model runs with its `exec` tool is one call, whatever the script calls. */
const CALL_ITEMS: readonly unknown[] = ["function_call", "custom_tool_call"];
const OUTPUT_ITEMS: readonly unknown[] = ["function_call_output", "custom_tool_call_output"];

/** What the model gave a function call, which Codex writes as JSON text; empty when it is no object. */
function argumentsOf(payload: JsonObject): JsonObject {
  try {
    const given: unknown = JSON.parse(text(payload.arguments) ?? "{}");
    return isObject(given) ? given : {};
  } catch {
    return {};
  }
}

/** The tool calls in `lines`, each once by its call_id, a namespaced tool named as Codex's hooks name it: the namespace, then the name. */
function toolsOf(lines: readonly RolloutLine[]): ToolCounts {
  const calls = new Map<string, ToolCall>();
  for (const { type, payload } of lines) {
    const id = text(payload.call_id);
    if (type !== "response_item" || id === null) continue;
    const name = text(payload.name);
    const called = calls.get(id);
    if (CALL_ITEMS.includes(payload.type) && name !== null) calls.set(id, { ...called, name: calledTool(`${text(payload.namespace) ?? ""}${name}`, argumentsOf(payload)).tool });
    else if (OUTPUT_ITEMS.includes(payload.type) && called !== undefined) calls.set(id, { ...called, result: payload.output });
  }
  return toolCountsOf([...calls.values()]);
}

/**
 * What the thread had used before the first total a page reports, for each counter that says so: the total itself when an
 * earlier line reported it, else the total less its last request. Codex may carry the total on over an edit or go back to an earlier one.
 */
function baseOfPage({ info, total }: { info: JsonObject; total: JsonObject }, repeated: boolean): [string, number][] {
  const request = isObject(info.last_token_usage) ? info.last_token_usage : {};
  return COUNTERS.flatMap((key): [string, number][] => {
    const current = total[key];
    const last = repeated ? 0 : request[key];
    return isCount(current) && isCount(last) && last <= current ? [[key, current - last]] : [];
  });
}

/**
 * Read a thread's pages, in order, as one rollout: cumulative advances under the model active when each total was reported.
 * With `since`, only the advances and the calls written then or later count; the lines before say what the thread had used, and the model and effort until a later line names them.
 * With `until`, nothing written after it counts.
 */
function readingOfPages(pages: readonly RolloutLine[][], since?: string, until?: string): RolloutReading {
  let model: string | null = null;
  let effort: string | null = null;
  const previous = new Map<string, number>();
  const perModel = new Map<string, ModelUsage>();
  const requests = new Map<string, RequestUsage[]>();
  const pagesOnHistory = new Set(pages.filter(buildsOnHistory).map(metaOf));
  const totalsSeen = new Set<string>();
  let awaitsNewTotal = false;
  const everyLine = pages.flat();
  const lines = until === undefined ? everyLine : linesUntil(everyLine, until);
  const start = since === undefined ? 0 : firstLineSince(lines, since);
  for (const [index, entry] of lines.entries()) {
    const { payload } = entry;
    if (entry.type === "turn_context") {
      model = text(payload.model) ?? model;
      effort = text(payload.effort);
      continue;
    }
    if (pagesOnHistory.has(payload)) awaitsNewTotal = true;
    const reported = totalOf(entry);
    if (reported === null) continue;
    const { info, total } = reported;
    const counts = JSON.stringify(COUNTERS.map((key) => total[key]));
    if (awaitsNewTotal) {
      const repeated = totalsSeen.has(counts);
      for (const [key, base] of baseOfPage(reported, repeated)) previous.set(key, base);
      awaitsNewTotal = repeated;
    }
    totalsSeen.add(counts);
    const advances = COUNTERS.map((key) => {
      const current = total[key];
      const before = previous.get(key) ?? 0;
      if (typeof current !== "number" || !Number.isFinite(current) || current < before) return 0;
      previous.set(key, current);
      return current - before;
    });
    if (index < start || model === null || !advances.some((n) => n > 0)) continue;
    const [input = 0, cached = 0, output = 0, written = 0] = advances;
    const cacheRead = Math.min(cached, input);
    const usage = perModel.get(model) ?? { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const at = timestamp(entry.timestamp);
    const request: RequestUsage = {
      firstUsedAt: at,
      tier: null,
      region: null,
      ...promptRange(promptTokens(info), PROMPT_LIMITS),
      // Codex counts both the cached and the written tokens inside its input.
      inputTokens: Math.max(0, input - cacheRead - written),
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: written,
    };
    usage.inputTokens += request.inputTokens;
    usage.outputTokens += request.outputTokens;
    usage.cacheReadTokens += request.cacheReadTokens;
    usage.cacheWriteTokens += request.cacheWriteTokens;
    if (at !== null) {
      if (usage.firstUsedAt === undefined || at < usage.firstUsedAt) usage.firstUsedAt = at;
      if (usage.lastUsedAt === undefined || at > usage.lastUsedAt) usage.lastUsedAt = at;
    }
    perModel.set(model, usage);
    const held = requests.get(model);
    if (held === undefined) requests.set(model, [request]);
    else held.push(request);
  }
  for (const [name, usage] of perModel) {
    const parts = usageParts(requests.get(name) ?? []);
    if (parts !== undefined) usage.parts = parts;
  }
  // Codex's own id of the provider the thread was set to, a custom one of the user's too, word for word (trustmybot/tmb#838), but for the id tmb makes for a start on the user's API key.
  const providerId = text(metaOf(lines)?.model_provider);
  const provider = providerId !== null && isInlineProviderId(API_RUN.providerPrefix, providerId) ? API_RUN.recordedProvider : providerId;
  const own = since === undefined ? ownLines(lines) : lines.slice(start);
  const tools = lines.length === 0 ? null : toolsOf(own ?? lines);
  const billing = own === null ? null : billingOfLines(own, provider);
  return { model, effort, providerId, provider, billing, usage: perModel.size === 0 ? null : [...perModel.values()].sort((a, b) => a.model.localeCompare(b.model)), tools };
}

/** Reads the text of one rollout file alone, without the other pages of its thread. */
const readingOfRollout = (rollout: string, since?: string): RolloutReading => readingOfPages([linesOf(rollout)], since);

/** Reads the thread whose rollout is at `file`, that page and those before it, from `since` on and up to `until` when they are given; nothing when the path is missing, null or unreadable. */
export function readRollout(file: string | undefined | null, since?: string, until?: string): RolloutReading {
  if (file === undefined || file === null || file === "") return NOTHING;
  try {
    const pages = pagesOfRollout(file);
    return pages.length === 0 ? NOTHING : readingOfPages(pages, since, until);
  } catch {
    return NOTHING;
  }
}

/** A read of a rollout: `identity` says which file it is, wherever a rename puts it, and `version` changes with each write. */
type Seen = { identity: string; version: string };

/** What is at `file` when it is another version than `seen`; null when it cannot be read or is another file than the one seen. */
function newerThan(seen: Seen | undefined, file: string): (Seen & { rollout: string }) | "unchanged" | null {
  let opened: number | undefined;
  try {
    // Opened at each look, as a file that lost its read permission still has the same size and time.
    opened = openSync(file, "r");
    // As bigint, since an inode number on Windows can be larger than a number holds exactly.
    const { dev, ino, size, mtimeNs } = fstatSync(opened, { bigint: true });
    const identity = `${dev} ${ino}`;
    if (seen !== undefined && identity !== seen.identity) return null;
    const version = `${size} ${mtimeNs}`;
    return version === seen?.version ? "unchanged" : { identity, version, rollout: readFileSync(opened, "utf8") };
  } catch {
    return null;
  } finally {
    if (opened !== undefined) closeSync(opened);
  }
}

/** Watches the newest page of the thread `threadId` while Codex writes it: each call gives its provider's id and the use from `since` on. A rollout that is gone is looked up again, as Codex may have moved it. Another file in its place counts as gone, as Codex goes on writing to the one it holds open. */
export function watchThread(threadId: string, since?: string): () => SessionLook {
  let file: string | null = null;
  let seen: Seen | undefined;
  const look = () => (file === null ? null : newerThan(seen, file));
  return () => {
    let found = look();
    if (found === null) {
      file = rolloutOf(threadId);
      found = look();
    }
    if (found === null || found === "unchanged") return found;
    seen = { identity: found.identity, version: found.version };
    const { providerId, usage } = readingOfRollout(found.rollout, since);
    return { provider: providerId, cost: usage };
  };
}

/** The last token total the rollout at `file` and the pages before it held before `since`, by Codex's own names; empty when they held none, null when none can be read or when the thread's first page, which may have held one, is missing. */
export function totalBefore(file: string | null, since: string): JsonObject | null {
  if (file === null) return null;
  const pages = pagesOfRollout(file);
  if (pages.length === 0) return null;
  const lines = pages.flat();
  const last = lines.slice(0, firstLineSince(lines, since)).findLast((line) => totalOf(line) !== null);
  if (last === undefined) return lacksFirstPage(pages) ? null : {};
  return totalOf(last)!.total;
}

/** What a main session's own rollout at `file` says of it, from `since` on when it is given: its tokens, effort, provider, billing and tool calls. */
export function sessionReadingOf(file: string | undefined | null, since?: string): SessionReading {
  const { usage: cost, effort, provider, billing, tools } = readRollout(file, since);
  return { cost, effort, provider, billing, ...(tools ?? {}) };
}

/** The spawn name and parent thread recorded in a subagent's session metadata. */
export function spawnOfRollout(file: string | undefined): { agentPath: string | null; parentThreadId: string | null; threadId: string | null } {
  const missing = { agentPath: null, parentThreadId: null, threadId: null };
  if (!file) return missing;
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      let entry: unknown;
      try { entry = JSON.parse(line); } catch { continue; }
      if (!isObject(entry) || entry.type !== "session_meta" || !isObject(entry.payload)) continue;
      const source = entry.payload.source;
      if (!isObject(source) || !isObject(source.subagent) || !isObject(source.subagent.thread_spawn)) return missing;
      const spawn = source.subagent.thread_spawn;
      return { agentPath: text(spawn.agent_path), parentThreadId: text(spawn.parent_thread_id), threadId: text(entry.payload.id) };
    }
  } catch {}
  return missing;
}

/** A question card with a question no reply names: when the wait for the user began, the later of the ask and the last reply to the card, and how often tmb held its turn. */
export type OpenCard = { waitingSince: number; holds: number };
type AskedCard = OpenCard & { accepted: boolean; unanswered: Set<number> };
type NamedQuestion = { callId: string; index: number };

const HOOK_PROMPT = new RegExp(`^\\s*<${HOOK_PROMPT_TAG}\\s[^>]*>.*</${HOOK_PROMPT_TAG}>\\s*$`, "su");
const REPLY = new RegExp(`<${REPLY_TAG}>(.*)</${REPLY_TAG}>\\s*$`, "su");

/** When the line was written, in milliseconds; NaN, which no wait is measured from, when it does not say. */
const writtenAt = ({ timestamp: at }: RolloutLine): number => (typeof at === "string" ? Date.parse(at) : NaN);

function jsonOf(value: unknown): unknown {
  try {
    return JSON.parse(text(value) ?? "null");
  } catch {
    return null;
  }
}

/** The question a reply's `questionItemId` names, JSON text of the tool, the call and the question's place in it; null for any other shape. */
function namedQuestion(reply: unknown): NamedQuestion | null {
  const id = isObject(reply) ? jsonOf(reply.questionItemId) : null;
  if (!Array.isArray(id)) return null;
  const [tool, callId, index] = id as unknown[];
  return tool === ASK_TOOL.name && typeof callId === "string" && typeof index === "number" ? { callId, index } : null;
}

/** The questions a user message answers on a card; null when it is no such reply, or one of a shape tmb does not know. */
function answeredIn(texts: readonly string[]): NamedQuestion[] | null {
  const replies = texts.map((each) => jsonOf(REPLY.exec(each)?.[1]));
  if (replies.length === 0 || !replies.every(Array.isArray)) return null;
  const named = replies.flat().map(namedQuestion);
  return named.length > 0 && named.every((each) => each !== null) ? named : null;
}

/** Whether Codex itself wrote the user message, such as the session's environment: each of its parts names a kind that is no user's. */
function writtenByCodex(payload: JsonObject): boolean {
  const passed = payload.internal_chat_message_metadata_passthrough;
  const kinds = isObject(passed) ? passed.content_item_kinds : undefined;
  return Array.isArray(kinds) && kinds.length > 0 && kinds.every((kind) => text(kind) !== null && kind !== "unknown" && !String(kind).startsWith("user."));
}

const TURN_ENDS: readonly unknown[] = ["task_complete", "turn_aborted"];

const isTurnMark = (types: readonly unknown[], turnId?: unknown) => (line: RolloutLine): boolean =>
  line.type === "event_msg" && types.includes(line.payload.type) && (turnId === undefined || line.payload.turn_id === turnId);

/**
 * When the turn `turnId` of the rollout at `file`, or its last turn when no id is given, began, and when it ended once the rollout
 * says so, as completed or interrupted: Codex raises a turn's stop before it writes the turn's end, and none for an interrupted one. Null when the rollout does not say when that turn began.
 */
export function turnTimesOf(file: string | undefined, turnId: string | undefined): NonNullable<TmbEvent["turn"]> | null {
  if (file === undefined) return null;
  try {
    const lines = linesOf(readFileSync(file, "utf8"));
    const start = lines.findLastIndex(isTurnMark(["task_started"], turnId));
    const startedAt = timestamp(lines[start]?.timestamp);
    if (startedAt === null) return null;
    const endedAt = timestamp(lines.slice(start).find(isTurnMark(TURN_ENDS, lines[start]!.payload.turn_id))?.timestamp);
    return { startedAt, ...(endedAt === null ? {} : { endedAt }) };
  } catch {
    return null;
  }
}

/** The lines of the turn `turnId` from its start on; none when the rollout names no such turn. */
function linesOfTurn(lines: readonly RolloutLine[], turnId: string): readonly RolloutLine[] {
  const start = lines.findLastIndex(isTurnMark(["task_started"], turnId));
  return start === -1 ? [] : lines.slice(start);
}

/**
 * The cards of one turn that still wait for the user, from its lines in order. A refused call opens none, and a message the user
 * typed instead closes every card before it. `heldBefore` says that a Stop hook held this turn: with no hook's prompt in the
 * lines, holds cannot be counted, so no card is given.
 */
function openCardsIn(lines: readonly RolloutLine[], heldBefore: boolean): OpenCard[] {
  const cards = new Map<string, AskedCard>();
  let hookPromptSeen = false;
  for (const line of lines) {
    const { type, payload } = line;
    if (type !== "response_item") continue;
    const callId = text(payload.call_id);
    if (payload.type === "function_call" && payload.name === ASK_TOOL.name && callId !== null) {
      const { questions } = argumentsOf(payload);
      if (Array.isArray(questions)) cards.set(callId, { waitingSince: writtenAt(line), holds: 0, accepted: false, unanswered: new Set(questions.keys()) });
    } else if (payload.type === "function_call_output" && callId !== null) {
      const card = cards.get(callId);
      const output = jsonOf(payload.output);
      if (card !== undefined) card.accepted = isObject(output) && output.accepted === true;
    } else if (payload.type === "message" && payload.role === "user") {
      const texts = (Array.isArray(payload.content) ? payload.content : []).map((part) => (isObject(part) ? text(part.text) : null) ?? "");
      if (texts.length > 0 && texts.every((each) => HOOK_PROMPT.test(each))) {
        hookPromptSeen = true;
        if (texts.some((each) => each.includes(HOLD_OPENING))) for (const card of cards.values()) card.holds += 1;
        continue;
      }
      if (writtenByCodex(payload)) continue;
      const answered = answeredIn(texts);
      if (answered === null) cards.clear();
      for (const { callId: answeredCall, index } of answered ?? []) {
        const card = cards.get(answeredCall);
        if (card === undefined) continue;
        card.unanswered.delete(index);
        card.waitingSince = writtenAt(line);
      }
    }
  }
  if (heldBefore && !hookPromptSeen) return [];
  return [...cards.values()].filter(({ accepted, unanswered }) => accepted && unanswered.size > 0).map(({ waitingSince, holds }) => ({ waitingSince, holds }));
}

/** The question cards of the turn `turnId` in the rollout at `file` that still wait for the user; none when it cannot be read. */
export function openCardsOf(file: string | undefined, turnId: string | undefined, heldBefore: boolean): OpenCard[] {
  if (file === undefined || turnId === undefined) return [];
  try {
    return openCardsIn(linesOfTurn(linesOf(readFileSync(file, "utf8")), turnId), heldBefore);
  } catch {
    return [];
  }
}
