// The tool server in two parts (trustmybot/tmb#159). The front holds the host's connection for
// the whole session and passes every message through to the engine, a child tmb that serves the
// tools. When a newer build is installed, the session's next tool call has the front start the
// installed build's engine and open it as the host opened the old one, whatever tasks are open
// (docs/flows/1_INSTALL.md, "Hot update"), so the host sees no break. The old engine drains: it
// answers the requests it already holds, then ends. A call it refuses because the record is newer
// runs once more on the installed build, and the host gets that answer alone. A host opens with `initialize`, or, from
// MCP 2026-07-28, with `server/discover`: then every request carries its own `_meta`, and the one
// thing to carry over is an open `subscriptions/listen`. When the move fails, the old engine keeps
// serving and the session is told how to restart the tool server in its host.
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, type DiscoverResult, PROTOCOL_VERSION_META_KEY, SERVER_INFO_META_KEY, SUBSCRIPTION_ID_META_KEY, type SubscriptionFilter } from "@modelcontextprotocol/server";
import { RERUN_KEY } from "../../engine/index.ts";

/** A line for the answer of a tool call: added to any answer, or only to a refusal (`isError`). */
type Note = { text: string; onlyOnError: boolean };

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
  /** A line to add to its answer. */
  note: Note | null;
  /** Whether it was refused for a newer record, so its one more run is used. */
  refused: boolean;
  /** For a subscription opened again on a new engine: the host already has its acknowledgement. */
  reopened: boolean;
};

/** A request an engine sent to the host: which engine asked, and under which id of its own. */
type EngineRequest = { engine: Engine; id: string | number };

/** JSON-RPC's internal error, for a request whose engine ended before it answered. */
const INTERNAL_ERROR = -32603;
/** How long an ended engine's last lines may take to arrive: a process it started can hold its output open. */
const LAST_LINES_MS = 1_000;
/** How long a new engine has to answer the opening exchange before the move counts as failed. */
const MOVE_TIMEOUT_MS = 30_000;
/** Why a session whose installed build cannot be asked for its version waits. */
const NO_INSTALLED_VERSION = "the installed build did not say its version";
/** Why a session cannot move at a call of an older protocol whose host sent no `initialize`. */
const NO_INITIALIZE = "the host sent no initialize, which a move needs for a call that names no protocol version";
/** Why a session whose engine's version the front cannot learn cannot move. */
const NO_ENGINE_VERSION = "its tool server did not say which version it runs";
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
  /** Env for every engine. A moved-in engine also gets TMB_MOVED_FROM, the version it replaces. */
  env: NodeJS.ProcessEnv;
  /** Called when the engine the session runs changes version: at its first answer, and after a move. */
  onVersion: (version: string) => void;
  /** Called when the reason the session waits for another build changes, with null once it no longer waits. */
  onWait: (reason: string | null) => void;
  /** Called when the session cannot move, with why and how to reconnect. */
  onMoveFailed: (reason: string) => void;
  /** What the Human does in this host to restart the tool server, in the host's words. */
  reconnect: string;
  /** The program's name, for the lines the session reads. */
  program: string;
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
}

/** The version an engine names in its answer to `initialize` or `server/discover`. */
function versionOf(message: Message): string | null {
  const meta = message.result?._meta as Record<string, unknown> | undefined;
  const info = (message.result?.serverInfo ?? meta?.[SERVER_INFO_META_KEY]) as { version?: unknown } | undefined;
  return typeof info?.version === "string" ? info.version : null;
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

/** Whether a `subscriptions/listen` request asks to be told that the tool list changed. */
function wantsToolChanges(listen: Message): boolean {
  return (listen.params?.notifications as SubscriptionFilter | undefined)?.toolsListChanged === true;
}

/** Serves the host through an engine until the host closes the connection; resolves with the engine's exit code. */
export async function runFront(options: FrontOptions): Promise<number> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const toHost = (message: Message | string) => output.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);

  /** The host's `initialize` request, to repeat to a new engine; a host of MCP 2026-07-28 sends none. */
  let initialize: Message | null = null;
  /**
   * Every request the host still waits for, by its id. A `subscriptions/listen` is answered only when
   * it ends, so a move takes it to the new engine; any other stays with the engine it was sent to.
   */
  const requests = new Map<string | number, HostRequest>();
  /** Requests engines sent to the host, by the id the host sees. */
  const engineRequests = new Map<string, EngineRequest>();
  let engineRequestCount = 0;
  /** The replaced engines that still hold requests, each with the version it runs. */
  const draining = new Map<Engine, string>();
  let engineVersion: string | null = null;
  let failedFor: string | null = null;
  let hostClosed = false;
  /** The reason the session waits, as last told to `onWait`. */
  let waitReason: string | null = null;
  const waitFor = (reason: string | null) => {
    if (reason === waitReason) return;
    waitReason = reason;
    options.onWait(reason);
  };

  /** Takes the version the session's engine named, if it named one. */
  const runs = (version: string | null) => {
    if (version === null || version === engineVersion) return;
    engineVersion = version;
    options.onVersion(version);
  };

  /** Retires a replaced engine once it holds no request of the host's. */
  const retireIfDone = (from: Engine | null) => {
    if (from === null || !draining.has(from)) return;
    for (const request of requests.values()) if (request.engine === from) return;
    draining.delete(from);
    from.retire();
  };

  /** Gives the host the answer to a request, with the line the front adds to it, if any. */
  const answerHost = (request: HostRequest, message: Message, line: string) => {
    const from = request.engine;
    requests.delete(request.message.id!);
    const { note } = request;
    if (note !== null && message.result && (!note.onlyOnError || message.result.isError === true)) {
      const content = Array.isArray(message.result.content) ? message.result.content : [];
      message.result.content = [...content, { type: "text", text: note.text }];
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
        if (subscription.reopened) {
          subscription.reopened = false;
          return;
        }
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
      if (from === engine) runs(versionOf(message));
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
      if (request.engine !== from) continue;
      requests.delete(id);
      const message = `${options.program} ${version}, which ran this request, ended before it answered. The session itself runs on. What the request had already done stays: check it before you send it again.`;
      toHost({ jsonrpc: "2.0", id, error: { code: INTERNAL_ERROR, message } });
    }
  };

  const start = (command: string[], env: NodeJS.ProcessEnv) => {
    const started = new Engine(command, env, fromEngine);
    void started.exited.then((code) => {
      // An engine that ends while it serves ends the session's tool server with it.
      if (started === engine && !hostClosed) finish(code ?? 1);
    });
    void started.ended.then(() => endedWhileDraining(started));
    return started;
  };

  let engine = start(options.ownEngine, options.env);
  let finish: (code: number) => void = () => {};
  const done = new Promise<number>((resolve) => {
    finish = resolve;
  });

  /** Records why the session cannot move, with how to move it by hand. */
  const cannotMove = (reason: string) => options.onMoveFailed(`${reason}; to move it, ${options.reconnect}`);

  /** Moves the session to the installed build when one other than its own is there; the engine it leaves drains. Returns the line for this call's answer, or null. */
  const maybeMove = async (call: Message): Promise<Note | null> => {
    if (options.installedEngine === null) return null;
    // A refusal in a session that stays for good says how to move it, whatever the refusal advises.
    const stays: Note = { text: `${options.program} cannot move this session to another build by itself. To move it, ${options.reconnect}.`, onlyOnError: true };
    const envelope = envelopeOf(call);
    // A host whose opening told no version, as with a refused `server/discover`: the front asks the engine itself.
    if (engineVersion === null && envelope !== null) {
      const answer = await engine.request("server/discover", { _meta: envelope }, MOVE_TIMEOUT_MS).catch(() => null);
      if (answer !== null) runs(versionOf(answer));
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
    if (installed === null || installed === engineVersion || installed === failedFor) {
      // A failed move is told by onMoveFailed; with no other build there is nothing to wait for.
      waitFor(installed === null ? NO_INSTALLED_VERSION : null);
      return installed !== null && installed === failedFor ? stays : null;
    }
    waitFor(null);
    const from = engineVersion;
    const next = start(options.installedEngine, { ...options.env, TMB_MOVED_FROM: from });
    try {
      let answer: Message;
      if (envelope === null) {
        answer = await next.request("initialize", initialize!.params, MOVE_TIMEOUT_MS);
        next.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      } else {
        answer = await next.request("server/discover", { _meta: envelope }, MOVE_TIMEOUT_MS);
        const protocol = envelope[PROTOCOL_VERSION_META_KEY] as string;
        const supported = (answer.result as Partial<DiscoverResult> | undefined)?.supportedVersions;
        if (!supported?.includes(protocol)) throw new Error(`server/discover does not offer protocol version ${protocol}`);
      }
      const old = engine;
      engine = next;
      draining.set(old, from);
      engineVersion = versionOf(answer) ?? installed;
      options.onVersion(engineVersion);
      // The new build may serve other tools; the host asks for the list again. A host of MCP
      // 2026-07-28 hears of it only on a subscription that asked, which the new engine takes over.
      if (envelope === null) toHost({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      for (const [id, request] of requests) {
        if (request.engine !== old || !isListen(request.message)) continue;
        request.reopened = true;
        request.engine = engine;
        engine.send(request.line);
        if (wantsToolChanges(request.message)) toHost({ jsonrpc: "2.0", method: "notifications/tools/list_changed", params: { _meta: { [SUBSCRIPTION_ID_META_KEY]: id } } });
      }
      retireIfDone(old);
      return { text: `${options.program} moved this session from ${from} to ${engineVersion}.`, onlyOnError: false };
    } catch (error) {
      next.child.kill();
      failedFor = installed;
      const reason = error instanceof Error ? error.message : String(error);
      cannotMove(reason);
      return { text: `${options.program} ${installed} is installed, but this session stays on ${from}: its tool server could not move (${reason}). To move it, ${options.reconnect}.`, onlyOnError: false };
    }
  };

  /** Whether the host still waits for `request`: it was neither cancelled nor answered. */
  const awaited = (request: HostRequest) => requests.get(request.message.id!) === request;

  /** Hands a request to the engine the session runs. */
  const sendOn = (request: HostRequest) => {
    request.engine = engine;
    engine.send(request.line);
  };

  /**
   * Runs a call that `from` refused for a newer record once more on the installed build, moving the
   * session there first when needed. With no other build to run it on, the host gets the refusal.
   */
  const runAgain = async (request: HostRequest, from: Engine, refusal: Message, line: string) => {
    if (hostClosed || !awaited(request)) return;
    const note = await maybeMove(request.message);
    if (!awaited(request)) return;
    if (engine === from) {
      request.note = note ?? request.note;
      answerHost(request, refusal, line);
      return;
    }
    request.note = {
      text: `${options.program} ran this call twice: an update landed while it ran, and the build it started on could not write the updated record. This is the answer of the second run, on ${engineVersion}; what the first run had already done stays.`,
      onlyOnError: false,
    };
    sendOn(request);
  };

  // Host messages and second runs are handled one at a time, so two moves never overlap.
  let queue = Promise.resolve();
  const inTurn = (work: () => Promise<void> | void) => {
    queue = queue.then(work);
  };
  const lines = createInterface({ input });
  lines.on("line", (line) => {
    if (line.trim() === "") return;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      // Not JSON: the engine answers it.
      inTurn(() => engine.send(line));
      return;
    }
    // The host's answer goes to the engine that asked, which may be one that drains.
    const asked = message.method === undefined && typeof message.id === "string" ? engineRequests.get(message.id) : undefined;
    if (asked !== undefined) {
      engineRequests.delete(message.id as string);
      asked.engine.send({ ...message, id: asked.id });
      return;
    }
    // A cancel counts as soon as it arrives, so a move under way tells nothing of what it cancelled,
    // and a request still in the queue is never sent. The engine that holds the request hears of it;
    // it never answers one, so the request no longer holds that engine.
    const gone = message.method === "notifications/cancelled" ? message.params?.requestId : undefined;
    if (typeof gone === "string" || typeof gone === "number") {
      const holder = requests.get(gone)?.engine ?? null;
      requests.delete(gone);
      holder?.send(line);
      retireIfDone(holder);
      return;
    }
    if (message.method === undefined || message.id === undefined || message.id === null) {
      inTurn(() => engine.send(line));
      return;
    }
    const request: HostRequest = { message, line, engine: null, note: null, refused: false, reopened: false };
    requests.set(message.id, request);
    inTurn(async () => {
      if (!awaited(request)) return;
      if (message.method === "initialize") initialize = message;
      if (message.method === "tools/call") request.note = await maybeMove(message);
      if (awaited(request)) sendOn(request);
    });
  });
  lines.once("close", () => {
    void queue.then(async () => {
      hostClosed = true;
      const last = engine;
      const others = [...draining.keys()];
      for (const running of [last, ...others]) running.retire();
      const code = await last.exited;
      await Promise.all(others.map((other) => other.exited));
      finish(code ?? 0);
    });
  });
  return done;
}
