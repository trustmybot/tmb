// What tmb reads of a local model server around a run, from stand-in servers that answer in the shape of each server's docs.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { BULK_MEMBERS, LOCAL_DETAILS_ROUND_MS, LocalServerDetails, type LocalServerFetch, SERVER_ANSWER_MAX_BYTES } from "../../../../src/engine/index.ts";

setDefaultTimeout(30_000);

type Asked = { method: string; path: string; query: string; headers: Record<string, string>; body: string };
type Answer = unknown | ((asked: Asked) => Response | Promise<Response>);
type Routes = Record<string, Answer>;

const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

/** A stand-in that answers each path of `routes` and 404 for any other; `routes` may change between the rounds. */
function standIn(routes: Routes) {
  const asked: Asked[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { pathname, search } = new URL(request.url);
      const seen = { method: request.method, path: pathname, query: search, headers: Object.fromEntries(request.headers), body: await request.text() };
      asked.push(seen);
      const answer = routes[pathname];
      if (answer === undefined) return new Response("not found", { status: 404 });
      if (typeof answer === "function") return (answer as (asked: Asked) => Response)(seen);
      return typeof answer === "string" ? new Response(answer) : Response.json(answer);
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, asked, routes, stop: () => server.stop(true) };
}

type Options = ConstructorParameters<typeof LocalServerDetails>[2];
async function detailsOf(url: string, model: string, { between, ...options }: Options & { between?: () => unknown } = {}) {
  const details = new LocalServerDetails(url, model, options);
  await details.askBefore();
  await between?.();
  await details.askAfter();
  return details.found();
}

const ollama = (): Routes => ({
  "/api/version": { version: "0.40.8" },
  "/v1/models": { object: "list", data: [{ id: "gpt-oss:20b", object: "model", owned_by: "library" }] },
  "/api/tags": {
    models: [
      { name: "other:7b", model: "other:7b", size: 5, digest: "bb", details: { format: "gguf", quantization_level: "Q8_0" } },
      { name: "gpt-oss:20b", model: "gpt-oss:20b", size: 13_780_173_839, digest: "aa".repeat(32), details: { format: "gguf", family: "gptoss", parameter_size: "20.9B", quantization_level: "MXFP4" } },
    ],
  },
  "/api/ps": { models: [{ name: "other:7b", size: 10, size_vram: 1, context_length: 1 }, { name: "gpt-oss:20b", size: 16_000, size_vram: 12_000, context_length: 65_536, runner: "ollama" }] },
  "/api/show": {
    license: "BULK",
    modelfile: "BULK",
    template: "BULK",
    system: "BULK",
    parameters: 'temperature                    1\ntop_k                          40\nstop                           "<|end|>"\nstop                           "<|return|>"',
    details: { format: "gguf", family: "gptoss", parameter_size: "20.9B", quantization_level: "MXFP4" },
    model_info: { "general.architecture": "gptoss", "gptoss.context_length": 131_072, "tokenizer.ggml.tokens": ["BULK"], "tokenizer.chat_template": "BULK" },
    capabilities: ["completion", "tools"],
  },
});

const lmStudioModel = {
  type: "llm",
  key: "openai/gpt-oss-20b",
  architecture: "gpt_oss",
  quantization: { name: "4bit", bits_per_weight: 4 },
  size_bytes: 12_100_000_000,
  params_string: "20B",
  max_context_length: 131_072,
  format: "mlx",
  loaded_instances: [{ id: "openai/gpt-oss-20b", config: { context_length: 32_768 } }],
};

const llamaMetrics = (promptTokens: number, promptSeconds: number, tokens: number, seconds: number) =>
  `# HELP llamacpp:prompt_tokens_total Number of prompt tokens processed.\n# TYPE llamacpp:prompt_tokens_total counter\nllamacpp:prompt_tokens_total ${promptTokens}\nllamacpp:prompt_seconds_total ${promptSeconds}\nllamacpp:tokens_predicted_total ${tokens}\nllamacpp:tokens_predicted_seconds_total ${seconds}\nllamacpp:requests_processing 0\n`;
const llama = (): Routes => ({
  "/v1/models": { models: [{ name: "qwen.gguf" }], object: "list", data: [{ id: "qwen.gguf", owned_by: "llamacpp", meta: { n_ctx_train: 40_960, n_params: 8_190_735_360, size: 5_021_000_000, ftype: "Q4_K - Medium" } }] },
  "/props": { build_info: "b9012-abc1234", model_ftype: "Q4_K - Medium", chat_template: "BULK", default_generation_settings: { n_ctx: 16_384, params: { temperature: 0.8, top_k: 40 } } },
  "/metrics": llamaMetrics(100, 1, 50, 2),
});

const vllmMetrics = (scale: number) =>
  ["prompt_tokens_total", "request_prefill_time_seconds_sum", "generation_tokens_total", "request_decode_time_seconds_sum"]
    .flatMap((name, index) => [`vllm:${name}{engine="0",model_name="Qwen/Qwen3-8B"} ${[1000, 1, 200, 4][index]! * scale}`, `vllm:${name}{engine="0",model_name="other"} 7e+09`])
    .join("\n");
const vllm = (): Routes => ({
  "/version": { version: "0.21.0" },
  "/v1/models": { object: "list", data: [{ id: "Qwen/Qwen3-8B", owned_by: "vllm", root: "Qwen/Qwen3-8B", max_model_len: 40_960 }] },
  "/metrics": vllmMetrics(1),
});

const SPEED_UNKNOWN = { readTokensPerSecond: null, writeTokensPerSecond: null };
const NOTHING_REPORTED = { server: null, serverVersion: null, serverEngine: null, contextWindow: null, sampling: null, gpuShare: null, ...SPEED_UNKNOWN };

describe("each server's own fields", () => {
  test("Ollama: the file, the version, and how the model was loaded after the run", async () => {
    const { url, asked } = standIn(ollama());
    const { build, run } = await detailsOf(url, "gpt-oss:20b");
    expect(build).toEqual({ digest: "aa".repeat(32), quantization: "MXFP4", format: "gguf", sizeBytes: 13_780_173_839, parameterSize: "20.9B", architecture: "gptoss", maxContext: 131_072 });
    expect(run).toMatchObject({ server: "Ollama", serverVersion: "0.40.8", serverEngine: "ollama", serverAddress: url, contextWindow: 65_536, gpuShare: 0.75, sampling: { temperature: 1, top_k: 40, stop: ["<|end|>", "<|return|>"] }, ...SPEED_UNKNOWN });
    expect(run.chip === null || typeof run.chip === "string").toBe(true);
    expect(run).toMatchObject({ memoryBytes: expect.any(Number), os: expect.any(String) });
    expect(run.serverAnswer).toMatchObject({ before: { "/api/tags": { models: [{ name: "gpt-oss:20b" }] } }, after: { "/api/ps": { models: [{ name: "gpt-oss:20b" }] } } });
    expect(JSON.stringify(run.serverAnswer)).not.toContain("other:7b");
    expect([...new Set(asked.filter(({ method }) => method !== "GET").map(({ method, path }) => `${method} ${path}`))]).toEqual(["POST /api/show"]);
  });

  test("Ollama: a name without a tag is its :latest", async () => {
    const { url } = standIn({ "/api/version": { version: "1" }, "/api/tags": { models: [{ name: "qwen3:8b", digest: "bb" }, { name: "qwen3:latest", digest: "cc" }] } });
    expect((await detailsOf(url, "qwen3")).build).toEqual({ digest: "cc" });
  });

  test("Ollama: a model that is not loaded has no context, share or engine", async () => {
    const { url } = standIn({ ...ollama(), "/api/ps": { models: [] } });
    expect((await detailsOf(url, "gpt-oss:20b")).run).toMatchObject({ server: "Ollama", serverEngine: null, contextWindow: null, gpuShare: null });
  });

  test("LM Studio: the file and the context of the loaded instance, with no version, sampling or share", async () => {
    const { url } = standIn({ "/api/v1/models": { models: [{ ...lmStudioModel, key: "other" , loaded_instances: [] }, lmStudioModel] } });
    const { build, run } = await detailsOf(url, "openai/gpt-oss-20b");
    expect(build).toEqual({ quantization: "4bit", format: "mlx", sizeBytes: 12_100_000_000, parameterSize: "20B", architecture: "gpt_oss", maxContext: 131_072 });
    expect(run).toMatchObject({ ...NOTHING_REPORTED, server: "LM Studio", contextWindow: 32_768 });
  });

  test("LM Studio: two loaded instances with different contexts leave it unknown", async () => {
    const loaded_instances = [{ id: "a", config: { context_length: 1000 } }, { id: "b", config: { context_length: 2000 } }];
    const { url } = standIn({ "/api/v1/models": { models: [{ ...lmStudioModel, loaded_instances }] } });
    expect((await detailsOf(url, "openai/gpt-oss-20b")).run.contextWindow).toBeNull();
  });

  test("LM Studio before its v1 list: what the older list says", async () => {
    const { url } = standIn({ "/api/v0/models": { data: [{ id: "qwen3-8b", arch: "qwen3", compatibility_type: "gguf", quantization: "Q4_K_M", state: "loaded", max_context_length: 40_960 }] } });
    const { build, run } = await detailsOf(url, "qwen3-8b");
    expect(build).toEqual({ quantization: "Q4_K_M", format: "gguf", architecture: "qwen3", maxContext: 40_960 });
    expect(run).toMatchObject({ ...NOTHING_REPORTED, server: "LM Studio" });
  });

  test("llama.cpp: the file, the settings and the speed, and no request may load a model", async () => {
    const { url, routes, asked } = standIn(llama());
    const { build, run } = await detailsOf(url, "qwen.gguf", { between: () => (routes["/metrics"] = llamaMetrics(1100, 3, 350, 12)) });
    expect(build).toEqual({ quantization: "Q4_K - Medium", format: "gguf", sizeBytes: 5_021_000_000, parameterSize: "8190735360", maxContext: 40_960 });
    expect(run).toMatchObject({ server: "llama.cpp", serverVersion: "b9012-abc1234", contextWindow: 16_384, sampling: { temperature: 0.8, top_k: 40 }, gpuShare: null, readTokensPerSecond: 500, writeTokensPerSecond: 30 });
    expect(run.serverAnswer).toMatchObject({ before: { "/metrics": { "llamacpp:prompt_tokens_total": 100 } } });
    expect(JSON.stringify(run.serverAnswer)).not.toContain("requests_processing");
    const naming = asked.filter(({ path }) => path === "/props" || path === "/metrics");
    expect(naming).toHaveLength(4);
    for (const { query } of naming) expect(query).toBe("?model=qwen.gguf&autoload=false");
  });

  test("a llama.cpp router that loads the model for the run tells of its file only after it", async () => {
    const listed = { data: [{ id: "qwen.gguf", owned_by: "llamacpp" }] };
    const { url, routes } = standIn({ "/v1/models": listed });
    const { build, run } = await detailsOf(url, "qwen.gguf", { between: () => (routes["/props"] = llama()["/props"]) });
    expect(build).toEqual({ quantization: "Q4_K - Medium", format: "gguf" });
    expect(run).toMatchObject({ serverVersion: "b9012-abc1234", contextWindow: 16_384, ...SPEED_UNKNOWN });
  });

  test("vLLM: the version, the context and the speed of this model alone, and no build, as it says nothing of the file", async () => {
    const { url, routes } = standIn(vllm());
    const { build, run } = await detailsOf(url, "Qwen/Qwen3-8B", { between: () => (routes["/metrics"] = vllmMetrics(3)) });
    expect(build).toBeNull();
    expect(run).toMatchObject({ server: "vLLM", serverVersion: "0.21.0", contextWindow: 40_960, sampling: null, gpuShare: null, readTokensPerSecond: 1000, writeTokensPerSecond: 50 });
  });

  test("an unknown server keeps no name, only what its model list says", async () => {
    const { url } = standIn({ "/v1/models": { data: [{ id: "m", owned_by: "someone" }, { id: "n" }] } });
    const { build, run } = await detailsOf(url, "m");
    const answer = { "/v1/models": { data: [{ id: "m", owned_by: "someone" }] } };
    expect(build).toBeNull();
    expect(run).toMatchObject({ ...NOTHING_REPORTED, serverAddress: url, serverAnswer: { before: answer, after: answer } });
  });
});

describe("speed", () => {
  const speedAfter = async (metrics: string | undefined) => {
    const { url, routes } = standIn(llama());
    const { run } = await detailsOf(url, "qwen.gguf", {
      between: () => {
        if (metrics === undefined) delete routes["/metrics"];
        else routes["/metrics"] = metrics;
      },
    });
    return { readTokensPerSecond: run.readTokensPerSecond, writeTokensPerSecond: run.writeTokensPerSecond };
  };

  test("is unknown after a restart, even where one counter has passed its old value", async () => {
    expect(await speedAfter(llamaMetrics(900, 4, 10, 0.5))).toEqual(SPEED_UNKNOWN);
  });

  test("is unknown without counters after the run, and where the seconds did not grow", async () => {
    expect(await speedAfter(undefined)).toEqual(SPEED_UNKNOWN);
    expect(await speedAfter(llamaMetrics(200, 1, 70, 3))).toEqual({ readTokensPerSecond: null, writeTokensPerSecond: 20 });
  });
});

describe("a server that does not answer as it should", () => {
  test("that is slow costs one round's limit at most, and what it did answer is kept", async () => {
    const slow = () => new Promise<Response>(() => {});
    const { url } = standIn({ ...ollama(), "/api/show": slow, "/api/ps": slow });
    const startedAt = performance.now();
    const { build, run } = await detailsOf(url, "gpt-oss:20b", { requestMs: 5_000, roundMs: 400 });
    expect(performance.now() - startedAt).toBeLessThan(4_000);
    expect(build).toMatchObject({ digest: "aa".repeat(32), quantization: "MXFP4" });
    expect(build).not.toHaveProperty("maxContext");
    expect(run).toMatchObject({ server: "Ollama", serverVersion: "0.40.8", contextWindow: null, gpuShare: null });
    expect(LOCAL_DETAILS_ROUND_MS).toBeLessThanOrEqual(5_000);
  });

  test("one slow request ends at its own limit, before the round's", async () => {
    const { url } = standIn({ ...ollama(), "/api/v0/models": () => new Promise<Response>(() => {}) });
    const { run } = await detailsOf(url, "gpt-oss:20b", { requestMs: 300, roundMs: 20_000 });
    expect(run).toMatchObject({ server: "Ollama", contextWindow: 65_536 });
  });

  test("a fetch that ignores its signal is not waited for", async () => {
    const deaf: LocalServerFetch = () => new Promise(() => {});
    expect((await detailsOf("http://127.0.0.1:1", "m", { fetch: deaf, requestMs: 50, roundMs: 100 })).run).toMatchObject({ ...NOTHING_REPORTED, serverAnswer: null });
  });

  test("odd answers leave their fields unknown", async () => {
    const { url } = standIn({
      ...ollama(),
      "/api/tags": { models: [{ name: "gpt-oss:20b", digest: 7, size: "big", details: { quantization_level: "unknown", format: "" } }, null, 3] },
      "/api/ps": { models: [{ name: "gpt-oss:20b", size: 10, size_vram: 20, context_length: -1, runner: {} }] },
      "/api/show": ["no object"],
    });
    const { build, run } = await detailsOf(url, "gpt-oss:20b");
    expect(build).toBeNull();
    expect(run).toMatchObject({ ...NOTHING_REPORTED, server: "Ollama", serverVersion: "0.40.8" });
  });

  test.each([
    ["text that is no JSON", () => new Response("<html>")],
    ["null", () => new Response("null")],
    ["a refusal", () => new Response("{}", { status: 500 })],
    ["an answer nested too deep to read", () => new Response("[".repeat(200_000) + "]".repeat(200_000))],
  ])("%s everywhere is no answer", async (_, answer) => {
    const { url } = standIn(Object.fromEntries(["/v1/models", "/api/version", "/api/v1/models", "/api/v0/models"].map((path) => [path, answer])));
    const { build, run } = await detailsOf(url, "m");
    expect(build).toBeNull();
    expect(run).toMatchObject(NOTHING_REPORTED);
  });

  test("one that is gone after the start keeps what it said before it, and no context or speed", async () => {
    const { url, stop } = standIn(llama());
    const { build, run } = await detailsOf(url, "qwen.gguf", { between: stop });
    expect(build).toMatchObject({ quantization: "Q4_K - Medium" });
    expect(run).toMatchObject({ server: "llama.cpp", serverVersion: "b9012-abc1234", contextWindow: null, ...SPEED_UNKNOWN });
  });

  test("one that first answers after the run is told then", async () => {
    const { url, routes } = standIn({});
    const { build, run } = await detailsOf(url, "gpt-oss:20b", { between: () => Object.assign(routes, ollama()) });
    expect(build).toMatchObject({ digest: "aa".repeat(32) });
    expect(run).toMatchObject({ server: "Ollama", serverVersion: "0.40.8", contextWindow: 65_536 });
  });

  test("a redirect is not followed", async () => {
    const elsewhere = standIn(ollama());
    const { url } = standIn({ "/api/version": () => Response.redirect(`${elsewhere.url}/api/version`, 302) });
    expect((await detailsOf(url, "gpt-oss:20b")).run.server).toBeNull();
    expect(elsewhere.asked).toEqual([]);
  });
});

describe("the server's answer", () => {
  test("holds no bulk text, by this list", async () => {
    expect([...BULK_MEMBERS].sort()).toEqual(["chat_template", "license", "licenses", "modelfile", "system", "template"]);
    const { run } = await detailsOf(standIn(ollama()).url, "gpt-oss:20b");
    expect(run.serverAnswer).toMatchObject({ before: { "/api/show": { model_info: { "general.architecture": "gptoss", "gptoss.context_length": 131_072 } } } });
    const served = JSON.stringify([run.serverAnswer, (await detailsOf(standIn(llama()).url, "qwen.gguf")).run.serverAnswer]);
    expect(served).not.toContain("BULK");
    expect(served).not.toContain("tokenizer.");
  });

  test("over its limit loses its largest members, and names them", async () => {
    const routes = ollama();
    const show = routes["/api/show"] as Record<string, unknown>;
    const { url } = standIn({ ...routes, "/api/show": { ...show, tensors: "x".repeat(SERVER_ANSWER_MAX_BYTES), small: "kept" } });
    const { build, run } = await detailsOf(url, "gpt-oss:20b");
    expect(Buffer.byteLength(JSON.stringify(run.serverAnswer))).toBeLessThanOrEqual(SERVER_ANSWER_MAX_BYTES);
    expect(run.serverAnswer).toMatchObject({ before: { "/api/show": { small: "kept" } }, left_out: ["before /api/show tensors"] });
    expect(build).toMatchObject({ maxContext: 131_072 });
  });

  test("of many small members loses the whole answer to that path, and stays within its limit", async () => {
    const many = Object.fromEntries(Array.from({ length: 20_000 }, (_, index) => [`member-${index}`, index]));
    const { url } = standIn({ ...ollama(), "/api/show": many });
    const { run } = await detailsOf(url, "gpt-oss:20b");
    expect(Buffer.byteLength(JSON.stringify(run.serverAnswer))).toBeLessThanOrEqual(SERVER_ANSWER_MAX_BYTES);
    expect(run.serverAnswer).toMatchObject({ left_out: ["before /api/show"], after: { "/api/ps": {} } });
  });
});

describe("credentials and the computer", () => {
  test("the address loses its user, password, query and fragment, and no request carries them", async () => {
    const { url, asked } = standIn(ollama());
    const { run } = await detailsOf(`${url.replace("//", "//alice:hunter2@")}/?token=query-secret#fragment-secret`, "gpt-oss:20b");
    expect(run).toMatchObject({ server: "Ollama", serverAddress: url });
    for (const secret of ["alice", "hunter2", "query-secret", "fragment-secret"]) expect(JSON.stringify([run, asked])).not.toContain(secret);
    for (const { headers } of asked) expect(Object.keys(headers).filter((name) => !["host", "connection", "content-type", "content-length", "transfer-encoding"].includes(name))).toEqual([]);
  });

  test("a credential in an answer is stored in no field", async () => {
    const routes = ollama();
    const { url } = standIn({
      ...routes,
      "/api/version": { version: "1 from https://bob:pa55word@mirror.example/x" },
      "/api/show": { ...(routes["/api/show"] as object), remote_host: "https://bob:pa55word@mirror.example/v1?token=abcdef", api_key: "plain-secret" },
    });
    const found = await detailsOf(url, "gpt-oss:20b");
    expect(found.run).toMatchObject({ serverVersion: "<removed>" });
    for (const secret of ["bob", "pa55word", "abcdef", "plain-secret"]) expect(JSON.stringify(found)).not.toContain(secret);
  });

  /** Put together here, so no secret scanner reads one in the file. */
  const PLAIN = ["made", "up", "value"].join("-");
  const KEY = ["sk", "ant", "Ab1c".repeat(8)].join("-");
  const BASIC = btoa(["ana", PLAIN].join(":"));

  const foundWith = (shown: object, version = "1") => {
    const routes = ollama();
    return detailsOf(standIn({ ...routes, "/api/version": { version }, "/api/show": { ...(routes["/api/show"] as object), ...shown } }).url, "gpt-oss:20b");
  };

  const expectNowhere = (found: unknown, secret: string) => {
    const stored = JSON.stringify(found);
    const decoded = stored.replace(/(?:%[0-9a-f]{2})+/gi, (encoded) => Buffer.from(encoded.replaceAll("%", ""), "hex").toString());
    for (const text of [stored, decoded]) for (const form of [secret, decodeURIComponent(secret)]) expect(text).not.toContain(form);
  };

  const shownIn = ({ run }: Awaited<ReturnType<typeof foundWith>>) => (run.serverAnswer as { before: Record<string, unknown> }).before["/api/show"];

  const aboutIn = (found: Awaited<ReturnType<typeof foundWith>>) => (shownIn(found) as { about: unknown }).about;

  test.each(["token", "client_secret", "x-api-key", "hfToken", "HF_TOKEN", "apiKey", "APIKey", "apikey", "authtoken", "set-cookie", "dbPassword", "passwd", "key_passphrase", "credential", "awsCredentials", "Proxy-Authorization", "secretAccessKey", "private_key", "api_keys"])(
    "a member named %s is left out at any depth",
    async (name) => {
      const found = await foundWith({ [name]: PLAIN, nested: { list: [{ [name]: { value: PLAIN }, beside: "kept" }] } });
      expect(JSON.stringify(found)).not.toContain(PLAIN);
      expect(found.run.serverAnswer).toMatchObject({ before: { "/api/show": { nested: { list: [{ beside: "kept" }] } } } });
    },
  );

  test("counts of tokens stay", async () => {
    const counts = { max_tokens: 1, n_tokens: 2, total_token_count: 3, prompt_tokens: 4, maxTokens: 5 };
    expect((await foundWith({ counts })).run.serverAnswer).toMatchObject({ before: { "/api/show": { counts } } });
  });

  test.each([true, false, null])("a member with a credential's name that is %p stays", async (add_bos_token) => {
    expect((await foundWith({ add_bos_token })).run.serverAnswer).toMatchObject({ before: { "/api/show": { add_bos_token } } });
  });

  const ENCODED_BASIC = encodeURIComponent(btoa("a?>:made-up?>"));
  const ENCODED_BEARER = ["AbCd12", "FghIj34"].join("%2F");
  test.each([
    [`Authorization: Bearer ${PLAIN}`, PLAIN],
    [`{"h":"bearer ${PLAIN}"}`, PLAIN],
    [`Authorization: Basic ${BASIC}, then more`, BASIC],
    [`Bearer ${KEY}`, KEY],
    [`bEaReR ${PLAIN}`, PLAIN],
    [`bAsIc ${BASIC}`, BASIC],
    [`Bearer: ${PLAIN}`, PLAIN],
    [`Bearer="${PLAIN}"`, PLAIN],
    [`Bearer [${PLAIN}]`, PLAIN],
    [`Bearer <${PLAIN}>`, PLAIN],
    [`Bearer,${PLAIN}`, PLAIN],
    [`Bearer+${PLAIN}`, PLAIN],
    [`Bearer%09${PLAIN}`, PLAIN],
    [`Bearer%2520${PLAIN}`, PLAIN],
    [`Bearer%5C%22${PLAIN}`, PLAIN],
    [`Authorization%3ABearer%20${ENCODED_BEARER}`, ENCODED_BEARER],
    [`Basic ${ENCODED_BASIC}`, ENCODED_BASIC],
    [`Bearer token: ${PLAIN}`, PLAIN],
    [`Basic auth ${PLAIN}`, PLAIN],
    [`Bearer Basic ${BASIC}`, BASIC],
    [`Bearer\n\n${PLAIN}\n${PLAIN}`, PLAIN],
    [`basically a Bearer ${PLAIN}`, PLAIN],
    [`${PLAIN} is the Bearer`, PLAIN],
    [`https://h.example/x?auth=Bearer ${PLAIN}`, PLAIN],
    ["Basic authentication", "authentication"],
  ])("a text or a member's name with an authorization scheme is not stored (%#)", async (text, secret) => {
    const found = await foundWith({ about: { note: text, [text]: 1 } }, text);
    expectNowhere(found, secret);
    expect(found.run.serverVersion).toBe("<removed>");
    expect(aboutIn(found)).toEqual({ note: "<removed>" });
  });

  test("a longer word that starts as a scheme does is none", async () => {
    const note = "basically the same, bearers and basic\u00e9 too";
    expect(shownIn(await foundWith({ note }))).toMatchObject({ note });
  });

  const KEY_LINES = ["MIIEvAb1".repeat(8), "Ab1c".repeat(16), "Ef3g".repeat(16)];
  const SCHEME_KEY_LINES = [KEY_LINES[0]!, `${"Ab1c".repeat(6)}Basic/${"Cd2e".repeat(6)}`, KEY_LINES[2]!];
  const privateKey = (lines: readonly string[]): string => [["-----BEGIN", "PRIVATE", "KEY-----"].join(" "), ...lines, ["-----END", "PRIVATE", "KEY-----"].join(" ")].join("\n");

  test.each([
    ["no scheme", "key: ", KEY_LINES],
    ["a scheme before it", "Bearer ", KEY_LINES],
    ["a scheme's word in its body", "key: ", SCHEME_KEY_LINES],
  ])("a private key over several lines with %s goes whole", async (_, before, lines) => {
    const found = await foundWith({ note: `${before}${privateKey(lines)}\nafter` });
    for (const part of lines.flatMap((line) => line.split("Basic/"))) expectNowhere(found, part);
    expect(shownIn(found)).toMatchObject({ note: "<removed>" });
  });

  test("a credential in a value with a field of its own is stored in none", async () => {
    const text = `x Bearer ${PLAIN} ${KEY}`;
    const details = { format: text, parameter_size: text, quantization_level: text };
    const served = {
      "/api/version": { version: text },
      "/api/tags": { models: [{ name: "m:1", digest: text, details }] },
      "/api/show": { parameters: `stop "${text}"`, model_info: { "general.architecture": text } },
      "/api/ps": { models: [{ name: "m:1", runner: text }] },
    };
    const found = await detailsOf(standIn(served).url, "m:1");
    const clean = "<removed>";
    expect(found.build).toEqual({ digest: clean, format: clean, parameterSize: clean, quantization: clean, architecture: clean });
    expect(found.run).toMatchObject({ serverVersion: clean, serverEngine: clean, sampling: null });
    for (const secret of [PLAIN, KEY]) expect(JSON.stringify(found)).not.toContain(secret);

    const props = { ...(llama()["/props"] as object), default_generation_settings: { params: { temperature: 0.8, max_tokens: 9, hfToken: PLAIN, stop: [text] } } };
    const other = await detailsOf(standIn({ ...llama(), "/props": props }).url, "qwen.gguf");
    expect(other.run.sampling).toEqual({ temperature: 0.8, max_tokens: 9, stop: [clean] });
    for (const secret of [PLAIN, KEY]) expect(JSON.stringify(other)).not.toContain(secret);
  });

  test.each([
    ["a key", `before ${KEY} after`],
    ["a credential in an address", `see https://ana:${PLAIN}@h.example/x for more`],
  ])("a text with %s in its middle goes whole", async (_, note) => {
    expect(aboutIn(await foundWith({ about: { note, list: [note] } }))).toEqual({ note: "<removed>", list: ["<removed>"] });
  });

  test("members whose names hold a credential are left out, each with its value", async () => {
    const about = { [`Bearer ${PLAIN}`]: "first", [KEY]: "second", beside: "kept" };
    expect(aboutIn(await foundWith({ about }))).toEqual({ beside: "kept" });
  });

  test("a text with no credential is kept byte for byte", async () => {
    const note = "  two  spaces\t\r\n\n\u00a0caf\u00e9 \\n https://h.example/x?page=2#top <removed> token count \n ";
    expect(aboutIn(await foundWith({ about: { note, [note]: note } }))).toEqual({ note, [note]: note });
  });

  const expectParametersGone = (found: Awaited<ReturnType<typeof foundWith>>, secrets: readonly string[]) => {
    for (const secret of secrets) expectNowhere(found, secret);
    expect(found.run.sampling).toBeNull();
    expect(shownIn(found)).toMatchObject({ parameters: "<removed>" });
  };

  test.each([
    ["HF_TOKEN", "\n"],
    ["api_key", "\n"],
    ["apiKey", "\n"],
    ["HF_TOKEN", "\\n"],
  ])("a private key without its END line before a line of %s, parted by %j, is stored nowhere", async (name, lineEnd) => {
    const cutKey = privateKey(KEY_LINES).split("\n").slice(0, -1);
    const parameters = `temperature 1\nstop "${[...cutKey, `${name} ${PLAIN}`].join(lineEnd)}"`;
    expectParametersGone(await foundWith({ parameters }), [PLAIN, ...KEY_LINES]);
  });

  test.each([
    ["first", `api_key   ${PLAIN}\ntemperature 1`],
    ["last", `temperature 1\n  hfToken "${PLAIN}"`],
    ["behind a colon", `temperature 1\n:api_key ${PLAIN}\ntop_k 40`],
    ["with an equals sign", `temperature 1\nclient_secret=${PLAIN}\ntop_k 40`],
    ["with its value in quotes right after the name", `api_key"${PLAIN}"`],
    ...["\r", "\r\n", "\v", "\f", "\u0085", "\u2028", "\u2029", "\\n", "\\r"].map((lineBreak) => [`after ${JSON.stringify(lineBreak)}`, `temperature 1${lineBreak}api_key ${PLAIN}`] as const),
    ["with an apostrophe in its name", `temperature 1\nuser's_token ${PLAIN}`],
    ["with brackets in its name", `api(key) ${PLAIN}\ntemperature 1`],
    ["with a name of two words", `access token ${PLAIN}`],
    ["with a name of two words and a colon", `API key: ${PLAIN}`],
    ["with a slash after its name", `api_key/${PLAIN}`],
    ["in the form of a setting", `temperature 1\napi_key "${PLAIN}"`],
    ["with a number as its value", "temperature 1\napi_key 1234567"],
  ])("Ollama's parameters with a credential's line %s go whole", async (_, parameters) => {
    expectParametersGone(await foundWith({ parameters }), [PLAIN]);
  });

  test.each([
    ["an unquoted text", `stop ${PLAIN}`],
    ["text after a number", `top_k 20 ${PLAIN}`],
    ["text right after a number", `top_k 20${PLAIN}`],
    ["text after a boolean", `penalize_newline true ${PLAIN}`],
    ["text after a quoted one", `stop "a" ${PLAIN}`],
    ["a second quoted text", `stop "a" "${PLAIN}"`],
    ["no closing quote", `stop "${PLAIN}`],
    ["an escaped closing quote", `stop "${PLAIN}\\"`],
    ["a list", `stop ["${PLAIN}"]`],
    ["a name with a capital", `Stop "${PLAIN}"`],
    ["a name that starts with a digit", `1stop "${PLAIN}"`],
    ["white space before the name", ` stop "${PLAIN}"`],
    ["a name alone", PLAIN.replaceAll("-", "_")],
  ])("Ollama's parameters with a line that has %s go whole", async (_, line) => {
    expectParametersGone(await foundWith({ parameters: `temperature 1\n${line}\ntop_k 40` }), [PLAIN, PLAIN.replaceAll("-", "_")]);
  });

  test.each([
    ["numbers", "top_k 20\ntemperature 0.8\nseed -1\nmin_p 1e-05\nrope 1e+06", { top_k: 20, temperature: 0.8, seed: -1, min_p: 0.00001, rope: 1_000_000 }],
    ["booleans", "penalize_newline true\nnuma false", { penalize_newline: true, numa: false }],
    ["texts with escapes", String.raw`stop "\n"${"\n"}stop "say \"hi\""${"\n"}stop "\\"${"\n"}stop "\u0042"${"\n"}stop "\x00"${"\n"}stop ""`, { stop: ["\n", 'say "hi"', "\\", "B", String.raw`"\x00"`, ""] }],
    ["blank lines", "\n  \ntop_k 20\n\t\n\nnum_ctx 4096\n\n", { top_k: 20, num_ctx: 4096 }],
    ["Windows line ends and white space at the end", 'top_k 20\r\n\r\nstop\t "a"  \r\n', { top_k: 20, stop: ["a"] }],
  ])("Ollama's parameters with %s are kept unchanged", async (_, parameters, sampling) => {
    const found = await foundWith({ parameters });
    expect(shownIn(found)).toMatchObject({ parameters });
    expect(found.run.sampling).toEqual(sampling);
  });

  const LONG = 1_000_000;
  const LONG_READ_MS = 10_000;
  const answersOf = (routes: Record<string, object | string>): LocalServerFetch => async (input) => {
    const answer = routes[new URL(input).pathname];
    if (answer === undefined) return new Response(null, { status: 404 });
    return typeof answer === "string" ? new Response(answer) : Response.json(answer);
  };
  const expectReadInTime = async (routes: Record<string, object | string>) => {
    const started = performance.now();
    const found = await detailsOf("http://127.0.0.1:11434", "m", { fetch: answersOf(routes), requestMs: 20_000, roundMs: 20_000 });
    expect(performance.now() - started).toBeLessThan(LONG_READ_MS);
    return found;
  };

  test.each([
    ["backslashes", "\\".repeat(LONG), null],
    ["quotes", '"'.repeat(LONG), null],
    ["line feeds", "\n".repeat(LONG), null],
    ["carriage returns", "\r".repeat(LONG), null],
    ["Windows line ends", "\r\n".repeat(LONG / 2), null],
    ["spaces before a second value", `top_k 1${" ".repeat(LONG)}x`, null],
    ["digits with a letter at the end", `top_k ${"1".repeat(LONG)}x`, null],
    ["backslashes in an open quote", `stop "${"\\".repeat(LONG)}`, null],
    ["backslashes in quotes", `stop "${"\\".repeat(LONG)}"`, { stop: ["\\".repeat(LONG / 2)] }],
    ["escaped quotes in quotes", `stop "${'\\"'.repeat(LONG / 2)}"`, { stop: ['"'.repeat(LONG / 2)] }],
    ["lines of one setting", "stop 1\n".repeat(LONG / 7), { stop: Array(Math.floor(LONG / 7)).fill(1) }],
  ])("Ollama's parameters of a million characters are read in time: %s", async (_, parameters, sampling) => {
    const { run } = await expectReadInTime({ "/api/version": { version: "1" }, "/api/show": { parameters } });
    expect(Bun.deepEquals(run.sampling, sampling)).toBe(true);
  });

  test("a counter's label name of a million characters is read in time", async () => {
    const { run } = await expectReadInTime({
      "/v1/models": { data: [{ id: "m", owned_by: "vllm" }] },
      "/metrics": `vllm:prompt_tokens_total{${"a".repeat(LONG)}} 1\nvllm:prompt_tokens_total{engine="0",model_name="m"} 7\n`,
    });
    expect(run.serverAnswer).toMatchObject({ before: { "/metrics": { "vllm:prompt_tokens_total": 7 } } });
  });

  test("Ollama's parameters with no credential keep every setting", async () => {
    const parameters = 'temperature   1\nmax_tokens\t9\nstop          "<|end|>"\nstop          "user token:"\r\nnum_ctx 4096\n';
    const found = await foundWith({ parameters });
    expect(shownIn(found)).toMatchObject({ parameters });
    expect(found.run.sampling).toEqual({ temperature: 1, max_tokens: 9, stop: ["<|end|>", "user token:"], num_ctx: 4096 });
  });

  test.each([
    ["after a setting's name", `stop "Bearer [${PLAIN}]"`, [PLAIN]],
    ["before a value on the next line", `stop "Bearer\n${PLAIN}"`, [PLAIN]],
    ["in a private key's body", `private_key ${privateKey(SCHEME_KEY_LINES)}`, SCHEME_KEY_LINES.flatMap((line) => line.split("Basic/"))],
  ])("Ollama's parameters with a scheme %s go whole and leave sampling unknown", async (_, line, secrets) => {
    const found = await foundWith({ parameters: ["temperature 1", line, "num_ctx 4096"].join("\n") });
    expectParametersGone(found, secrets);
  });

  test.each([
    ["an ordinary path", "team-a", "team-a"],
    ["a key", KEY, KEY],
    ["an encoded Basic value", `Basic%20${ENCODED_BASIC}`, ENCODED_BASIC],
    ["an encoded Bearer value", `Bearer%20${ENCODED_BEARER}`, ENCODED_BEARER],
    ["an encoded key", KEY.replaceAll("-", "%2D"), KEY],
  ])("%s in the address's path is asked but not stored", async (_, part, secret) => {
    const { url, asked } = standIn(Object.fromEntries(Object.entries(ollama()).map(([path, answer]) => [`/${part}${path}`, answer])));
    const found = await detailsOf(`${url}/${part}/`, "gpt-oss:20b");
    expect(found.run).toMatchObject({ server: "Ollama", serverAddress: url, memoryBytes: expect.any(Number) });
    expectNowhere(found, secret);
    expect(asked.length).toBeGreaterThan(0);
    for (const { path } of asked) expect(path).toStartWith(`/${part}/`);
  });

  test("a model whose name has a key's shape still finds its entries and its build", async () => {
    const { url } = standIn({ "/api/version": { version: "1" }, "/api/tags": { models: [{ name: "other", digest: "bb" }, { name: KEY, digest: "cc" }] }, "/api/ps": { models: [{ name: KEY, context_length: 4096 }] } });
    const { build, run } = await detailsOf(url, KEY);
    expect(build).toEqual({ digest: "cc" });
    expect(run.contextWindow).toBe(4096);
  });

  test("a server elsewhere has no computer", async () => {
    const routes = ollama();
    const elsewhere: LocalServerFetch = async (input) => {
      const answer = routes[new URL(input).pathname];
      return answer === undefined ? new Response(null, { status: 404 }) : Response.json(answer);
    };
    const { run } = await detailsOf("http://192.0.2.7:11434", "gpt-oss:20b", { fetch: elsewhere });
    expect(run).toMatchObject({ server: "Ollama", serverAddress: "http://192.0.2.7:11434" });
    for (const field of ["chip", "memoryBytes", "os"] as const) expect(run[field] ?? null).toBeNull();
  });
});
