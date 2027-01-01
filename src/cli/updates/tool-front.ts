// The tool server in two parts (trustmybot/tmb#159). The front holds the host's connection for
// the whole session and passes every message through to the engine, a child tmb that serves the
// tools. When a newer build is installed, or the installed one uses another code-graph than the engine
// loaded, the session's next tool call or first-page tool list starts the installed build's engine as
// the host opened the old one, whatever tasks are open (docs/flows/1_INSTALL.md, "Hot update"), so the
// host sees no break. The old engine drains its requests and pending tool-list pages, then ends. A
// call it refuses because the record is newer runs once more on the installed build, and the host gets
// that answer alone. A host opens with `initialize`, or, from MCP 2026-07-28, with `server/discover`:
// then every request carries its own `_meta`, and the one thing to carry over is an open
// `subscriptions/listen`. When the move fails, the old engine keeps serving and the session is told how
// to restart the tool server in its host.
// Once a move notice is delivered and the session is quiet, the front replaces its own process
// with the installed build (hand-over.ts) and the new front keeps the same connection.
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, type DiscoverResult, PROTOCOL_VERSION_META_KEY, SERVER_INFO_META_KEY, SUBSCRIPTION_ID_META_KEY, type SubscriptionFilter } from "@modelcontextprotocol/server";
import { cleanMessageOf, CODE_GRAPH_KEY, MOVED_FROM_VARIABLE, RERUN_KEY } from "../../engine/index.ts";
import type { FrontReplacement, HandOver, Successor } from "./hand-over.ts";
import { HostInput } from "./host-input.ts";
import { describeToolChanges } from "./tool-changes.ts";

/**
 * A line for the answer of a tool call: added to any answer, or only to a refusal (`isError`).
 * `toolChanges` follows it when the request moved the session to an engine with other tools.
 */
type Note = { text: string; onlyOnError: boolean; toolChanges?: string };

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: unknown };

/**
 * A request the host sent and still waits for: all the front knows of it, so another front could take
 * it over. One the host cancelled or got its answer to is no longer kept.
 */
type HostRequest = {
  message: Message;
  /** The request as the host sent it. */
  line: string;
  /** The engine that holds it; null while it waits for one, before it is sent or between its two runs. */
  engine: Engine | null;
  /** The page reserved for a queued continuation. */
  page?: ToolPage;
  /** A line to add to its answer alone; the note of a move is in `owed` instead. */
  note: Note | null;
  /** Whether it was refused for a newer record, so its one more run is used. */
  refused: boolean;
  /** For a subscription: the host has its acknowledgement, so one from a new engine is not passed on. */
  acknowledged: boolean;
};

type ToolPage = { engine: Engine; cursor: string };

/** A request an engine sent to the host: which engine asked, and under which id of its own. */
type EngineRequest = { engine: Engine; id: string | number };

/** JSON-RPC's internal error, for a request whose engine ended before it answered. */
const INTERNAL_ERROR = -32603;
/** How long an ended engine's last lines may take to arrive: a process it started can hold its output open. */
const LAST_LINES_MS = 1_000;
/** How long a new engine has to answer the opening exchange before the move counts as failed. */
const MOVE_TIMEOUT_MS = 30_000;
/** How long each engine of a move has to list its tools, every page together, before the call goes on without the comparison. */
const TOOL_LIST_TIMEOUT_MS = 3_000;
/** Bounds on unfinished tool lists a host can leave open across engine moves. */
const TOOL_CURSOR_LIMIT = 64;
const TOOL_CURSOR_TTL_MS = 60_000;
/** Why a session whose installed build cannot be asked for its version waits. */
const NO_INSTALLED_VERSION = "the installed build did not say its version";
/** Why a session cannot move at a call of an older protocol whose host sent no `initialize`. */
const NO_INITIALIZE = "the host sent no initialize, which a move needs for a call that names no protocol version";
/** Why a session whose engine's version the front cannot learn cannot move. */
const NO_ENGINE_VERSION = "its tool server did not say which version it runs";
/** How long a host's message may wait for the engine of a front that is replacing itself to end, unless `FrontOptions.holdMs` says otherwise. */
const HOLD_MS = 1_000;
/** Ids of the front's own requests to an engine, never one a host would use. */
const FRONT_ID = "tmb-front-";
/** Ids the host sees on engines' requests: two live engines can use the same id. */
const ENGINE_REQUEST_ID = "tmb-engine-";

export type FrontOptions = {
  /** Runs this build's engine: the command, then its arguments. */
  ownEngine: string[];
  /** Runs the installed build's engine, or null when there is no installed file. */
  installedEngine: string[] | null;
  /** The version the installed file reports, or null when it cannot say. */
  installedVersion: () => string | null;
  /** The code-graph the installed build, whose version is given, has in use; null when there is none it checked. Without it, builds are compared by version alone. */
  codeGraphInUse?: (installed: string) => string | null;
  /** Env for every engine. One of another build than the engine it replaces also gets TMB_MOVED_FROM, that one's version. */
  env: NodeJS.ProcessEnv;
  /** Called when the engine the session runs changes version: at its first answer, and after a move. */
  onVersion: (version: string) => void;
  /** Called when the code-graph versions change that the session's engine and, with it in `all`, every running engine loaded. */
  onCodeGraphs?: (engine: string | null, all: string[]) => void;
  /** Called when the reason the session waits for another build changes, with null once it no longer waits. */
  onWait: (reason: string | null) => void;
  /** Called when the session cannot move, with why and to restart the host. */
  onMoveFailed: (reason: string) => void;
  /** Called with a `tools/call`'s `params._meta` when the host's message arrives, before the call is sent on. */
  onToolCallMeta?: (meta: unknown) => void;
  /** Called with each message of the host's but a ping, which a host sends by itself. */
  onHostMessage?: () => void;
  /** What the Human does to restart this host, in the host's words. */
  restartHost: string;
  /** What loads the full new tool definitions into a conversation of this host, in the host's words: the subject of "... loads the full new definitions". */
  reloadTools: string;
  /** Where the host keeps a named project skill, for sessions that cannot see skill_search. */
  directSkillPath?: string;
  /** The program's name, for the lines the session reads. */
  program: string;
  /** How this front replaces its own process with the installed build; it never does unless given. */
  replacement?: FrontReplacement;
  /** The session another front handed over, which this one goes on with. */
  takeOver?: HandOver;
  /** How long a host's message may wait for the engine of a front that is replacing itself to end; HOLD_MS unless given. */
  holdMs?: number;
  /** Schedules a tool cursor's expiry and returns a function to cancel it. */
  scheduleToolCursorExpiry?: (expire: () => void, delayMs: number) => () => void;
  /** The host's input and output; the process's own unless given. */
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
};

class Engine {
  readonly child: ChildProcess;
  private readonly waiting = new Map<string, (message: Message) => void>();
  private nextId = 0;
  readonly exited: Promise<number | null>;
  /** Settles once the engine has exited and the last line it wrote is read. */
  readonly ended: Promise<void>;

  constructor(command: string[], env: NodeJS.ProcessEnv, onMessage: (engine: Engine, message: Message, line: string) => void) {
    this.child = spawn(command[0]!, command.slice(1), { env, stdio: ["pipe", "pipe", "inherit"] });
    this.exited = new Promise((resolve) => {
      this.child.once("exit", (code) => resolve(code));
      this.child.once("error", () => resolve(null));
    });
    // An engine that ended takes nothing more; its end is handled where it is awaited.
    this.child.stdin?.on("error", () => {});
    const lines = createInterface({ input: this.child.stdout! });
    const read = new Promise<void>((resolve) => lines.once("close", resolve));
    this.ended = this.exited.then(async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([read, new Promise<void>((resolve) => (timer = setTimeout(resolve, LAST_LINES_MS)))]);
      clearTimeout(timer);
    });
    lines.on("line", (line) => {
      if (line.trim() === "") return;
      let message: Message;
      try {
        message = JSON.parse(line) as Message;
      } catch {
        return;
      }
      const own = typeof message.id === "string" && message.id.startsWith(FRONT_ID) ? this.waiting.get(message.id) : undefined;
      if (own) {
        this.waiting.delete(message.id as string);
        own(message);
        return;
      }
      onMessage(this, message, line);
    });
  }

  send(message: Message | string): void {
    this.child.stdin?.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);
  }

  /** Sends a request of the front's own and waits for its answer. */
  request(method: string, params: Record<string, unknown> | undefined, timeoutMs: number): Promise<Message> {
    const id = `${FRONT_ID}${++this.nextId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`no answer to ${method} within ${timeoutMs / 1000}s`));
      }, timeoutMs);
      this.waiting.set(id, (message) => {
        clearTimeout(timer);
        if (message.error !== undefined) reject(new Error(`${method} failed: ${JSON.stringify(message.error)}`));
        else resolve(message);
      });
      void this.exited.then((code) => {
        clearTimeout(timer);
        if (this.waiting.delete(id)) reject(new Error(`it exited (${code ?? "no code"}) before answering ${method}`));
      });
      this.send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  /** Lets the engine end on its own: its input closes, as at a session's end. */
  retire(): void {
    this.child.stdin?.end();
  }

  /** Retires the engine and waits for nothing more of it, so it no longer keeps this process alive. */
  abandon(): void {
    this.retire();
    this.child.stdout?.destroy();
    this.child.unref();
  }
}

/** The version an engine names in its answer to `initialize` or `server/discover`. */
function versionOf(message: Message): string | null {
  const meta = message.result?._meta as Record<string, unknown> | undefined;
  const info = (message.result?.serverInfo ?? meta?.[SERVER_INFO_META_KEY]) as { version?: unknown } | undefined;
  return typeof info?.version === "string" ? info.version : null;
}

/** The code-graph an engine names in that answer; null for one that names none, as an older build or a run from source. */
function codeGraphOf(message: Message): string | null {
  const version = (message.result?._meta as Record<string, unknown> | undefined)?.[CODE_GRAPH_KEY];
  return typeof version === "string" ? version : null;
}

/** The `_meta` an MCP 2026-07-28 request describes itself with, or null for an older protocol's request. */
function envelopeOf(message: Message): Record<string, unknown> | null {
  const meta = message.params?._meta as Record<string, unknown> | undefined;
  if (typeof meta?.[PROTOCOL_VERSION_META_KEY] !== "string") return null;
  return Object.fromEntries([PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY].map((key) => [key, meta[key]]));
}

function isListen(message: Message): boolean {
  return message.method === "subscriptions/listen";
}

function isOpening(message: Message): boolean {
  return message.method === "initialize" || message.method === "server/discover";
}

/** Whether an answer is a refusal the engine marked as one to run again on a build that reads the record. */
function asksForRerun(answer: Message): boolean {
  return answer.result?.isError === true && (answer.result._meta as Record<string, unknown> | undefined)?.[RERUN_KEY] === true;
}

/** Whether an answer only asks the host for the user's input: the host calls again, and the agent never reads this one. */
function asksForInput(answer: Message): boolean {
  return answer.result?.resultType === "input_required";
}

/** Whether a `subscriptions/listen` request asks to be told that the tool list changed. */
function wantsToolChanges(listen: Message): boolean {
  return (listen.params?.notifications as SubscriptionFilter | undefined)?.toolsListChanged === true;
}

/** Serves the host through an engine until the host closes the connection; resolves with the engine's exit code. */
export async function runFront(options: FrontOptions): Promise<number> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const { replacement, takeOver } = options;
  /** Lines written to the host that its connection has not taken yet. */
  let unflushed = 0;
  let onFlushed: () => void = () => {};
  const toHost = (message: Message | string) => {
    unflushed++;
    output.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`, () => {
      if (--unflushed > 0) return;
      onFlushed();
      tryLater();
    });
  };

  /** The host's `initialize` request, to repeat to a new engine; a host of MCP 2026-07-28 sends none. */
  let initialize: Message | null = takeOver?.initialize ?? null;
  /** The request that opened the engine of the last move; null before the first. */
  let opening: Message | null = takeOver?.opening ?? null;
  /**
   * Every request the host still waits for, by its id. A `subscriptions/listen` is answered only when
   * it ends, so a move takes it to the new engine; any other stays with the engine it was sent to.
   */
  const requests = new Map<string | number, HostRequest>();
  /** Requests engines sent to the host, by the id the host sees. */
  const engineRequests = new Map<string, EngineRequest>();
  let engineRequestCount = takeOver?.engineRequestCount ?? 0;
  /** The replaced engines that still hold requests, each with the version it runs. */
  const draining = new Map<Engine, string>();
  /** The replaced engine that is still asked for its tools, which keeps it from retiring. */
  let listing: Engine | null = null;
  const toolCursors = new Map<string, ToolPage & { cancelExpiry: () => void }>();
  const scheduleToolCursorExpiry = options.scheduleToolCursorExpiry ?? ((expire, delayMs) => {
    const timer = setTimeout(expire, delayMs);
    return () => clearTimeout(timer);
  });
  /** Every engine whose process has not ended, or whose last line is not read. */
  const alive = new Set<Engine>();
  let engineVersion: string | null = takeOver?.engineVersion ?? null;
  /** Whether the front has still to follow its engine to the installed build. */
  let behind = false;
  /** Whether the front asks for, or is about, its replacement. */
  let replacing = false;
  /** Whether the session's engine is being ended for the replacement, or opened after it. */
  let betweenEngines = false;
  /** The code-graph each running engine named. */
  const codeGraphs = new Map<Engine, string>();
  /** The build and the code-graph a move to failed, which is not tried again. */
  let failedFor: { build: string; codeGraph: string | null } | null = null;
  let hostClosed = false;
  /** Whether the session's engine crashed, so no other may start. */
  let over = false;
  /** The reason the session waits, as last told to `onWait`. */
  let waitReason: string | null = null;
  const waitFor = (reason: string | null) => {
    if (reason === waitReason) return;
    waitReason = reason;
    options.onWait(reason);
  };

  /** Tells which code-graphs are loaded: at the session's engine's opening, after a move and once an engine ended. */
  const tellCodeGraphs = () => options.onCodeGraphs?.(codeGraphs.get(engine) ?? null, [...new Set(codeGraphs.values())]);

  /** Takes the versions the session's engine named in its answer to an opening, if it named any. */
  const runs = (answer: Message) => {
    const codeGraph = codeGraphOf(answer);
    if (codeGraph !== null && codeGraph !== codeGraphs.get(engine)) {
      codeGraphs.set(engine, codeGraph);
      tellCodeGraphs();
    }
    const version = versionOf(answer);
    if (version === null || version === engineVersion) return;
    engineVersion = version;
    options.onVersion(version);
  };

  /** Retires a replaced engine once it holds no host request or pending tool-list page. */
  const retireIfDone = (from: Engine | null) => {
    if (from === null || from === listing || !draining.has(from)) return;
    for (const request of requests.values()) if (request.engine === from || request.page?.engine === from) return;
    for (const page of toolCursors.values()) if (page.engine === from) return;
    draining.delete(from);
    from.retire();
  };

  const dropToolCursor = (token: string) => {
    const page = toolCursors.get(token);
    if (page === undefined) return;
    page.cancelExpiry();
    toolCursors.delete(token);
    retireIfDone(page.engine);
    tryLater();
  };

  /** Gives each host-visible cursor its own token, even when engines return the same cursor. */
  const keepToolCursor = (from: Engine, cursor: string): string => {
    if (toolCursors.size === TOOL_CURSOR_LIMIT) dropToolCursor(toolCursors.keys().next().value!);
    const token = randomUUID();
    toolCursors.set(token, { engine: from, cursor, cancelExpiry: scheduleToolCursorExpiry(() => dropToolCursor(token), TOOL_CURSOR_TTL_MS) });
    return token;
  };

  /**
   * What moves have still to tell the session, oldest first, each with the request that moved it.
   * A discovery request, JSON-RPC error or cancellation leaves the line for an answered tool call.
   */
  let owed: { text: string; request: HostRequest }[] = [];

  /** Keeps the note of a move owed until a tool result carries it, or returns a tool call's own refusal note. */
  const owe = (request: HostRequest, note: Note | null): Note | null => {
    if (note === null || note.onlyOnError) return request.message.method === "tools/call" ? note : null;
    owed.push({ text: note.toolChanges ? `${note.text} ${note.toolChanges}` : note.text, request });
    return null;
  };

  /** Gives the host the answer to a request, with the lines the front adds to it, if any. */
  const answerHost = (request: HostRequest, message: Message, line: string) => {
    const from = request.engine;
    requests.delete(request.message.id!);
    const { note } = request;
    const texts: string[] = [];
    if (asksForInput(message)) {
      if (note !== null && !note.onlyOnError) owed.unshift({ text: note.text, request });
    } else if (message.result) {
      let own = note !== null && (!note.onlyOnError || message.result.isError === true) ? note.text : null;
      if (request.message.method === "tools/call") {
        // A pending request keeps its note until the host gets its answer or cancels it.
        for (const { text, request: source } of owed) {
          if (awaited(source)) continue;
          // What its own move owes follows this call's own line, in one text.
          texts.push(source === request && own !== null ? `${own} ${text}` : text);
          if (source === request) own = null;
        }
        owed = owed.filter(({ request }) => awaited(request));
      }
      if (own !== null) texts.unshift(own);
    }
    if (texts.length > 0) {
      const content = Array.isArray(message.result!.content) ? message.result!.content : [];
      message.result!.content = [...content, ...texts.map((text) => ({ type: "text", text }))];
      toHost(message);
    } else toHost(line);
    retireIfDone(from);
  };

  /** Passes an engine's own request on to the host under an id no other engine's request has. */
  const askHost = (from: Engine, message: Message) => {
    const id = `${ENGINE_REQUEST_ID}${++engineRequestCount}`;
    engineRequests.set(id, { engine: from, id: message.id! });
    toHost({ ...message, id });
  };

  const fromEngine = (from: Engine, message: Message, line: string) => {
    if (from !== engine && !draining.has(from)) return;
    const hasId = message.id !== undefined && message.id !== null;
    if (message.method !== undefined && hasId) {
      askHost(from, message);
      return;
    }
    if (message.method === "notifications/cancelled") {
      // The engine takes back a request of its own, which the host knows under the front's id.
      for (const [id, asked] of engineRequests) {
        if (asked.engine !== from || asked.id !== message.params?.requestId) continue;
        engineRequests.delete(id);
        toHost({ ...message, params: { ...message.params, requestId: id } });
        return;
      }
    }
    const about = (message.params?._meta as Record<string, unknown> | undefined)?.[SUBSCRIPTION_ID_META_KEY] as string | number | undefined;
    if (about !== undefined) {
      // Nothing about a subscription the host cancelled, or that another engine took over, reaches the host.
      const subscription = requests.get(about);
      if (subscription?.engine !== from) return;
      if (message.method === "notifications/subscriptions/acknowledged") {
        if (subscription.acknowledged) return;
        subscription.acknowledged = true;
        // The engine lists no tool changes of its own; the front tells of them when it moves.
        if (wantsToolChanges(subscription.message)) message.params!.notifications = { ...(message.params!.notifications as object), toolsListChanged: true };
        toHost(message);
        return;
      }
    }
    if (message.method !== undefined || !hasId) {
      toHost(line);
      return;
    }
    // An answer the host no longer waits for, or not from this engine, is dropped.
    const request = requests.get(message.id!);
    if (request === undefined || request.engine !== from) return;
    if (request.message.method === "tools/call" && !request.refused && asksForRerun(message)) {
      request.refused = true;
      request.engine = null;
      retireIfDone(from);
      inTurn(() => runAgain(request, from, message, line));
      return;
    }
    if (isOpening(request.message) && message.result) {
      // The front can move the session to a build with other tools, so it says the list may change.
      const capabilities = (message.result.capabilities ?? {}) as Record<string, unknown>;
      message.result.capabilities = { ...capabilities, tools: { ...((capabilities.tools as object | undefined) ?? {}), listChanged: true } };
      if (from === engine) runs(message);
      answerHost(request, message, JSON.stringify(message));
      return;
    }
    if (request.message.method === "tools/list" && typeof message.result?.nextCursor === "string") {
      message.result.nextCursor = keepToolCursor(from, message.result.nextCursor);
      answerHost(request, message, JSON.stringify(message));
      return;
    }
    answerHost(request, message, line);
  };

  /** Answers what a replaced engine still held when it ended, so the host is not left waiting. */
  const endedWhileDraining = (from: Engine) => {
    const version = draining.get(from);
    if (version === undefined) return;
    draining.delete(from);
    for (const [id, request] of requests) {
      if (request.engine !== from && request.page?.engine !== from) continue;
      requests.delete(id);
      const message = request.page === undefined
        ? `${options.program} ${version}, which ran this request, ended before it answered. The session itself runs on. What the request had already done stays: check it before you send it again.`
        : `${options.program} ${version} ended before continuing the tool list. Start a new tools/list without a cursor.`;
      toHost({ jsonrpc: "2.0", id, error: { code: INTERNAL_ERROR, message } });
    }
  };

  const start = (command: string[], env: NodeJS.ProcessEnv) => {
    const started = new Engine(command, env, fromEngine);
    alive.add(started);
    void started.exited.then((code) => {
      if (started === engine && !hostClosed && !betweenEngines) void crashed(started, code ?? 1);
    });
    void started.ended.then(() => {
      endedWhileDraining(started);
      for (const [token, page] of toolCursors) if (page.engine === started) dropToolCursor(token);
      alive.delete(started);
      if (codeGraphs.delete(started)) tellCodeGraphs();
      for (const [id, asked] of engineRequests) if (asked.engine === started) engineRequests.delete(id);
      tryLater();
    });
    return started;
  };

  /**
   * An engine that ends while it serves ends the session's tool server with it: nothing of the front
   * keeps the process alive, so the host sees the connection close although it keeps its own end open.
   */
  const crashed = async (served: Engine, code: number) => {
    over = true;
    host.stop();
    // What it had answered still reaches the host.
    await served.ended;
    requests.clear();
    for (const token of toolCursors.keys()) dropToolCursor(token);
    for (const running of [served, ...alive]) running.abandon();
    finish(code);
  };

  let engine = start(options.ownEngine, options.env);
  let finish: (code: number) => void = () => {};
  let fail: (error: Error) => void = () => {};
  const done = new Promise<number>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });

  /** Opens an engine with the host's own opening, in the protocol of the host's calls; resolves to its answer. */
  const open = async (next: Engine, request: Message): Promise<Message> => {
    const answer = await next.request(request.method!, request.params, MOVE_TIMEOUT_MS);
    if (request.method === "initialize") next.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    else {
      const protocol = (request.params!._meta as Record<string, unknown>)[PROTOCOL_VERSION_META_KEY] as string;
      const supported = (answer.result as Partial<DiscoverResult> | undefined)?.supportedVersions;
      if (!supported?.includes(protocol)) throw new Error(`server/discover does not offer protocol version ${protocol}`);
    }
    return answer;
  };

  /**
   * Opens `subscriptions` on the session's new engine. When it may serve other tools the host is told to
   * ask for the list again: one of MCP 2026-07-28 hears of it only on a subscription that asked.
   */
  const subscribeAgain = (subscriptions: HostRequest[], toolsChanged: boolean) => {
    if (toolsChanged && opening?.method === "initialize") toHost({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    for (const request of subscriptions) {
      if (!awaited(request)) continue;
      sendOn(request);
      if (toolsChanged && wantsToolChanges(request.message)) toHost({ jsonrpc: "2.0", method: "notifications/tools/list_changed", params: { _meta: { [SUBSCRIPTION_ID_META_KEY]: request.message.id } } });
    }
  };

  /** Records why the session cannot move, with how to move it by hand. */
  const cannotMove = (reason: string) => options.onMoveFailed(`${reason}; to move it, ${options.restartHost}`);

  /** Whether the session's engine loaded another code-graph than `inUse`, the one the engine's own build has in use. */
  const isOtherCodeGraph = (inUse: string | null) => inUse !== null && codeGraphs.has(engine) && codeGraphs.get(engine) !== inUse;

  /** Every tool an engine lists, asked in the protocol of the host's calls, whose `_meta` is `envelope`; null when it does not list them in time. */
  const toolsOf = async (asked: Engine, envelope: Record<string, unknown> | null): Promise<unknown[] | null> => {
    const deadline = Date.now() + TOOL_LIST_TIMEOUT_MS;
    const tools: unknown[] = [];
    let cursor: unknown;
    try {
      do {
        const left = deadline - Date.now();
        if (left <= 0) return null;
        const params = { ...(envelope === null ? {} : { _meta: envelope }), ...(cursor === undefined ? {} : { cursor }) };
        const { result } = await asked.request("tools/list", params, left);
        if (!Array.isArray(result?.tools)) return null;
        tools.push(...result.tools);
        cursor = result.nextCursor;
      } while (typeof cursor === "string");
      return tools;
    } catch {
      return null;
    }
  };

  /** Says how the tools changed between the engine a move left and the one it opened; never throws, as the session has moved. */
  const toolChangesBetween = async (old: Engine, next: Engine, envelope: Record<string, unknown> | null): Promise<string> => {
    listing = old;
    const [before, after] = await Promise.all([toolsOf(old, envelope), toolsOf(next, envelope)]);
    listing = null;
    try {
      return describeToolChanges(before, after, options.reloadTools, options.directSkillPath);
    } catch {
      // A schema the comparison cannot take, such as one nested too deep.
      return describeToolChanges(null, null, options.reloadTools, options.directSkillPath);
    }
  };

  /** Moves the session to the installed build when that is another than its own, or uses another code-graph; the engine it leaves drains. Returns the line for a tool result, or null. */
  const maybeMove = async (message: Message): Promise<Note | null> => {
    if (options.installedEngine === null || over) return null;
    // A refusal in a session that stays for good says how to move it, whatever the refusal advises.
    const stays: Note = { text: `${options.program} cannot move this session to another build by itself. To move it, ${options.restartHost}.`, onlyOnError: true };
    const envelope = envelopeOf(message);
    // A host whose opening told no version, as with a refused `server/discover`: the front asks the engine itself.
    if (engineVersion === null && envelope !== null) {
      const answer = await engine.request("server/discover", { _meta: envelope }, MOVE_TIMEOUT_MS).catch(() => null);
      if (answer !== null) runs(answer);
    }
    // A new engine is opened in the protocol of the host's calls.
    if (envelope === null && initialize === null) {
      cannotMove(NO_INITIALIZE);
      return stays;
    }
    if (engineVersion === null) {
      // An opening still on its way may yet name the version.
      if ([...requests.values()].some((request) => isOpening(request.message))) return null;
      cannotMove(NO_ENGINE_VERSION);
      return stays;
    }
    const installed = options.installedVersion();
    waitFor(installed === null ? NO_INSTALLED_VERSION : null);
    if (installed === null) return null;
    const codeGraph = options.codeGraphInUse?.(installed) ?? null;
    const otherBuild = installed !== engineVersion;
    if (!otherBuild && !isOtherCodeGraph(codeGraph)) return null;
    // A failed move is told by onMoveFailed.
    if (failedFor !== null && failedFor.build === installed && failedFor.codeGraph === codeGraph) return stays;
    const from = engineVersion;
    const fromCodeGraph = codeGraphs.get(engine);
    const next = start(options.installedEngine, otherBuild ? { ...options.env, [MOVED_FROM_VARIABLE]: from } : options.env);
    try {
      const request: Message = envelope === null ? { method: "initialize", params: initialize!.params } : { method: "server/discover", params: { _meta: envelope } };
      const answer = await open(next, request);
      opening = request;
      const old = engine;
      engine = next;
      draining.set(old, from);
      engineVersion = versionOf(answer) ?? installed;
      options.onVersion(engineVersion);
      const loaded = codeGraphOf(answer);
      if (loaded !== null) codeGraphs.set(next, loaded);
      tellCodeGraphs();
      subscribeAgain([...requests.values()].filter((held) => held.engine === old && isListen(held.message)), true);
      behind = true;
      replacement?.onStays(null);
      // Another code-graph can bring other tools too, as the engine serves its tools.
      const toolChanges = await toolChangesBetween(old, next, envelope);
      retireIfDone(old);
      const change = otherBuild ? `${from} to ${engineVersion}` : `code-graph ${fromCodeGraph} to ${loaded ?? codeGraph}`;
      return { text: `${options.program} moved this session from ${change}.`, onlyOnError: false, toolChanges };
    } catch (error) {
      next.child.kill();
      failedFor = { build: installed, codeGraph };
      const reason = cleanMessageOf(error);
      cannotMove(reason);
      const change = otherBuild ? `${options.program} ${installed} is installed, but this session stays on ${from}` : `code-graph ${codeGraph} is in use, but this session stays on ${fromCodeGraph}`;
      return { text: `${change}: its tool server could not move (${reason}). To move it, ${options.restartHost}.`, onlyOnError: false };
    }
  };

  /** Whether the host still waits for `request`: it was neither cancelled nor answered. */
  const awaited = (request: HostRequest) => requests.get(request.message.id!) === request;

  /** Hands a request to the engine the session runs. */
  const sendOn = (request: HostRequest) => {
    request.engine = engine;
    engine.send(request.line);
  };

  /** Resumes a tool list on the engine that supplied its preceding page. */
  const continueToolList = (request: HostRequest) => {
    const { page } = request;
    if (page === undefined) {
      const answer: Message = {
        jsonrpc: "2.0",
        id: request.message.id,
        error: { code: -32602, message: "Invalid or expired tool list cursor. Start a new tools/list without a cursor." },
      };
      answerHost(request, answer, JSON.stringify(answer));
      return;
    }
    request.engine = page.engine;
    delete request.page;
    page.engine.send({ ...request.message, params: { ...request.message.params, cursor: page.cursor } });
  };

  /**
   * Runs a call that `from` refused for a newer record once more on the installed build, moving the
   * session there first when needed. With no other build to run it on, the host gets the refusal.
   */
  const runAgain = async (request: HostRequest, from: Engine, refusal: Message, line: string) => {
    if (hostClosed || !awaited(request)) return;
    const note = await maybeMove(request.message);
    if (engine === from) {
      request.note = owe(request, note) ?? request.note;
      if (awaited(request)) answerHost(request, refusal, line);
      return;
    }
    // Its own line replaces the move's; the tool changes are owed as any move's.
    if (note?.toolChanges) owed.push({ text: note.toolChanges, request });
    if (!awaited(request)) return;
    request.note = {
      text: `${options.program} ran this call twice: an update landed while it ran, and the build it started on could not write the updated record. This is the answer of the second run, on ${engineVersion}; what the first run had already done stays.`,
      onlyOnError: false,
    };
    sendOn(request);
  };

  // Host messages and second runs are handled one at a time, so two moves never overlap.
  let queue = Promise.resolve();
  let queued = 0;
  const inTurn = (work: () => Promise<void> | void) => {
    queued++;
    queue = queue.then(work).finally(() => {
      queued--;
      tryLater();
    });
  };

  /**
   * Whether the front may be replaced: the host waits for no answer but its subscriptions', no engine
   * but the session's own runs, no tool list is between pages, nothing is on its way to or from the
   * host, and the session was told of every move.
   */
  const isQuiet = () =>
    !over &&
    queued === 0 &&
    owed.length === 0 &&
    toolCursors.size === 0 &&
    unflushed === 0 &&
    !host.midLine &&
    !host.ended &&
    engineRequests.size === 0 &&
    alive.size === 1 &&
    alive.has(engine) &&
    [...requests.values()].every((request) => isListen(request.message));

  /** Looks for a quiet moment once what is under way in this turn is over. */
  const tryLater = () => {
    if (replacement !== undefined && behind && !replacing) setImmediate(() => void tryReplace());
  };

  /** Replaces this process with the installed build at a quiet moment, when that build takes a front over. */
  const tryReplace = async () => {
    if (!behind || replacing || !isQuiet()) return;
    replacing = true;
    try {
      const next = await replacement!.successor();
      if (typeof next === "string") stays(next);
      // A build installed, or a code-graph put in use, since the move is picked up at the next tool call or first-page tool list.
      else if (next.version === engineVersion && next.current() && !isOtherCodeGraph(options.codeGraphInUse?.(engineVersion) ?? null) && isQuiet()) await replaceBy(next);
    } finally {
      replacing = false;
    }
  };

  /** Records why the front stays; it tries again after the next move. */
  const stays = (reason: string) => {
    behind = false;
    replacement!.onStays(reason);
  };

  /**
   * Ends the engine, so no process is left behind, and replaces this one. When the host writes and the
   * engine takes too long to end, or the replacement fails, this front goes on with a new engine.
   */
  const replaceBy = async (next: Successor) => {
    const leaving = engine;
    const codeGraph = codeGraphs.get(leaving);
    const subscriptions = [...requests.values()];
    betweenEngines = true;
    // Its end is no end of a subscription, which goes on with the next engine.
    for (const subscription of subscriptions) subscription.engine = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<false>((resolve) => {
      host.hold(() => {
        if (host.ended) resolve(false);
        else timer ??= setTimeout(() => resolve(false), options.holdMs ?? HOLD_MS);
      });
    });
    leaving.retire();
    const flushed = async () => {
      await leaving.ended;
      if (unflushed > 0) await new Promise<void>((resolve) => (onFlushed = resolve));
      return true;
    };
    const left = await Promise.race([flushed(), tooLate]);
    clearTimeout(timer);
    let failure: string | null = null;
    if (left) {
      // Every byte read by now is delivered before this callback. From here to the replacement nothing
      // awaits, so the event loop reads nothing more: what the host sends stays in the connection for
      // the new front. Pausing the stream instead could leave bytes read but never delivered.
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!host.ended && unflushed === 0 && next.current()) {
        try {
          replacement!.replace({
            engineVersion: engineVersion!,
            initialize,
            opening: opening!,
            subscriptions: subscriptions.map(({ line, acknowledged }) => ({ line, acknowledged })),
            engineRequestCount,
            unread: host.unread().toString("base64"),
          });
        } catch (error) {
          failure = cleanMessageOf(error);
        }
      }
    }
    if (host.ended && host.unread().length === 0) {
      // The session is over, and its engine ends already.
      host.release();
      return;
    }
    engine = start(options.installedEngine!, options.env);
    inTurn(() => reopen(subscriptions, codeGraph));
    host.release();
    if (failure !== null) stays(`replacing its process failed: ${failure}`);
  };

  /** Opens the session's new engine as the host opened the first one, with the host's open subscriptions. `codeGraph` is what the engine before it loaded, where that is known. */
  const reopen = async (subscriptions: HostRequest[], codeGraph?: string) => {
    betweenEngines = true;
    try {
      const answer = await open(engine, opening!);
      const version = versionOf(answer);
      const changed = (version !== null && version !== engineVersion) || (codeGraph !== undefined && codeGraph !== (codeGraphOf(answer) ?? undefined));
      runs(answer);
      subscribeAgain(subscriptions, changed);
      // Another build was installed meanwhile: this front is behind its engine again.
      if (changed) behind = true;
      betweenEngines = false;
    } catch (error) {
      // No engine serves the host any more: the process ends, so the host sees the connection close.
      engine.child.kill();
      host.stop();
      fail(new Error(`this session's tool server could not start again: ${cleanMessageOf(error)}. To go on, ${options.restartHost}.`));
    }
  };

  const fromHost = (line: string) => {
    if (line.trim() === "") return;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      // Not JSON: the engine answers it.
      inTurn(() => engine.send(line));
      return;
    }
    if (message.method !== "ping") options.onHostMessage?.();
    // The host's answer goes to the engine that asked, which may be one that drains.
    const asked = message.method === undefined && typeof message.id === "string" ? engineRequests.get(message.id) : undefined;
    if (asked !== undefined) {
      engineRequests.delete(message.id as string);
      asked.engine.send({ ...message, id: asked.id });
      tryLater();
      return;
    }
    // An answer to an engine that ended, or that a front before this one ran, is dropped.
    if (message.method === undefined && typeof message.id === "string" && message.id.startsWith(ENGINE_REQUEST_ID)) return;
    // A cancel counts as soon as it arrives, so a move under way tells nothing of what it cancelled,
    // and a request still in the queue is never sent. The engine that holds the request hears of it;
    // it never answers one, so the request no longer holds that engine.
    const gone = message.method === "notifications/cancelled" ? message.params?.requestId : undefined;
    if (typeof gone === "string" || typeof gone === "number") {
      const cancelled = requests.get(gone);
      const holder = cancelled?.engine ?? null;
      requests.delete(gone);
      holder?.send(line);
      retireIfDone(holder ?? cancelled?.page?.engine ?? null);
      tryLater();
      return;
    }
    if (message.method === undefined || message.id === undefined || message.id === null) {
      inTurn(() => engine.send(line));
      return;
    }
    const request: HostRequest = { message, line, engine: null, note: null, refused: false, acknowledged: false };
    requests.set(message.id, request);
    const cursor = message.method === "tools/list" ? message.params?.cursor : undefined;
    if (typeof cursor === "string") {
      const page = toolCursors.get(cursor);
      if (page !== undefined) {
        request.page = { engine: page.engine, cursor: page.cursor };
        dropToolCursor(cursor);
      }
    }
    if (message.method === "tools/call" && options.onToolCallMeta !== undefined) {
      try {
        options.onToolCallMeta(message.params?._meta);
      } catch {
        // A failing observer never stops the host's call.
      }
    }
    inTurn(async () => {
      if (!awaited(request)) return;
      if (message.method === "initialize") initialize = message;
      if (cursor !== undefined) {
        continueToolList(request);
        return;
      }
      if (message.method === "tools/call" || message.method === "tools/list") request.note = owe(request, await maybeMove(message));
      if (awaited(request)) sendOn(request);
    });
  };
  const onHostEnd = () => {
    void queue.then(async () => {
      hostClosed = true;
      const last = engine;
      const others = [...draining.keys()];
      for (const token of toolCursors.keys()) dropToolCursor(token);
      for (const running of [last, ...others]) running.retire();
      const code = await last.exited;
      await Promise.all(others.map((other) => other.exited));
      finish(code ?? 0);
    });
  };

  const host = new HostInput(input, fromHost, onHostEnd);
  if (takeOver !== undefined) {
    const subscriptions = takeOver.subscriptions.map(({ line, acknowledged }): HostRequest => ({ message: JSON.parse(line) as Message, line, engine: null, note: null, refused: false, acknowledged }));
    for (const subscription of subscriptions) requests.set(subscription.message.id!, subscription);
    inTurn(() => reopen(subscriptions));
    // What the front before this one read and did not handle comes before all the host sends now.
    host.read(Buffer.from(takeOver.unread, "base64"));
  }
  return done;
}
