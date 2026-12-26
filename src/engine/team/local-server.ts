// Checks a local model server before a host process starts, and finds local model servers on this
// machine at setup: each server is asked for GET /v1/models and, for each model listed,
// POST /api/show (trustmybot/tmb#1089).
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { HostRoleModels } from "../workspace/index.ts";

/** How long each request to the local server waits before timing out. */
export const LOCAL_SERVER_TIMEOUT_MS = 3_000;

/** One time limit for searching every candidate local server together, in milliseconds. */
export const LOCAL_DISCOVERY_TIMEOUT_MS = 1_000;

/** One local model server candidate: its display name and base address. */
export type LocalServerCandidate = { readonly name: string; readonly url: string };

/** The well-known local model servers asked on this machine, in order. */
export const LOCAL_SERVER_CANDIDATES: readonly LocalServerCandidate[] = [
  { name: "Ollama", url: "http://127.0.0.1:11434" },
  { name: "LM Studio", url: "http://127.0.0.1:1234" },
  { name: "llama.cpp", url: "http://127.0.0.1:8080" },
];

/** Loopback hostnames on this machine: no other address is ever asked during discovery. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Concurrent POST /api/show probes per server during discovery. */
const SHOW_CONCURRENCY = 8;

/** A usable model found on a local server: its name and whether the server reported tool support. */
export type FoundLocalModel = { readonly model: string; readonly toolsKnown: boolean };

/** A chat model left out of local discovery, with the reason it cannot be offered. */
export type ExcludedLocalModel = { readonly model: string; readonly reason: string };

/** The models found on one local server: those a role can use, and those left out with the reason. */
export type FoundLocalServer = {
  readonly name: string;
  readonly url: string;
  readonly models: readonly FoundLocalModel[];
  readonly excluded: readonly ExcludedLocalModel[];
};

/** Options for `findLocalModels`. */
export type FindLocalModelsOptions = {
  /** Existing `role_models` whose loopback servers are also asked. */
  readonly roleModels?: HostRoleModels | null;
  /** Replaces `LOCAL_SERVER_CANDIDATES`; non-loopback entries are still ignored. */
  readonly candidates?: readonly LocalServerCandidate[];
  /** Replaces the direct loopback HTTP fetcher; injected in tests. */
  readonly fetch?: LocalServerFetch;
  /** Replaces `LOCAL_DISCOVERY_TIMEOUT_MS`; injected in tests. */
  readonly timeoutMs?: number;
};

/** Finds the local models available on this machine, given any servers `role_models` already names. */
export type LocalModelsFinder = (roleModels: HostRoleModels | null) => Promise<FoundLocalServer[]>;

/**
 * The tmb tools each shipped role needs when running on a local model: a long tool list slows
 * down and confuses a small model (trustmybot/tmb#1089). A created role is not listed here and
 * keeps every tool its permissions allow.
 */
export const LOCAL_ROLE_TOOLS: Readonly<Record<string, readonly string[]>> = {
  planner: [
    "issue_create",
    "issue_get",
    "issue_list",
    "issue_search",
    "issue_note",
    "issue_update",
    "feature_start",
    "feature_list",
    "feature_brief",
    "task_start",
    "task_brief",
    "task_close",
    "task_abandon",
    "check_dry_run",
    "run_list",
    "task_history",
    "settings_get",
    "code_graph_scope",
    "code_graph_find",
  ],
  worker: ["task_brief", "task_history", "task_close", "code_graph_find", "code_graph_symbol"],
  reviewer: ["feature_brief", "task_history", "feature_review", "issue_get", "code_graph_find", "code_graph_symbol", "code_graph_impact"],
  curator: ["code_graph_area_list", "code_graph_area_set", "code_graph_area_remove", "code_graph_concept_list", "code_graph_concept_set", "code_graph_concept_remove", "code_graph_find", "code_graph_symbol"],
};

/** The tools beside LOCAL_ROLE_TOOLS on a host whose roles can ask the planner midway. */
const LOCAL_QUESTION_TOOLS: Readonly<Record<string, readonly string[]>> = { planner: ["question_answer"], worker: ["question_ask"], reviewer: ["question_ask"], curator: [] };

/** The tool a local planner reaches the rest of tmb's tools with, by exact name (trustmybot/tmb#1123); no other session lists it. */
export const TOOL_CALL = "tool_call";

/** The tools a shipped role needs on a local model, `asks` on a host whose roles can ask the planner midway; undefined for a created role, which keeps every tool its permissions allow. */
export function localRoleTools(roleName: string, asks: boolean): readonly string[] | undefined {
  if (!Object.hasOwn(LOCAL_ROLE_TOOLS, roleName)) return undefined;
  return [...LOCAL_ROLE_TOOLS[roleName]!, ...(asks ? LOCAL_QUESTION_TOOLS[roleName]! : []), ...(roleName === "planner" ? [TOOL_CALL] : [])];
}

/**
 * Instruction given when a role runs on a local model (trustmybot/tmb#1089, trustmybot/tmb#1117):
 * without it, small local models stop early, guess wrong MCP tool names, pass a wrong `role` such as
 * `"assistant"` to tmb's tools, or try to start subagents directly instead of running `startOn`. `asks` as in localRoleTools;
 * `byToolCall` names the tools the planner reaches with TOOL_CALL alone, when the instruction is where its host names them.
 */
export function localRoleInstruction(roleName: string, toolName: (tool: string) => string, plannerStartSentence?: string, asks = false, byToolCall: readonly string[] = []): string {
  const tools = localRoleTools(roleName, asks);
  const sentences: string[] = [];
  if (roleName !== "planner") {
    const work = roleName === "worker" ? "task" : roleName === "reviewer" ? "review" : "work";
    sentences.push(`Do the whole ${work} now, without asking anything${asks && LOCAL_QUESTION_TOOLS[roleName]?.length !== 0 ? ` except with ${toolName("question_ask")}` : ""}.`);
  }
  if (tools !== undefined) {
    sentences.push(`tmb's tools are named ${tools.map(toolName).join(", ")}.`);
  }
  if (byToolCall.length > 0) {
    sentences.push(`Reach these other tools of tmb's with ${toolName(TOOL_CALL)}: ${byToolCall.join(", ")}. Before a tool's first use, give its name alone to read its definition; then run it with name and input.`);
  }
  sentences.push(`On each call to a tool of tmb's, pass role "${roleName}".`);
  if (roleName === "planner") {
    sentences.push(
      plannerStartSentence ??
        "Start a worker or a reviewer only by running the startOn command of its brief, then read task_brief or feature_brief when it ends.",
    );
  } else if (roleName === "worker") {
    sentences.push("You are done only when task_close says the task is closed.");
  } else if (roleName === "reviewer") {
    sentences.push("You are done only when feature_review has recorded your verdict.");
  } else if (roleName === "curator") {
    sentences.push("You are done only when each entry your prompt names is written again, removed or named as left.");
  }
  sentences.push("Leave out each optional input of a tool that you do not need.");
  return sentences.join(" ");
}

/** The local server, model and optional effort a planner session runs on (trustmybot/tmb#1117). */
export type LocalSession = { readonly server: string; readonly model: string; readonly effort?: string };

const LOCAL_SERVER_VARIABLE = "TMB_LOCAL_SERVER";
const LOCAL_MODEL_VARIABLE = "TMB_LOCAL_MODEL";
const LOCAL_EFFORT_VARIABLE = "TMB_LOCAL_EFFORT";

/** The environment variable names a local planner session carries to its tool server, hooks and shell. */
export const LOCAL_SESSION_VARIABLES: readonly string[] = [LOCAL_SERVER_VARIABLE, LOCAL_MODEL_VARIABLE, LOCAL_EFFORT_VARIABLE];

/** The environment variables a local planner session carries to its tool server, hooks and shell. */
export function localSessionEnvironment({ server, model, effort }: LocalSession): Record<string, string> {
  return {
    [LOCAL_SERVER_VARIABLE]: server,
    [LOCAL_MODEL_VARIABLE]: model,
    ...(effort === undefined ? {} : { [LOCAL_EFFORT_VARIABLE]: effort }),
  };
}

/** The local server, model and optional effort a process's environment names for a local planner session; undefined when absent or incomplete. */
export function localSessionOf(env: NodeJS.ProcessEnv): LocalSession | undefined {
  const server = env[LOCAL_SERVER_VARIABLE]?.trim();
  const model = env[LOCAL_MODEL_VARIABLE]?.trim();
  const effort = env[LOCAL_EFFORT_VARIABLE]?.trim();
  if (!server || !model) return undefined;
  return { server, model, ...(effort ? { effort } : {}) };
}

/** `env` without the local planner session's variables, so a role started from it does not inherit them. */
export function withoutLocalSessionVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { [LOCAL_SERVER_VARIABLE]: _server, [LOCAL_MODEL_VARIABLE]: _model, [LOCAL_EFFORT_VARIABLE]: _effort, ...rest } = env;
  return rest;
}

/** The fetch function used to reach a local server; injected in tests. */
export type LocalServerFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Whether a parsed JSON body is an OpenAI-style model list (`{ data: [{ id: string }, ...] }`). */
function modelIdsOf(body: unknown): string[] | null {
  if (typeof body !== "object" || body === null || !Array.isArray((body as { data?: unknown }).data)) return null;
  const ids: string[] = [];
  for (const entry of (body as { data: unknown[] }).data) {
    if (typeof entry !== "object" || entry === null || typeof (entry as { id?: unknown }).id !== "string") return null;
    ids.push((entry as { id: string }).id);
  }
  return ids;
}

/** Whether `model` matches an id in `listed`; a name with no `:tag` also matches `<name>:latest`. */
function matchesListedModel(listed: readonly string[], model: string): boolean {
  if (listed.includes(model)) return true;
  return !model.includes(":") && listed.includes(`${model}:latest`);
}

/** Whether `raw` is a clean http(s) base address on this machine (`localhost`, `127.0.0.1`, `[::1]`). */
export function isLoopbackServerUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") return false;
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** A server's address with `localhost` read as 127.0.0.1, and with `[::1]` too when `ipv6` is set. */
function loopbackKey(raw: string, ipv6 = false): string {
  const { protocol, hostname, port, pathname } = new URL(raw);
  const host = hostname === "localhost" || (ipv6 && hostname === "[::1]") ? "127.0.0.1" : hostname;
  return `${protocol}//${host}:${port}${pathname.replace(/\/+$/, "")}`;
}

/** Whether two addresses name one server: the same address, or `localhost` and 127.0.0.1 at one port. */
export function sameLocalServer(a: string, b: string): boolean {
  return loopbackKey(a) === loopbackKey(b);
}

/**
 * The candidate local servers to ask: the named defaults plus any loopback server already named in
 * `roleModels`, each server once, by the address `roleModels` names when it names one. Non-loopback
 * addresses are never included.
 */
export function localServerCandidates(roleModels?: HostRoleModels | null, base: readonly LocalServerCandidate[] = LOCAL_SERVER_CANDIDATES): LocalServerCandidate[] {
  const servers = new Map<string, LocalServerCandidate>();
  for (const { name, url } of base) {
    if (isLoopbackServerUrl(url) && !servers.has(loopbackKey(url))) servers.set(loopbackKey(url), { name, url: url.replace(/\/+$/, "") });
  }
  const named = new Set<string>();
  if (roleModels !== null && roleModels !== undefined) {
    for (const hostRoles of Object.values(roleModels)) {
      for (const pair of Object.values(hostRoles)) {
        if (pair.server !== undefined && isLoopbackServerUrl(pair.server)) {
          const key = loopbackKey(pair.server);
          if (named.has(key)) continue;
          named.add(key);
          servers.set(key, { name: servers.get(key)?.name ?? new URL(pair.server).host, url: pair.server.replace(/\/+$/, "") });
        }
      }
    }
  }
  return [...servers.values()];
}

/**
 * Direct HTTP(S) request through `node:http` / `node:https` with `agent: false`: never follows
 * redirects, sends no proxy or credential headers, and ignores `HTTP_PROXY` / `HTTPS_PROXY`
 * environment variables (unlike Bun's `fetch`, which routes through a proxy when set).
 */
function directLoopbackFetch(input: string, init: RequestInit = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(input);
    const send = parsed.protocol === "https:" ? httpsRequest : httpRequest;
    const headers: Record<string, string> = {};
    if (init.headers !== undefined) {
      for (const [key, value] of new Headers(init.headers).entries()) {
        if (key.toLowerCase() === "content-type") headers[key] = value;
      }
    }
    const req = send(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname.replace(/^\[|\]$/g, ""),
        port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: init.method ?? "GET",
        headers,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (typeof value === "string") responseHeaders.set(key, value);
            else if (Array.isArray(value)) responseHeaders.set(key, value.join(", "));
          }
          resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 0, headers: responseHeaders }));
        });
      },
    );
    const onAbort = () => {
      req.destroy(new Error("aborted"));
      reject(new Error("aborted"));
    };
    if (init.signal?.aborted) {
      onAbort();
      return;
    }
    init.signal?.addEventListener("abort", onAbort, { once: true });
    req.on("error", (error) => {
      init.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    req.on("close", () => {
      init.signal?.removeEventListener("abort", onAbort);
    });
    if (typeof init.body === "string") req.write(init.body);
    req.end();
  });
}

type ModelCapabilities = "tools" | "tools_no_completion" | "no_tools" | "embedding" | "unknown";

/** Parses `/api/show`'s `capabilities` list: tools with or without completion, completion alone (no tools), neither (embedding), or unknown. */
function capabilitiesOf(body: unknown): ModelCapabilities {
  if (typeof body !== "object" || body === null || !Array.isArray((body as { capabilities?: unknown }).capabilities)) return "unknown";
  const capabilities = (body as { capabilities: unknown[] }).capabilities;
  const completes = capabilities.includes("completion");
  if (capabilities.includes("tools")) return completes ? "tools" : "tools_no_completion";
  return completes ? "no_tools" : "embedding";
}

/** Asks `POST /api/show` for `model`'s capabilities; returns `"aborted"` when `signal` fired. */
async function readModelCapabilities(fetcher: LocalServerFetch, base: string, model: string, signal: AbortSignal): Promise<ModelCapabilities | "aborted"> {
  try {
    const show = await fetcher(`${base}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
      redirect: "manual",
      signal,
    });
    if (show.status !== 200) return "unknown";
    return capabilitiesOf(await show.json());
  } catch {
    return signal.aborted ? "aborted" : "unknown";
  }
}

/** The efforts models commonly take, to tell an effort written as a tag in the refusal of a model a server does not list. */
const COMMON_EFFORTS: ReadonlySet<string> = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

/**
 * How to write the effort that an unlisted model's name seems to end in, after its last colon: a
 * common effort's word, or any word when the server lists the name before it. Empty for another name.
 */
function effortAdvice(model: string, listed: readonly string[], base: string): string {
  const { name, word } = /^(?<name>.+):(?<word>[a-z][a-z-]*)$/i.exec(model)?.groups ?? {};
  if (name === undefined || word === undefined || !(COMMON_EFFORTS.has(word.toLowerCase()) || matchesListedModel(listed, name))) return "";
  return `; if ${word} is an effort, write it apart from the name: "${name}, ${word} effort at ${base}" as the role's model, or --model ${name} --effort ${word}`;
}

/**
 * Checks that `server` answers `GET /v1/models` with a list holding `model`, and that
 * `POST /api/show` does not report `capabilities` without `tools`.
 * Returns a one-line refusal reason, or null when the start may proceed.
 */
export async function checkLocalModel(
  server: string,
  model: string,
  options: { fetch?: LocalServerFetch; timeoutMs?: number } = {},
): Promise<string | null> {
  const fetcher = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? LOCAL_SERVER_TIMEOUT_MS;
  const base = server.replace(/\/+$/, "");

  let listed: string[];
  try {
    const response = await fetcher(`${base}/v1/models`, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return `local server ${base} did not answer with a model list (HTTP ${response.status}); start the server and try again`;
    const ids = modelIdsOf(await response.json());
    if (ids === null) return `local server ${base} did not answer with a model list; start the server and try again`;
    listed = ids;
  } catch {
    return `local server ${base} did not answer; start the server and try again`;
  }

  if (!matchesListedModel(listed, model)) {
    const available = listed.length === 0 ? "it lists no models" : `it lists ${listed.join(", ")}`;
    return `local server ${base} does not list the model ${JSON.stringify(model)}; ${available}${effortAdvice(model, listed, base)}`;
  }

  const capabilities = await readModelCapabilities(fetcher, base, model, AbortSignal.timeout(timeoutMs));
  if (capabilities === "no_tools" || capabilities === "embedding") {
    return `the model ${JSON.stringify(model)} on ${base} cannot call tools`;
  }
  return null;
}

/** Probes one loopback candidate server under the shared `signal` and `late` deadline. */
async function probeServer(
  candidate: LocalServerCandidate,
  fetcher: LocalServerFetch,
  signal: AbortSignal,
  late: Promise<"timed_out">,
): Promise<FoundLocalServer | null> {
  let ids: string[];
  try {
    const response = await Promise.race([
      fetcher(`${candidate.url}/v1/models`, { method: "GET", redirect: "manual", signal }),
      late,
    ]);
    if (response === "timed_out" || !response.ok) return null;
    const body = await Promise.race([response.json(), late]);
    if (body === "timed_out") return null;
    const parsed = modelIdsOf(body);
    if (parsed === null || parsed.length === 0) return null;
    ids = parsed;
  } catch {
    return null;
  }

  const results: (ModelCapabilities | "aborted" | undefined)[] = new Array(ids.length);
  let next = 0;
  const workerCount = Math.min(SHOW_CONCURRENCY, ids.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!signal.aborted) {
        const index = next++;
        if (index >= ids.length) return;
        const cap = await Promise.race([
          readModelCapabilities(fetcher, candidate.url, ids[index]!, signal),
          late,
        ]);
        if (cap === "timed_out" || cap === "aborted") return;
        results[index] = cap;
      }
    }),
  );

  const models: FoundLocalModel[] = [];
  const excluded: ExcludedLocalModel[] = [];
  for (let i = 0; i < ids.length; i++) {
    const cap = results[i];
    if (cap === "tools") models.push({ model: ids[i]!, toolsKnown: true });
    else if (cap === "unknown") models.push({ model: ids[i]!, toolsKnown: false });
    else if (cap === "no_tools") excluded.push({ model: ids[i]!, reason: "cannot call tools" });
  }
  if (models.length === 0 && excluded.length === 0) return null;
  return { name: candidate.name, url: candidate.url, models, excluded };
}

/**
 * The servers with one that answers at both `[::1]` and 127.0.0.1 kept once, by the later address,
 * which `role_models` named. Two programs can each hold one of these addresses at the same port, so
 * both are asked and only the same models at both count as one server.
 */
function oncePerServer(found: readonly FoundLocalServer[]): FoundLocalServer[] {
  const kept: FoundLocalServer[] = [];
  for (const server of found) {
    const twin = kept.findIndex(
      (other) => loopbackKey(other.url, true) === loopbackKey(server.url, true) && Bun.deepEquals([other.models, other.excluded], [server.models, server.excluded]),
    );
    if (twin === -1) kept.push(server);
    else kept[twin] = { ...server, name: kept[twin]!.name };
  }
  return kept;
}

/**
 * Finds local models on this machine across all candidate servers in parallel under one time limit.
 * Never contacts non-loopback addresses, sends no credentials, follows no redirects, and bypasses
 * proxy environment variables. Closed, slow or non-conforming servers are skipped silently.
 */
export async function findLocalModels(options: FindLocalModelsOptions = {}): Promise<FoundLocalServer[]> {
  const candidates = localServerCandidates(options.roleModels, options.candidates ?? LOCAL_SERVER_CANDIDATES);
  if (candidates.length === 0) return [];
  const fetcher = options.fetch ?? directLoopbackFetch;
  const timeoutMs = options.timeoutMs ?? LOCAL_DISCOVERY_TIMEOUT_MS;
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"timed_out">((resolve) => {
    timer = setTimeout(() => {
      stop.abort();
      resolve("timed_out");
    }, timeoutMs);
  });
  try {
    const probed = await Promise.all(candidates.map((candidate) => probeServer(candidate, fetcher, stop.signal, late)));
    return oncePerServer(probed.filter((server): server is FoundLocalServer => server !== null));
  } finally {
    clearTimeout(timer);
  }
}
