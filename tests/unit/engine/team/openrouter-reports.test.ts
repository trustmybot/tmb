// What tmb asks OpenRouter about the requests it served, from a stand-in fetch that answers in the shape of OpenRouter's API.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type LocalServerFetch, OpenRouterReports } from "../../../../src/engine/index.ts";

setDefaultTimeout(30_000);

const KEY = "made-up-key-for-this-test";
const DATED = "qwen/qwen4-35b-a3b-20261203";
const ENDPOINTS = `https://openrouter.ai/api/v1/models/${DATED}/endpoints`;

const ATTEMPTS = [{ endpoint_id: "e1", provider_name: "Novita", status: 429, latency: 20 }, { endpoint_id: "e2", provider_name: "Morph", status: 200, latency: 310 }];
const DATA = {
  id: "gen-1", created_at: "2026-12-31T10:00:00.123456789Z", model: DATED, provider_name: "Morph", upstream_id: "up-1", service_tier: "flex",
  finish_reason: "tool_calls", native_finish_reason: "tool_use", data_region: "global", latency: 310.4, generation_time: 2_000,
  native_tokens_prompt: 1_000, native_tokens_completion: 200, native_tokens_reasoning: 50, native_tokens_cached: 0, total_cost: 0.00125,
  cache_discount: null, upstream_inference_cost: 0.0025, is_byok: true, session_id: "s", api_type: "completions", provider_responses: ATTEMPTS,
};

type Asked = { url: string; init: RequestInit };
function client(answer: (asked: Asked) => Response | Promise<Response>, requestMs?: number) {
  const asked: Asked[] = [];
  const fetch: LocalServerFetch = async (url, init = {}) => {
    asked.push({ url, init });
    return answer({ url, init });
  };
  return { asked, reports: new OpenRouterReports(KEY, { fetch, ...(requestMs === undefined ? {} : { requestMs }) }) };
}

describe("the report of a request", () => {
  test("holds each field, and the key goes in its header alone", async () => {
    const { asked, reports } = client(() => Response.json({ data: DATA }));
    expect(await reports.reportOf("gen-1")).toEqual({
      is: "report",
      report: {
        provider: "openrouter", providerRequestId: "gen-1", servedBy: "Morph", model: DATED, upstreamId: "up-1", tier: "flex", region: "global", costUsd: 0.00375,
        inputTokens: 1_000, outputTokens: 200, reasoningTokens: 50, cacheReadTokens: 0, firstTokenMs: 310, generationMs: 2_000,
        finishReason: "tool_calls", nativeFinishReason: "tool_use", attempts: 2, madeAt: "2026-12-31T10:00:00.123Z",
        details: { total_cost: 0.00125, cache_discount: null, upstream_inference_cost: 0.0025, is_byok: true, session_id: "s", api_type: "completions", provider_responses: ATTEMPTS },
      },
    });
    expect(asked.map(({ url }) => url)).toEqual(["https://openrouter.ai/api/v1/generation?id=gen-1"]);
    expect(asked[0]!.init).toMatchObject({ method: "GET", redirect: "manual", headers: { authorization: `Bearer ${KEY}` } });
  });

  test.each([
    ["the normal cost alone on OpenRouter's credit, whose parts are not added", { total_cost: 0.00134955, usage: 0.00134955, is_byok: false, upstream_inference_cost: 0, upstream_inference_prompt_cost: 0.00131805, upstream_inference_completions_cost: 0.0000315 }, 0.00134955],
    ["the total when nothing is said of the company's charge", { total_cost: 0.5, upstream_inference_cost: null }, 0.5],
    ["the company's charge when OpenRouter's is 0", { total_cost: 0, upstream_inference_cost: 0.25 }, 0.25],
    ["null with no total, whatever the company charged", { upstream_inference_cost: 0.25 }, null],
  ])("costs %s", async (_, costs, costUsd) => {
    const { reports } = client(() => Response.json({ data: costs }));
    expect(await reports.reportOf("gen-1")).toMatchObject({ report: { costUsd, details: costs } });
  });

  test("reads attempts given as a JSON text, and leaves null what is null, absent or no value of its kind", async () => {
    const asText = client(() => Response.json({ data: { ...DATA, provider_responses: JSON.stringify(ATTEMPTS) } }));
    expect(await asText.reports.reportOf("gen-1")).toMatchObject({ report: { attempts: 2, details: { provider_responses: ATTEMPTS } } });
    const bare = client(() => Response.json({ data: { id: "gen-1", total_cost: null, latency: "fast", created_at: "soon", provider_responses: "{" } }));
    const answer = await bare.reports.reportOf("gen-1");
    if (answer.is !== "report") throw new Error(answer.is);
    const { provider, providerRequestId, details, ...fields } = answer.report;
    expect([provider, providerRequestId, details]).toEqual(["openrouter", "gen-1", { total_cost: null }]);
    expect(new Set(Object.values(fields))).toEqual(new Set([null]));
  });

  test.each<[string, () => Response | Promise<Response>, object]>([
    ["404 is not yet", () => new Response("", { status: 404 }), { is: "not_yet" }],
    ["401 is a refused key", () => new Response(KEY, { status: 401 }), { is: "key_refused" }],
    ["403 is a refused key", () => new Response(KEY, { status: 403 }), { is: "key_refused" }],
    ["429 is a failure", () => new Response(KEY, { status: 429 }), { is: "failed", why: "OpenRouter answered with HTTP 429" }],
    ["a redirect is a failure", () => Response.redirect("https://example.test/", 302), { is: "failed", why: "OpenRouter answered with HTTP 302" }],
    ["no JSON is a failure", () => new Response(`<p>${KEY}</p>`), { is: "failed", why: "OpenRouter's answer holds no report" }],
    ["JSON with no data is a failure", () => Response.json({ error: KEY }), { is: "failed", why: "OpenRouter's answer holds no report" }],
    ["a throw is a failure", () => Promise.reject(new Error(`bad header Bearer ${KEY}`)), { is: "failed", why: "OpenRouter could not be reached" }],
  ])("%s", async (_, answer, expected) => {
    expect(await client(answer).reports.reportOf("gen-1")).toEqual(expected as never);
  });

  test("ends at its time limit, also when the answer's text never ends", async () => {
    const late = { is: "failed" as const, why: "OpenRouter did not answer within 20 ms" };
    expect(await client(() => new Promise(() => {}), 20).reports.reportOf("gen-1")).toEqual(late);
    expect(await client(() => new Response(new ReadableStream({})), 20).reports.reportOf("gen-1")).toEqual(late);
  });

  test("an answer that repeats the key loses it, and the client does not show it", async () => {
    const { reports } = client(() => Response.json({ data: { ...DATA, upstream_id: `x ${KEY}`, note: [KEY] } }));
    expect(JSON.stringify(await reports.reportOf("gen-1"))).not.toContain(KEY);
    expect(Bun.inspect(reports) + JSON.stringify(reports)).not.toContain(KEY);
  });
});

describe("the quantization of a request", () => {
  const endpoint = (provider_name: string, tag: string, quantization: string | null) => ({ provider_name, tag, quantization });
  const LIST = [
    endpoint("Morph", "morph", "fp8"), endpoint("Morph", "morph/other", "fp8"),
    endpoint("PrimeIntellect", "primeintellect", "fp16"), endpoint("PrimeIntellect", "primeintellect/flex", "int4"),
    endpoint("Split", "split/a", "fp8"), endpoint("Split", "split/b", null),
    endpoint("Silent", "silent", "unknown"),
  ];
  const found = (servedBy: string | null, tier: string | null = null) =>
    client(() => Response.json({ data: { endpoints: LIST } })).reports.quantizationOf({ servedBy, tier, model: DATED });

  test.each<[string, string | null, string | null, string]>([
    ["the one value of the company's endpoints", "Morph", "default", "fp8"],
    ["that of the tier's endpoint where the tier picks one out", "PrimeIntellect", "flex", "int4"],
    ["unknown when a tier picks none and they differ", "PrimeIntellect", "default", "unknown"],
    ["unknown when they differ and no tier is said", "PrimeIntellect", null, "unknown"],
    ["unknown when one does not say", "Split", null, "unknown"],
    ["unknown when it is unknown", "Silent", null, "unknown"],
    ["unknown when no endpoint is the company's", "Nobody", null, "unknown"],
    ["unknown when the report names no company", null, null, "unknown"],
  ])("is %s", async (_, servedBy, tier, expected) => {
    expect(await found(servedBy, tier)).toBe(expected);
  });

  test("is asked for once per model, without the key", async () => {
    const { asked, reports } = client(() => Response.json({ data: { endpoints: LIST } }));
    const morph = { servedBy: "Morph", tier: null, model: DATED };
    expect(await Promise.all([reports.quantizationOf(morph), reports.quantizationOf(morph)])).toEqual(["fp8", "fp8"]);
    expect(await reports.quantizationOf({ ...morph, servedBy: "Silent" })).toBe("unknown");
    expect(asked.map(({ url }) => url)).toEqual([ENDPOINTS]);
    expect(JSON.stringify(asked)).not.toContain(KEY);
    await reports.quantizationOf(morph, "qwen/qwen4-35b-a3b");
    expect(asked.at(-1)!.url).toBe("https://openrouter.ai/api/v1/models/qwen/qwen4-35b-a3b/endpoints");
  });

  test("is null when it was not looked up", async () => {
    const report = { servedBy: "Morph", tier: null, model: DATED };
    for (const answer of [() => new Response("", { status: 404 }), () => Response.json({}), () => Promise.reject(new Error("offline"))]) expect(await client(answer).reports.quantizationOf(report)).toBeNull();
    const { asked, reports } = client(() => Response.json({}));
    for (const model of [null, "no-maker", "a/b/c"]) expect(await reports.quantizationOf({ ...report, model })).toBeNull();
    expect(asked).toEqual([]);
  });
});
