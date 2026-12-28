// What a local model server says of the build it runs and how it runs it, asked before a role's host starts and after it ends
// (ADAPTERS.md, "What is stored of a run on a local server"). Nothing here throws, and what a server does not say is null.
import { cpus, release, totalmem, type } from "node:os";
import { REMOVED, withoutKeys } from "../platform/index.ts";
import type { LocalRunDetails, ModelBuildDetails, Store } from "../record/index.ts";
import { directFetch, isLoopbackServerUrl, type LocalServerFetch } from "./local-server.ts";

/** How long one request for details may take. */
export const LOCAL_DETAILS_REQUEST_MS = 1_500;
/** How long all requests before a run, or all after it, may take together. */
export const LOCAL_DETAILS_ROUND_MS = 3_000;
/** The most of a server's answers that is stored with a run. */
export const SERVER_ANSWER_MAX_BYTES = 64 * 1024;
/** Over the limit, a member of an answer smaller than this is left out only with its whole answer. */
const LARGE_MEMBER_BYTES = 1024;

/** The members of an answer that hold bulk text, left out at any depth. */
export const BULK_MEMBERS: ReadonlySet<string> = new Set(["license", "licenses", "template", "chat_template", "modelfile", "system"]);
const TOKENIZER_PREFIX = "tokenizer.";
/** The end of a credential's name, its letters alone. `tokens` is not one: it names a count. */
const CREDENTIAL_NAME = /(?:token|(?:secret|password|passwd|passphrase|credential|authorization|cookie|(?:api|access|private)key)s?)$/i;
const PRIVATE_KEY_START = "-----BEGIN ";
const AUTHORIZATION_SCHEME = "(?:bearer|basic)";
/** What may stand between a scheme and its value, percent-encoded too. */
const AUTHORIZATION_GAP = String.raw`(?:[\s:="'\x60\\]|%(?:20|22|27|3A|3D))`;
/** The word after a scheme, unless it is a scheme with a value of its own. It ends before a private key's header, which withoutKeys needs whole. */
const AUTHORIZATION = new RegExp(
  String.raw`(${AUTHORIZATION_SCHEME})(${AUTHORIZATION_GAP}+)(?!${AUTHORIZATION_GAP}|${AUTHORIZATION_SCHEME}${AUTHORIZATION_GAP})((?:(?!${PRIVATE_KEY_START})[^\s"'\x60\\,;<>(){}[\]])+)`,
  "gi",
);
/** After `Basic`, a word as in "Basic authentication" is no value. */
const PLAIN_WORD = /^[A-Za-z][a-z]*[.:!?]?$/;
/** The member of Ollama's answer that holds its settings as `name value` lines. */
const SETTING_LINES_MEMBER = "parameters";

type Answers = Readonly<Record<string, unknown>>;
type Request = { readonly path: string; readonly query?: string; readonly body?: unknown; readonly parse?: (text: string) => unknown };
/** The running totals of one server since it started, in tokens and seconds. */
type Counters = { readonly [name in "readTokens" | "readSeconds" | "writeTokens" | "writeSeconds"]: string };
type Reported = {
  readonly build?: Partial<ModelBuildDetails>;
  readonly run?: Partial<Pick<LocalRunDetails, "serverVersion" | "serverEngine" | "contextWindow" | "sampling" | "gpuShare">>;
};
type ServerReader = {
  readonly name: string;
  /** Whether `answers` to PROBES hold what only this server says. */
  readonly recognises: (answers: Answers) => boolean;
  readonly before: (model: string) => readonly Request[];
  /** What may have changed once the run loaded the model. */
  readonly after: (model: string) => readonly Request[];
  readonly read: (answers: Answers) => Reported;
  readonly counters?: Counters;
};
type Round = { readonly reader: ServerReader | null; readonly answers: Answers };

/** What was found out of a run; `build` is null when no answer said anything of the file. */
export type FoundLocalDetails = { readonly build: Partial<ModelBuildDetails> | null; readonly run: Partial<LocalRunDetails> };

const at = (value: unknown, ...keys: readonly (string | number)[]): unknown =>
  keys.reduce<unknown>((held, key) => (typeof held === "object" && held !== null && Object.hasOwn(held, key) ? (held as Record<string | number, unknown>)[key] : undefined), value);
const listAt = (value: unknown, key: string): unknown[] => {
  const list = at(value, key);
  return Array.isArray(list) ? list : [];
};
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Ollama writes `unknown` for a quantization it cannot tell. */
const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" && value.trim().toLowerCase() !== "unknown" ? value.trim() : null);
const countOf = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null);
const settingsOf = (value: unknown): Record<string, unknown> | null => (isObject(value) && Object.keys(value).length > 0 ? value : null);

function shareOf(part: unknown, whole: unknown): number | null {
  if (typeof part !== "number" || typeof whole !== "number" || whole <= 0) return null;
  const share = part / whole;
  return share >= 0 && share <= 1 ? share : null;
}

/** The names an entry of a server's model list goes by. */
const namesOf = (entry: unknown): unknown[] => [at(entry, "id"), at(entry, "name"), at(entry, "key"), ...listAt(entry, "loaded_instances").map((instance) => at(instance, "id"))];

/** The entries of `list` that are of `model`; a name without a tag also means its `:latest`. */
function entriesOf(list: readonly unknown[], model: string): unknown[] {
  const named = (name: string) => list.filter((entry) => namesOf(entry).includes(name));
  const exact = named(model);
  return exact.length > 0 || model.slice(model.lastIndexOf("/") + 1).includes(":") ? exact : named(`${model}:latest`);
}

function onlyOf(answer: unknown, model: string): unknown {
  if (!isObject(answer)) return answer;
  return Object.fromEntries(Object.entries(answer).map(([key, value]) => [key, (key === "models" || key === "data") && Array.isArray(value) ? entriesOf(value, model) : value]));
}

const isCredentialName = (name: string): boolean => CREDENTIAL_NAME.test(name.replace(/[^A-Za-z]/g, ""));
const isCredentialMember = (name: string, value: unknown): boolean => typeof value !== "boolean" && value !== null && isCredentialName(name);
const withoutAuthorization = (text: string): string =>
  text.replace(AUTHORIZATION, (found: string, scheme: string, gap: string, value: string) => (scheme.toLowerCase() === "basic" && PLAIN_WORD.test(value) ? found : `${scheme}${gap}${REMOVED}`));
const withoutCredentialText = (text: string): string => withoutKeys(withoutAuthorization(text));

/** `text` without the lines a credential's name starts. Each line is cleaned alone, so a scheme that ends one cannot take the next one's name. */
function withoutCredentialLines(text: string): string {
  const lines = text.split("\n").flatMap((line) => {
    if (!isCredentialName(/^\s*([^\s=:]+)/.exec(line)?.[1] ?? "")) return [withoutAuthorization(line)];
    const header = line.indexOf(PRIVATE_KEY_START);
    // The key's other lines follow, and withoutKeys finds them by their header alone.
    return header === -1 ? [] : [line.slice(header)];
  });
  return withoutKeys(lines.join("\n"));
}

/** An answer without its bulk text and with no credential in what is left. */
function cleaned(value: unknown, within?: string): unknown {
  if (typeof value === "string") return within === SETTING_LINES_MEMBER ? withoutCredentialLines(value) : withoutCredentialText(value);
  if (Array.isArray(value)) return value.map((entry) => cleaned(entry));
  if (!isObject(value)) return value;
  const kept = Object.entries(value).filter(([key, member]) => !BULK_MEMBERS.has(key) && !isCredentialMember(key, member) && !(within === "model_info" && key.startsWith(TOKENIZER_PREFIX)));
  return Object.fromEntries(kept.map(([key, member]) => [withoutCredentialText(key), cleaned(member, key)]));
}

/** What is kept of an answer about `model`, whose entries are picked first, as cleaning may change its name; undefined when it is nested too deep to read. */
function keptOf(answer: unknown, model: string): unknown {
  try {
    return cleaned(onlyOf(answer, model));
  } catch {
    return undefined;
  }
}

/** The settings in Ollama's `name value` lines; a name on several lines, as `stop` is, holds a list. */
function settingLines(text: unknown): Record<string, unknown> | null {
  if (typeof text !== "string") return null;
  const settings = new Map<string, unknown[]>();
  for (const line of text.split("\n")) {
    const { name, value } = /^\s*(?<name>\S+)\s+(?<value>.*\S)\s*$/.exec(line)?.groups ?? {};
    if (name !== undefined && value !== undefined) settings.set(name, [...(settings.get(name) ?? []), settingValue(value)]);
  }
  return settingsOf(Object.fromEntries([...settings].map(([name, values]) => [name, values.length === 1 && name !== "stop" ? values[0] : values])));
}

function settingValue(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" ? text : value;
  } catch {
    return text;
  }
}

/** The named counters in Prometheus text, each summed over its series; with `model`, of the series that carry that `model_name`. Undefined when it holds none. */
function countersIn(text: string, counters: Counters, model?: string): Record<string, number> | undefined {
  const sums: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const { name, labels, value } = /^(?<name>[^\s{#]+)(?:\{(?<labels>.*)\})?\s+(?<value>\S+)/.exec(line)?.groups ?? {};
    if (name === undefined || !Object.values(counters).includes(name)) continue;
    if (model !== undefined && labelOf(labels ?? "", "model_name") !== model) continue;
    const count = Number(value);
    if (Number.isFinite(count)) sums[name] = (sums[name] ?? 0) + count;
  }
  return Object.keys(sums).length === 0 ? undefined : sums;
}

function labelOf(labels: string, wanted: string): string | undefined {
  for (const [, name, value] of labels.matchAll(/([a-zA-Z_]\w*)="((?:[^"\\]|\\.)*)"/g)) {
    if (name === wanted) return value!.replace(/\\(.)/g, (_, escaped: string) => (escaped === "n" ? "\n" : escaped));
  }
  return undefined;
}

const MODEL_LIST: Request = { path: "/v1/models" };
const OLLAMA_VERSION: Request = { path: "/api/version" };
const LM_STUDIO_MODELS: Request = { path: "/api/v1/models" };
const LM_STUDIO_OLD_MODELS: Request = { path: "/api/v0/models" };
/** What is asked of a server not yet known: enough to tell which it is. */
const PROBES: readonly Request[] = [MODEL_LIST, OLLAMA_VERSION, LM_STUDIO_MODELS, LM_STUDIO_OLD_MODELS];

const isOwnedBy = (owner: string) => (answers: Answers) => listAt(answers["/v1/models"], "data").some((entry) => at(entry, "owned_by") === owner);

const LLAMA_COUNTERS: Counters = {
  readTokens: "llamacpp:prompt_tokens_total",
  readSeconds: "llamacpp:prompt_seconds_total",
  writeTokens: "llamacpp:tokens_predicted_total",
  writeSeconds: "llamacpp:tokens_predicted_seconds_total",
};
const VLLM_COUNTERS: Counters = {
  readTokens: "vllm:prompt_tokens_total",
  readSeconds: "vllm:request_prefill_time_seconds_sum",
  writeTokens: "vllm:generation_tokens_total",
  writeSeconds: "vllm:request_decode_time_seconds_sum",
};

/** A llama.cpp router loads the model a request names unless `autoload` is false. */
function askLlama(model: string): Request[] {
  const query = `model=${encodeURIComponent(model)}&autoload=false`;
  return [MODEL_LIST, { path: "/props", query }, { path: "/metrics", query, parse: (text) => countersIn(text, LLAMA_COUNTERS) }];
}

/** The context every loaded instance of an LM Studio model shares; null when they differ. */
function sharedContext(entry: unknown): number | null {
  const contexts = new Set(listAt(entry, "loaded_instances").map((instance) => countOf(at(instance, "config", "context_length"))));
  return contexts.size === 1 ? [...contexts][0]! : null;
}

/** The servers tmb knows. One that answers for Ollama too is told by its own mark first. */
const READERS: readonly ServerReader[] = [
  {
    name: "llama.cpp",
    recognises: isOwnedBy("llamacpp"),
    before: askLlama,
    after: askLlama,
    counters: LLAMA_COUNTERS,
    read: (answers) => {
      const meta = at(answers["/v1/models"], "data", 0, "meta");
      const props = answers["/props"];
      const parameters = countOf(at(meta, "n_params"));
      const file = {
        quantization: textOf(at(props, "model_ftype")) ?? textOf(at(meta, "ftype")),
        sizeBytes: countOf(at(meta, "size")),
        parameterSize: parameters === null ? null : String(parameters),
        maxContext: countOf(at(meta, "n_ctx_train")),
      };
      return {
        build: isKnown(file) ? { ...file, format: "gguf" } : {},
        run: {
          serverVersion: textOf(at(props, "build_info")),
          contextWindow: countOf(at(props, "default_generation_settings", "n_ctx")),
          sampling: settingsOf(at(props, "default_generation_settings", "params")),
        },
      };
    },
  },
  {
    name: "vLLM",
    recognises: isOwnedBy("vllm"),
    before: (model) => [{ path: "/version" }, ...askVllm(model)],
    after: askVllm,
    counters: VLLM_COUNTERS,
    read: (answers) => ({ run: { serverVersion: textOf(at(answers["/version"], "version")), contextWindow: countOf(at(answers["/v1/models"], "data", 0, "max_model_len")) } }),
  },
  {
    name: "LM Studio",
    recognises: (answers) =>
      listAt(answers["/api/v1/models"], "models").some((entry) => textOf(at(entry, "key")) !== null) || listAt(answers["/api/v0/models"], "data").some((entry) => textOf(at(entry, "compatibility_type")) !== null),
    before: () => [LM_STUDIO_MODELS, LM_STUDIO_OLD_MODELS],
    after: () => [LM_STUDIO_MODELS, LM_STUDIO_OLD_MODELS],
    read: (answers) => {
      const entry = at(answers["/api/v1/models"], "models", 0);
      const old = at(answers["/api/v0/models"], "data", 0);
      if (entry === undefined) {
        return { build: { quantization: textOf(at(old, "quantization")), format: textOf(at(old, "compatibility_type")), architecture: textOf(at(old, "arch")), maxContext: countOf(at(old, "max_context_length")) } };
      }
      return {
        build: {
          quantization: textOf(at(entry, "quantization", "name")),
          format: textOf(at(entry, "format")),
          sizeBytes: countOf(at(entry, "size_bytes")),
          parameterSize: textOf(at(entry, "params_string")),
          architecture: textOf(at(entry, "architecture")),
          maxContext: countOf(at(entry, "max_context_length")),
        },
        run: { contextWindow: sharedContext(entry) },
      };
    },
  },
  {
    name: "Ollama",
    recognises: (answers) => textOf(at(answers["/api/version"], "version")) !== null,
    before: (model) => [OLLAMA_VERSION, { path: "/api/tags" }, { path: "/api/show", body: { model } }],
    after: () => [{ path: "/api/ps" }],
    read: (answers) => {
      const listed = at(answers["/api/tags"], "models", 0);
      const loaded = at(answers["/api/ps"], "models", 0);
      const shown = answers["/api/show"];
      const architecture = textOf(at(shown, "model_info", "general.architecture"));
      const detail = (name: string) => textOf(at(listed, "details", name)) ?? textOf(at(shown, "details", name));
      return {
        build: {
          digest: textOf(at(listed, "digest")),
          quantization: detail("quantization_level"),
          format: detail("format"),
          sizeBytes: countOf(at(listed, "size")),
          parameterSize: detail("parameter_size"),
          architecture,
          maxContext: architecture === null ? null : countOf(at(shown, "model_info", `${architecture}.context_length`)),
        },
        run: {
          serverVersion: textOf(at(answers["/api/version"], "version")),
          serverEngine: textOf(at(loaded, "runner")),
          contextWindow: countOf(at(loaded, "context_length")),
          gpuShare: shareOf(at(loaded, "size_vram"), at(loaded, "size")),
          sampling: settingLines(at(shown, SETTING_LINES_MEMBER)),
        },
      };
    },
  },
];

function askVllm(model: string): Request[] {
  return [MODEL_LIST, { path: "/metrics", parse: (text) => countersIn(text, VLLM_COUNTERS, model) }];
}

const knownIn = <T extends object>(values: T | undefined): Partial<T> => Object.fromEntries(Object.entries(values ?? {}).filter(([, value]) => value !== null && value !== undefined)) as Partial<T>;
const isKnown = (values: object | undefined): boolean => Object.keys(knownIn(values)).length > 0;

/** The file as the server told of it before the run, with what only the later answer says when both are of one file. */
function oneBuild(before: Partial<ModelBuildDetails> = {}, after: Partial<ModelBuildDetails> = {}): Partial<ModelBuildDetails> | null {
  const [first, second] = [knownIn(before), knownIn(after)];
  if (!isKnown(first)) return isKnown(second) ? second : null;
  const isSameFile = first.digest === second.digest && Object.entries(first).every(([field, value]) => (second[field as keyof ModelBuildDetails] ?? value) === value);
  return isSameFile ? { ...second, ...first } : first;
}

/** The speed over the run; nothing when a counter is missing or went down, as a server that started again counts from zero. */
function speedOf(counters: Counters | undefined, before: unknown, after: unknown): Pick<LocalRunDetails, "readTokensPerSecond" | "writeTokensPerSecond"> {
  const unknown = { readTokensPerSecond: null, writeTokensPerSecond: null };
  if (counters === undefined) return unknown;
  const growth = (name: string): number | null => {
    const [first, last] = [at(before, name), at(after, name)];
    return typeof first === "number" && typeof last === "number" ? last - first : null;
  };
  if (Object.values(counters).some((name) => (growth(name) ?? 0) < 0)) return unknown;
  const speed = (tokens: number | null, seconds: number | null) => (tokens === null || seconds === null || seconds <= 0 ? null : tokens / seconds);
  return {
    readTokensPerSecond: speed(growth(counters.readTokens), growth(counters.readSeconds)),
    writeTokensPerSecond: speed(growth(counters.writeTokens), growth(counters.writeSeconds)),
  };
}

const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? "");

/** The answers of both rounds within SERVER_ANSWER_MAX_BYTES: the largest members go first, then whole answers, and `left_out` names each. */
function storedAnswer(rounds: Readonly<Record<"before" | "after", Answers>>): Record<string, unknown> | null {
  const kept = Object.entries(rounds).flatMap(([round, answers]) => Object.entries(answers).map(([path, answer]) => ({ round, path, answer, leftOut: [] as string[] })));
  if (kept.length === 0) return null;
  const wholeLeftOut: string[] = [];
  const stored = () => {
    const leftOut = [...wholeLeftOut, ...kept.flatMap((each) => each.leftOut.map((member) => `${each.round} ${each.path} ${member}`))];
    const of = (round: string) => Object.fromEntries(kept.filter((each) => each.round === round).map(({ path, answer }) => [path, answer]));
    return { before: of("before"), after: of("after"), ...(leftOut.length === 0 ? {} : { left_out: leftOut }) };
  };
  let over = bytesOf(stored()) - SERVER_ANSWER_MAX_BYTES;
  if (over <= 0) return stored();
  const members = kept
    .flatMap((each) => (isObject(each.answer) ? Object.entries(each.answer).map(([member, value]) => ({ each, member, bytes: bytesOf(value) })) : []))
    .filter(({ bytes }) => bytes >= LARGE_MEMBER_BYTES)
    .sort((a, b) => b.bytes - a.bytes);
  for (const { each, member, bytes } of members) {
    if (over <= 0) break;
    each.answer = Object.fromEntries(Object.entries(each.answer as object).filter(([name]) => name !== member));
    each.leftOut.push(member);
    over -= bytes - bytesOf(`${each.round} ${each.path} ${member}`);
  }
  while (kept.length > 0 && bytesOf(stored()) > SERVER_ANSWER_MAX_BYTES) {
    const largest = kept.reduce((a, b) => (bytesOf([b.answer, b.leftOut]) > bytesOf([a.answer, a.leftOut]) ? b : a));
    kept.splice(kept.indexOf(largest), 1);
    wholeLeftOut.push(`${largest.round} ${largest.path}`);
  }
  return stored();
}

/** Where a server is asked, and its origin, the only part of its address that is stored: a path may hold a credential in any spelling. */
type ServerAddress = { readonly origin: string; readonly base: string };

/** Null when `server` is no address. */
function addressOf(server: string): ServerAddress | null {
  const url = URL.parse(server);
  return url === null || url.origin === "null" ? null : { origin: url.origin, base: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

/** This computer, when the server at `origin` is on it. */
function computerOf(origin: string): Pick<LocalRunDetails, "chip" | "memoryBytes" | "os"> | undefined {
  return isLoopbackServerUrl(origin) ? { chip: textOf(cpus()[0]?.model), memoryBytes: countOf(totalmem()), os: `${type()} ${release()}` } : undefined;
}

/** Resolves to undefined after `ms`, and then ends what waits on `signal`; `stop` ends it early. */
function timeLimit(ms: number): { readonly signal: AbortSignal; readonly over: Promise<undefined>; readonly stop: () => void } {
  const controller = new AbortController();
  let timer: Timer | undefined;
  const over = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
      controller.abort();
    }, ms);
  });
  return { signal: controller.signal, over, stop: () => clearTimeout(timer) };
}

/** Asks one server about one model around one run. */
export class LocalServerDetails {
  private readonly address: ServerAddress | null;
  private readonly fetcher: LocalServerFetch;
  private readonly requestMs: number;
  private readonly roundMs: number;
  private before: Round = { reader: null, answers: {} };
  private after: Round = { reader: null, answers: {} };

  constructor(server: string, private readonly model: string, options: { readonly fetch?: LocalServerFetch; readonly requestMs?: number; readonly roundMs?: number } = {}) {
    this.address = addressOf(server);
    this.fetcher = options.fetch ?? directFetch;
    this.requestMs = options.requestMs ?? LOCAL_DETAILS_REQUEST_MS;
    this.roundMs = options.roundMs ?? LOCAL_DETAILS_ROUND_MS;
  }

  /** Asks which server and build will serve the run, and reads its counters. */
  async askBefore(): Promise<void> {
    this.before = await this.askRound((reader) => reader.before(this.model));
  }

  /** Asks how the model was loaded for the run that ended, and reads the counters again. */
  async askAfter(): Promise<void> {
    const known = this.before.reader;
    this.after = await this.askRound((reader) => [...(known === null ? reader.before(this.model) : []), ...reader.after(this.model)], known);
  }

  found(): FoundLocalDetails {
    const { before, after } = this;
    const reader = after.reader ?? before.reader;
    const [first, last] = [reader?.read(before.answers), reader?.read(after.answers)];
    return {
      build: oneBuild(first?.build, last?.build),
      run: {
        server: reader?.name ?? null,
        serverVersion: first?.run?.serverVersion ?? last?.run?.serverVersion ?? null,
        serverEngine: last?.run?.serverEngine ?? null,
        serverAddress: this.address?.origin ?? null,
        contextWindow: last?.run?.contextWindow ?? null,
        sampling: last?.run?.sampling ?? first?.run?.sampling ?? null,
        gpuShare: last?.run?.gpuShare ?? null,
        ...(this.address === null ? {} : computerOf(this.address.origin)),
        ...speedOf(reader?.counters, before.answers["/metrics"], after.answers["/metrics"]),
        serverAnswer: storedAnswer({ before: before.answers, after: after.answers }),
      },
    };
  }

  /** Stores what was found with the run. */
  record(store: Store, runId: string): void {
    const { build, run } = this.found();
    store.transaction(() => {
      const buildId = build === null ? null : store.models.findOrAddBuild({ modelId: this.model, ...build });
      store.localRuns.record({ kind: "tmb", source: "lifecycle" }, runId, { ...run, buildId });
    });
  }

  /** One round of requests, to the server `known` or to one still to be told; what it had not answered by the round's limit is left out. */
  private async askRound(requestsOf: (reader: ServerReader) => readonly Request[], known: ServerReader | null = null): Promise<Round> {
    const limit = timeLimit(this.roundMs);
    try {
      if (known !== null) return this.roundOf(known, await this.askAll(requestsOf(known), limit));
      const probed = await this.askAll(PROBES, limit);
      const reader = READERS.find(({ recognises }) => recognises(probed)) ?? null;
      const wanted = reader === null ? [MODEL_LIST] : requestsOf(reader);
      const isProbe = ({ path }: Request) => PROBES.some((probe) => probe.path === path);
      const answers = Object.fromEntries(Object.entries(probed).filter(([path]) => wanted.some((request) => request.path === path)));
      return this.roundOf(reader, { ...answers, ...(await this.askAll(wanted.filter((request) => !isProbe(request)), limit)) });
    } finally {
      limit.stop();
    }
  }

  private roundOf(reader: ServerReader | null, answers: Answers): Round {
    const kept = Object.entries(answers).map(([path, answer]) => [path, keptOf(answer, this.model)] as const);
    return { reader, answers: Object.fromEntries(kept.filter(([, answer]) => answer !== undefined)) };
  }

  private async askAll(requests: readonly Request[], round: ReturnType<typeof timeLimit>): Promise<Answers> {
    const once = [...new Map(requests.map((request) => [request.path, request])).values()];
    const answers = await Promise.all(once.map(async (request) => [request.path, await this.ask(request, round)] as const));
    return Object.fromEntries(answers.filter(([, answer]) => answer !== undefined));
  }

  /** The server's answer to one request; undefined for a refusal, an answer that is not what was asked for, or none in time. */
  private async ask({ path, query, body, parse }: Request, round: ReturnType<typeof timeLimit>): Promise<unknown> {
    if (this.address === null) return undefined;
    const limit = timeLimit(this.requestMs);
    const url = `${this.address.base}${path}${query === undefined ? "" : `?${query}`}`;
    const init: RequestInit = {
      redirect: "manual",
      signal: AbortSignal.any([limit.signal, round.signal]),
      ...(body === undefined ? { method: "GET" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    };
    const answer = async (): Promise<unknown> => {
      const response = await this.fetcher(url, init);
      if (response.status !== 200) return undefined;
      const text = await response.text();
      return parse === undefined ? JSON.parse(text) : parse(text);
    };
    try {
      return await Promise.race([answer(), limit.over, round.over]);
    } catch {
      return undefined;
    } finally {
      limit.stop();
    }
  }
}
