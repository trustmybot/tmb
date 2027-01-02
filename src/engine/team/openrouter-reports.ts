// What OpenRouter reports of each request it served: who served it, at what real cost and how it went. Nothing here throws, and the key
// stands in no answer, as it is taken out of the text of each one and a failure is told in tmb's own words.
import { isObject, REMOVED } from "../platform/index.ts";
import type { NewRequestReport } from "../record/index.ts";
import { OPENROUTER } from "../workspace/index.ts";
import { timeLimit } from "./local-details.ts";
import type { LocalServerFetch } from "./local-server.ts";

/** The provider these reports are recorded under. */
export { OPENROUTER };
/** How long one request to OpenRouter may take. */
export const OPENROUTER_REQUEST_MS = 5_000;
/** The quantization of a request that was looked up and could not be told. */
export const UNKNOWN_QUANTIZATION = "unknown";
const API = "https://openrouter.ai/api/v1";

/** A report that still lacks its run and the id the record holds its request by. */
export type OpenRouterReport = Omit<NewRequestReport, "runId" | "requestId">;
/** `not_yet`: a report exists only some seconds after its request was answered, so the caller asks again later. */
export type OpenRouterAnswer = { readonly is: "report"; readonly report: OpenRouterReport } | { readonly is: "not_yet" } | { readonly is: "key_refused" } | { readonly is: "failed"; readonly why: string };

/** A company's offer of a model, one per tier where it has several. */
type Endpoint = { readonly company: string | null; readonly tag: string; readonly quantization: string };
type Reply = { readonly status: number; readonly body: unknown } | { readonly why: string };

const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);
const amountOf = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const wholeOf = (value: unknown): number | null => {
  const amount = amountOf(value);
  return amount === null ? null : Math.round(amount);
};
const timeOf = (value: unknown): string | null => {
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

/** The attempts at serving a request, which OpenRouter gives as a list or as the JSON text of one. */
function attemptsIn(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * What a request really cost: OpenRouter's own charge, and what the serving company charges the user's own key with it, which is 0 on
 * OpenRouter's credit. Null when OpenRouter's charge is not said.
 */
function costOf({ total_cost, upstream_inference_cost }: Record<string, unknown>): number | null {
  const charged = amountOf(total_cost);
  return charged === null ? null : charged + (amountOf(upstream_inference_cost) ?? 0);
}

function reportOf(providerRequestId: string, data: Record<string, unknown>): OpenRouterReport {
  const {
    id: _id, created_at, model, provider_name, upstream_id, service_tier, finish_reason, native_finish_reason, data_region, latency, generation_time,
    native_tokens_prompt, native_tokens_completion, native_tokens_reasoning, native_tokens_cached, provider_responses, ...others
  } = data;
  const attempts = attemptsIn(provider_responses);
  return {
    provider: OPENROUTER,
    providerRequestId,
    servedBy: textOf(provider_name),
    model: textOf(model),
    upstreamId: textOf(upstream_id),
    tier: textOf(service_tier),
    region: textOf(data_region),
    costUsd: costOf(data),
    inputTokens: wholeOf(native_tokens_prompt),
    outputTokens: wholeOf(native_tokens_completion),
    reasoningTokens: wholeOf(native_tokens_reasoning),
    cacheReadTokens: wholeOf(native_tokens_cached),
    firstTokenMs: wholeOf(latency),
    generationMs: wholeOf(generation_time),
    finishReason: textOf(finish_reason),
    nativeFinishReason: textOf(native_finish_reason),
    attempts: attempts?.length ?? null,
    madeAt: timeOf(created_at),
    details: { ...others, ...(attempts === null ? {} : { provider_responses: attempts }) },
  };
}

function endpointsIn(body: unknown): Endpoint[] | null {
  const data = isObject(body) ? body.data : null;
  const list = isObject(data) ? data.endpoints : null;
  if (!Array.isArray(list)) return null;
  return list.filter(isObject).map(({ provider_name, tag, quantization }) => ({ company: textOf(provider_name), tag: textOf(tag) ?? "", quantization: textOf(quantization) ?? UNKNOWN_QUANTIZATION }));
}

/** The one quantization of all the endpoints that may have served the request, else `unknown`. */
function quantizationAmong(endpoints: readonly Endpoint[], { servedBy = null, tier = null }: Pick<OpenRouterReport, "servedBy" | "tier">): string {
  const ofCompany = endpoints.filter(({ company }) => company !== null && company === servedBy);
  const ofTier = tier === null ? [] : ofCompany.filter(({ tag }) => tag.endsWith(`/${tier}`));
  const [only, ...others] = new Set((ofTier.length > 0 ? ofTier : ofCompany).map(({ quantization }) => quantization));
  return only === undefined || others.length > 0 ? UNKNOWN_QUANTIZATION : only;
}

/** Asks OpenRouter for the reports of requests made with one key. */
export class OpenRouterReports {
  readonly #key: string;
  readonly #fetch: LocalServerFetch;
  readonly #requestMs: number;
  readonly #stop: AbortSignal | undefined;
  readonly #endpoints = new Map<string, Promise<Endpoint[] | null>>();

  /** `stop` ends the requests under way and lets no later one reach OpenRouter. */
  constructor(key: string, options: { readonly fetch?: LocalServerFetch; readonly requestMs?: number; readonly stop?: AbortSignal } = {}) {
    this.#key = key;
    this.#fetch = options.fetch ?? fetch;
    this.#requestMs = options.requestMs ?? OPENROUTER_REQUEST_MS;
    this.#stop = options.stop;
  }

  /** The report of the request OpenRouter itself names `providerRequestId`, its generation id, its quantization not looked up. */
  async reportOf(providerRequestId: string): Promise<OpenRouterAnswer> {
    const reply = await this.#ask(`/generation?id=${encodeURIComponent(providerRequestId)}`, { authorization: `Bearer ${this.#key}` });
    if ("why" in reply) return { is: "failed", why: reply.why };
    if (reply.status === 404) return { is: "not_yet" };
    if (reply.status === 401 || reply.status === 403) return { is: "key_refused" };
    if (reply.status !== 200) return { is: "failed", why: `OpenRouter answered with HTTP ${reply.status}` };
    const data = isObject(reply.body) ? reply.body.data : null;
    return isObject(data) ? { is: "report", report: reportOf(providerRequestId, data) } : { is: "failed", why: "OpenRouter's answer holds no report" };
  }

  /**
   * The quantization a reported request was served at, `unknown` when its company's endpoints do not tell it, and null when they could
   * not be read. `model` is the id to look the endpoints up by, `<maker>/<model>`; each is asked for once.
   */
  async quantizationOf(report: Pick<OpenRouterReport, "servedBy" | "tier" | "model">, model: string | null = report.model ?? null): Promise<string | null> {
    if (model === null) return null;
    const asked = this.#endpoints.get(model) ?? this.#endpointsOf(model);
    this.#endpoints.set(model, asked);
    const endpoints = await asked;
    return endpoints === null ? null : quantizationAmong(endpoints, report);
  }

  async #endpointsOf(model: string): Promise<Endpoint[] | null> {
    const [maker, name, ...rest] = model.split("/");
    if (!maker || !name || rest.length > 0) return null;
    const reply = await this.#ask(`/models/${encodeURIComponent(maker)}/${encodeURIComponent(name)}/endpoints`);
    return "why" in reply || reply.status !== 200 ? null : endpointsIn(reply.body);
  }

  /** One answer; `body` is undefined when it is no JSON. A redirect is not followed, so the key goes to OpenRouter alone. */
  async #ask(path: string, headers: Record<string, string> = {}): Promise<Reply> {
    const limit = timeLimit(this.#requestMs);
    const signal = this.#stop === undefined ? limit.signal : AbortSignal.any([limit.signal, this.#stop]);
    const answer = async (): Promise<Reply> => {
      const response = await this.#fetch(`${API}${path}`, { method: "GET", headers, redirect: "manual", signal });
      if (response.status !== 200) return { status: response.status, body: undefined };
      return { status: 200, body: jsonIn(this.#withoutKey(await response.text())) };
    };
    try {
      return (await Promise.race([answer(), limit.over])) ?? { why: `OpenRouter did not answer within ${this.#requestMs} ms` };
    } catch {
      return { why: "OpenRouter could not be reached" };
    } finally {
      limit.stop();
    }
  }

  #withoutKey(text: string): string {
    return this.#key === "" ? text : text.replaceAll(this.#key, REMOVED);
  }
}

function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
