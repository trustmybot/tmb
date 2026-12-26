// What `claude -p --output-format stream-json --verbose` reports of its run (code.claude.com/docs/en/headless,
// read from 2.1.353's own output): one JSON event per line. The tokens come from the `result` event alone, since an
// assistant event's count is of a message still being written. A process may write several `result` events, one per
// turn: `total_cost_usd` and `modelUsage` are running totals of the whole conversation, with what earlier processes of a
// resumed one spent, while `model_usage_since_last_result`, the turns and the duration are of the one result.
import { type HostRunReading, mainModelOf, SYNTHETIC_MODEL } from "../../engine/index.ts";
import { BUDGET_REACHED, TURNS_REACHED } from "./host.ts";
import { isObject, type JsonObject, type KnownFields, StreamCalls, streamCount, StreamEvents, streamEventOf, streamNumber, streamText, toolCountsOf, usageOfTotals } from "../common/index.ts";

const ENVELOPE: KnownFields = { type: true, subtype: true, uuid: true, session_id: true, timestamp: true, written_at: true, request_id: true };
const MESSAGE: KnownFields = { model: true, id: true, type: true, role: true, content: true, container: true, stop_reason: true, stop_sequence: true, stop_details: true, usage: true, input_transformations: true, diagnostics: true, context_management: true };
/** The fields left out of the report for each kind of event this reader knows; any other kind is kept as read. */
const KNOWN: Readonly<Record<string, KnownFields>> = {
  "system/hook_started": { ...ENVELOPE, hook_id: true, hook_name: true, hook_event: true },
  "system/hook_response": { ...ENVELOPE, hook_id: true, hook_name: true, hook_event: true, output: true, stdout: true, stderr: true, exit_code: true, outcome: true },
  "system/commands_changed": { ...ENVELOPE, commands: true },
  "system/task_summary": { ...ENVELOPE, detail: true },
  "system/post_turn_summary": { ...ENVELOPE, summarizes_uuid: true, status_category: true, status_detail: true, needs_action: true },
  assistant: { ...ENVELOPE, message: MESSAGE, parent_tool_use_id: true, wire_tool_inputs: true },
  user: { ...ENVELOPE, message: MESSAGE, parent_tool_use_id: true, tool_use_result: true, tool_result_meta: true },
  result: { result: true },
};

const blocksOf = (event: JsonObject): JsonObject[] => (isObject(event.message) && Array.isArray(event.message.content) ? event.message.content.filter(isObject) : []);

/** The error a failed `result` names: its `errors`, else the API's status and the text in the answer's place. */
function errorOf(result: JsonObject): string | null {
  const outOfTurns = result.subtype === TURNS_REACHED;
  if (result.is_error !== true && !outOfTurns) return null;
  if (Array.isArray(result.errors) && result.errors.length > 0) return result.errors.map(String).join("; ");
  const status = result.api_error_status == null ? null : `API error ${String(result.api_error_status)}`;
  return [status, streamText(result.result)].filter((part) => part !== null).join(": ") || (outOfTurns ? "the run reached its turn limit" : null);
}

/** The numbers of a model's usage that describe the model, so they do not add up. */
const MODEL_LIMITS: ReadonlySet<string> = new Set(["contextWindow", "maxOutputTokens"]);

type UsagePerModel = [model: string, usage: JsonObject][];

const perModelOf = (usage: unknown): UsagePerModel => (isObject(usage) ? Object.entries(usage).filter((entry): entry is [string, JsonObject] => isObject(entry[1])) : []);

function addedUsage(held: JsonObject, more: JsonObject): JsonObject {
  const added = Object.entries(more).map(([field, value]) => {
    const before = held[field];
    return [field, typeof value === "number" && typeof before === "number" && !MODEL_LIMITS.has(field) ? before + value : value];
  });
  return { ...held, ...Object.fromEntries(added) };
}

const sumOf = (values: readonly (number | null)[]): number | null => {
  const named = values.filter((value) => value !== null);
  return named.length === 0 ? null : named.reduce((sum, value) => sum + value, 0);
};

/**
 * What the process that wrote `results` used itself, per model, and what that cost. A Claude Code that does not say what
 * each result added gives the conversation's totals alone: a first run's own, and unknown for a run that `continues` one.
 */
function ownUsage(results: readonly JsonObject[], continues: boolean): { perModel: UsagePerModel; cost: number | null } {
  const parts = results.map((result) => result.model_usage_since_last_result).filter(isObject);
  if (parts.length > 0) {
    const models = new Map<string, JsonObject>();
    for (const [model, usage] of parts.flatMap(perModelOf)) models.set(model, addedUsage(models.get(model) ?? {}, usage));
    const perModel = [...models];
    return { perModel, cost: perModel.reduce((sum, [, usage]) => sum + streamCount(usage.costUSD), 0) };
  }
  const last = results.at(-1);
  return continues || last === undefined ? { perModel: [], cost: null } : { perModel: perModelOf(last.modelUsage), cost: streamNumber(last.total_cost_usd) };
}

export class ClaudeRunReader {
  private readonly events = new StreamEvents();
  private readonly calls = new StreamCalls();
  private readonly models = new Set<string>();
  private sessionId: string | null = null;
  private answer: string | null = null;
  private readonly results: JsonObject[] = [];
  private first: string | null = null;
  private last: string | null = null;
  private keySource: string | null | undefined;

  /** `continues` says that the run goes on with an earlier run's conversation. */
  constructor(private readonly continues = false, private readonly now: () => Date = () => new Date()) {}

  read(line: string): boolean {
    const event = streamEventOf(line);
    if (event === null) return false;
    const type = streamText(event.type) ?? "unnamed";
    const subtype = type === "system" ? streamText(event.subtype) : null;
    const kind = subtype === null ? type : `${type}/${subtype}`;
    this.events.add(kind, event, KNOWN[kind]);
    this.sessionId = streamText(event.session_id) ?? this.sessionId;
    this.last = this.now().toISOString();
    this.first ??= this.last;
    // A subagent's messages name the call that started it, and its calls are its own.
    const own = event.parent_tool_use_id == null;
    if (type === "assistant") this.assistant(event, own);
    if (type === "user" && own) for (const block of blocksOf(event)) if (block.type === "tool_result") this.calls.answer(block.tool_use_id, block.content);
    if (type === "result") this.results.push(event);
    if (kind === "system/init") this.keySource = streamText(event.apiKeySource);
    return true;
  }

  apiKeySource(): string | null | undefined {
    return this.keySource;
  }

  private assistant(event: JsonObject, own: boolean): void {
    const model = isObject(event.message) ? streamText(event.message.model) : null;
    if (model !== null && model !== SYNTHETIC_MODEL) this.models.add(model);
    if (!own) return;
    const blocks = blocksOf(event);
    for (const { type, id, name } of blocks) if (type === "tool_use" && typeof name === "string") this.calls.begin(id, name);
    const text = blocks.flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : [])).join("\n");
    if (text !== "") this.answer = text;
  }

  end(): HostRunReading {
    const result = this.results.at(-1) ?? {};
    const totals = isObject(result.usage) ? result.usage : {};
    const { perModel, cost } = ownUsage(this.results, this.continues);
    for (const [model] of perModel) this.models.add(model);
    const serviceTier = streamText(totals.service_tier);
    const region = streamText(totals.inference_geo);
    const usage = perModel.map(([model, tokens]) => {
      const written = streamCount(tokens.cacheCreationInputTokens);
      const cacheWrites = { "5m": streamCount(tokens.cacheCreationEphemeral5mInputTokens), "1h": streamCount(tokens.cacheCreationEphemeral1hInputTokens) };
      return usageOfTotals(
        {
          model,
          tier: totals.speed === "fast" ? "fast" : serviceTier,
          region: region === "global" ? null : region,
          inputTokens: streamCount(tokens.inputTokens),
          outputTokens: streamCount(tokens.outputTokens),
          cacheReadTokens: streamCount(tokens.cacheReadInputTokens),
          cacheWriteTokens: written,
          ...(cacheWrites["5m"] + cacheWrites["1h"] === written ? { cacheWrites } : {}),
        },
        this.first!,
        this.last!,
      );
    });
    const model = mainModelOf(usage) ?? [...this.models][0] ?? null;
    const calls = this.calls.all();
    const status = streamText(result.subtype);
    const error = errorOf(result);
    return {
      report: {
        hostSessionId: this.sessionId,
        models: [...this.models],
        tokens: perModel.map(([model, tokens]) => ({ ...tokens, model })),
        vendorReportedCost: cost === null ? null : { amount: cost, currency: "USD" },
        turns: sumOf(this.results.map(({ num_turns }) => streamNumber(num_turns))),
        durationMs: sumOf(this.results.map(({ duration_ms }) => streamNumber(duration_ms))),
        timeToFirstTokenMs: this.results.map(({ ttft_ms }) => streamNumber(ttft_ms)).find((time) => time !== null) ?? null,
        stopReason: streamText(result.stop_reason),
        status,
        isError: status === TURNS_REACHED ? true : typeof result.is_error === "boolean" ? result.is_error : null,
        error,
        serviceTier,
        ...(this.keySource === undefined ? {} : { apiKeySource: this.keySource }),
        events: this.events.report(),
      },
      answer: streamText(result.result) ?? this.answer,
      model,
      // The result names a provider beside each model's tokens; the key source, the tier and the region it also names are none.
      provider: streamText(perModel.find(([name]) => name === model)?.[1].provider),
      usage: usage.length === 0 ? null : usage,
      tools: this.first === null ? null : toolCountsOf(calls),
      nestedTools: null,
      ...(status === BUDGET_REACHED ? { stop: { cause: "max_budget" as const, detail: error ?? "the run reached its spending limit" } } : {}),
      ...(status === TURNS_REACHED ? { stop: { cause: "max_turns" as const, detail: error! } } : {}),
    };
  }
}
