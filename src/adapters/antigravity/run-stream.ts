// What `agy --print --output-format stream-json` reports of its run, read from agy 1.6.2's own output: one JSON event
// per line, an `init`, the steps of the conversation and a `result`. Its input leaves out the cached tokens, its
// output holds the thinking, and it names no cost. It gives the tokens as totals, with the size of no one prompt, so
// their split comes from the run's transcript alone.
import type { HostRunReading, ModelRequest, ModelUsage, RequestReading } from "../../engine/index.ts";
import { isObject, type JsonObject, type KnownFields, StreamCalls, streamCount, StreamEvents, streamEventOf, streamNumber, streamText, toolCountsOf } from "../common/index.ts";
import { toolNameOf } from "./transcript.ts";

const SUCCEEDED = "SUCCESS";
const COUNTERS = ["input_tokens", "output_tokens", "thinking_tokens", "cache_read_tokens", "total_tokens"] as const;

/** The record's classes of the tokens agy reports. */
const tokensOf = (tokens: JsonObject) => ({ inputTokens: streamCount(tokens.input_tokens), outputTokens: streamCount(tokens.output_tokens), cacheReadTokens: streamCount(tokens.cache_read_tokens), cacheWriteTokens: 0 });
const TOKENS = ["inputTokens", "outputTokens", "cacheReadTokens"] as const;

/** The fields left out of the report for each event this reader knows; any other event is kept as read. */
const KNOWN: Readonly<Record<string, KnownFields>> = {
  step_update: {
    event: true,
    step_update: { conversation_id: true, step_index: true, state: true, step_type: true, tool_name: true, tool_info: true, text_delta: true, duration_seconds: true, usage: true },
  },
  result: { result: { response: true } },
};

/**
 * The actions agy refused in a run that then gave no answer, in agy's own words; null when it answered or refused none.
 * agy's changelog names `denied_actions` in the JSON output, whose fields its docs give the stream's `result` too
 * (docs/cli/headless, read 2026-12-24); neither gives the shape of an entry, so each is told as read.
 */
function deniedWithNoAnswer(result: JsonObject): string | null {
  const denied = [result.denied_actions ?? []].flat();
  if (denied.length === 0 || streamText(result.response) !== null) return null;
  return `agy denied ${denied.map((action) => (typeof action === "string" ? action : JSON.stringify(action))).join(", ")} and the run gave no answer`;
}

export class AntigravityRunReader {
  private readonly events = new StreamEvents();
  private readonly calls = new StreamCalls();
  private readonly stepUsage = new Map<unknown, JsonObject>();
  private conversationId: string | null = null;
  private model: string | null = null;
  private result: JsonObject | null = null;
  private answer = "";
  private answerStep: unknown = null;
  private first: string | null = null;
  private last: string | null = null;

  constructor(private readonly now: () => Date = () => new Date()) {}

  read(line: string): boolean {
    const event = streamEventOf(line);
    if (event === null) return false;
    this.last = this.now().toISOString();
    this.first ??= this.last;
    const kind = streamText(event.event) ?? "unnamed";
    this.events.add(kind, event, KNOWN[kind]);
    const body = isObject(event[kind]) ? event[kind] : {};
    this.conversationId = streamText(event.conversation_id) ?? streamText(body.conversation_id) ?? this.conversationId;
    if (kind === "init") this.model = streamText(body.model);
    if (kind === "step_update") this.step(body);
    if (kind === "result") this.result = body;
    return true;
  }

  /** One step of the conversation, told more than once while it runs. */
  private step(step: JsonObject): void {
    const id = step.step_index;
    if (isObject(step.usage)) this.stepUsage.set(id, step.usage);
    if (typeof step.text_delta === "string") {
      this.answer = this.answerStep === id ? this.answer + step.text_delta : step.text_delta;
      this.answerStep = id;
    }
    if (step.step_type !== "tool") return;
    const info = isObject(step.tool_info) ? step.tool_info : {};
    const name = toolNameOf({ name: info.name ?? step.tool_name, args: info.parameters });
    if (name === null) return;
    this.calls.begin(id, name);
    if (info.output !== undefined) this.calls.answer(id, info.output);
  }

  /** The run's tokens: the result's, or the sum of its steps' when the run ended without one. */
  private tokens(): JsonObject | null {
    if (isObject(this.result?.usage)) return this.result.usage;
    if (this.stepUsage.size === 0) return null;
    return Object.fromEntries(COUNTERS.map((key) => [key, [...this.stepUsage.values()].reduce((sum, usage) => sum + streamCount(usage[key]), 0)]));
  }

  /**
   * The steps' requests, as each step that reports tokens is one, when they add up to `usage`; null when they do not or the run named no model.
   * The output names no response, so a request goes by its conversation and step here, and by its response in the conversation's transcript.
   */
  private requests(usage: ModelUsage): ModelRequest[] | null {
    const { conversationId, model } = this;
    if (conversationId === null || model === null) return null;
    const requests = [...this.stepUsage].map(([step, tokens]): ModelRequest => ({
      id: `${conversationId}/step ${step}`,
      model,
      last: null,
      request: { firstUsedAt: null, tier: null, region: null, promptOver: null, promptUpTo: null, ...tokensOf(tokens) },
    }));
    return TOKENS.every((key) => requests.reduce((sum, { request }) => sum + request[key], 0) === usage[key]) ? requests : null;
  }

  end(): HostRunReading & Pick<RequestReading, "requests"> {
    const { model } = this;
    const result = this.result ?? {};
    const tokens = this.tokens();
    const status = streamText(result.status);
    const seconds = streamNumber(result.duration_seconds);
    const denied = deniedWithNoAnswer(result);
    const usage = tokens === null ? null : { model, ...tokensOf(tokens), firstUsedAt: this.first!, lastUsedAt: this.last! };
    const requests = usage === null || model === null ? null : this.requests({ ...usage, model });
    const isError = denied !== null ? true : status === null ? null : status !== SUCCEEDED;
    return {
      report: {
        hostSessionId: this.conversationId,
        models: model === null ? [] : [model],
        tokens: tokens === null ? [] : [{ ...tokens, model }],
        vendorReportedCost: null,
        turns: streamNumber(result.num_turns),
        durationMs: seconds === null ? null : Math.round(seconds * 1000),
        timeToFirstTokenMs: null,
        stopReason: streamText(result.stop_reason),
        status,
        isError,
        error: isError === true ? ([streamText(result.error), denied].filter((part) => part !== null).join("; ") || streamText(result.response)) : null,
        serviceTier: null,
        events: this.events.report(),
      },
      answer: streamText(result.response) ?? streamText(this.answer),
      model,
      provider: null,
      usage: usage === null ? null : [usage],
      ...(requests === null ? {} : { requests }),
      tools: this.first === null ? null : toolCountsOf(this.calls.all()),
      nestedTools: null,
    };
  }
}
