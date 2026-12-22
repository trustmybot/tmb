// The tool server in two parts (trustmybot/tmb#159). The front holds the host's connection for
// the whole session and passes every message through to the engine, a child tmb that serves the
// tools. When a newer build is installed and the session is between two tool calls, whatever
// tasks are open (docs/flows/1_INSTALL.md, "Hot update"), the front starts the installed build's
// engine, opens it as the host opened the old one, and retires the old one, so the host sees no
// break and the session moves to the new build by itself. A host opens with `initialize`, or, from
// MCP 2026-07-28, with `server/discover`: then every request carries its own `_meta`, and the one
// thing to carry over is an open `subscriptions/listen`. When the move fails, the old engine keeps
// serving and the session is told how to restart the tool server in its host.
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, type DiscoverResult, PROTOCOL_VERSION_META_KEY, SERVER_INFO_META_KEY, SUBSCRIPTION_ID_META_KEY, type SubscriptionFilter } from "@modelcontextprotocol/server";

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: unknown };

/** How long a new engine has to answer the opening exchange before the move counts as failed. */
const MOVE_TIMEOUT_MS = 30_000;
/** Why a session waits while a call it sent is still unanswered. */
const OWN_CALL_RUNNING = "a call of its own is still running";
/** Why a session whose host never opened the connection cannot move. */
const NO_OPENING = "the host opened the connection with neither initialize nor server/discover, which a move needs";
/** Ids of the front's own requests to an engine, never one a host would use. */
const FRONT_ID = "tmb-front-";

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
  exited: Promise<number | null>;

  constructor(command: string[], env: NodeJS.ProcessEnv, onMessage: (engine: Engine, message: Message, line: string) => void) {
    this.child = spawn(command[0]!, command.slice(1), { env, stdio: ["pipe", "pipe", "inherit"] });
    this.exited = new Promise((resolve) => {
      this.child.once("exit", (code) => resolve(code));
      this.child.once("error", () => resolve(null));
    });
    createInterface({ input: this.child.stdout! }).on("line", (line) => {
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
  /** Whether the host sent `initialize` or `server/discover`. */
  let opened = false;
  /** Ids of the opening requests the engine has not answered yet. */
  const openings = new Set<string | number>();
  /** The host's open `subscriptions/listen` requests by id. They are answered only when they end, so none holds a move. */
  const subscriptions = new Map<string | number, Message>();
  /** Subscriptions opened again on a new engine, whose acknowledgement the host already has. */
  const reopened = new Set<string | number>();
  let engineVersion: string | null = null;
  let failedFor: string | null = null;
  /** Requests the host sent that the engine has not answered yet. */
  const inFlight = new Set<string | number>();
  /** A line to add to the answer of the tool call with this id. */
  const notes = new Map<string | number, string>();
  let hostClosed = false;
  /** The reason the session waits, as last told to `onWait`. */
  let waitReason: string | null = null;
  const waitFor = (reason: string | null) => {
    if (reason === waitReason) return;
    waitReason = reason;
    options.onWait(reason);
  };

  const fromEngine = (from: Engine, message: Message, line: string) => {
    if (from !== engine) return;
    const answer = message.method === undefined && message.id !== undefined && message.id !== null;
    if (answer) {
      inFlight.delete(message.id!);
      subscriptions.delete(message.id!);
    }
    if (message.method === "notifications/subscriptions/acknowledged") {
      const id = (message.params?._meta as Record<string, unknown> | undefined)?.[SUBSCRIPTION_ID_META_KEY] as string | number;
      if (reopened.delete(id)) return;
      const listen = subscriptions.get(id);
      // The engine lists no tool changes of its own; the front tells of them when it moves.
      if (listen !== undefined && wantsToolChanges(listen)) message.params!.notifications = { ...(message.params!.notifications as object), toolsListChanged: true };
      toHost(message);
      return;
    }
    if (answer && openings.delete(message.id!) && message.result) {
      // The front can move the session to a build with other tools, so it says the list may change.
      const capabilities = (message.result.capabilities ?? {}) as Record<string, unknown>;
      message.result.capabilities = { ...capabilities, tools: { ...((capabilities.tools as object | undefined) ?? {}), listChanged: true } };
      engineVersion = versionOf(message);
      if (engineVersion !== null) options.onVersion(engineVersion);
      toHost(message);
      return;
    }
    const note = answer ? notes.get(message.id!) : undefined;
    if (note !== undefined && message.result) {
      notes.delete(message.id!);
      const content = Array.isArray(message.result.content) ? message.result.content : [];
      message.result.content = [...content, { type: "text", text: note }];
      toHost(message);
      return;
    }
    toHost(line);
  };

  const start = (command: string[], env: NodeJS.ProcessEnv) => {
    const started = new Engine(command, env, fromEngine);
    void started.exited.then((code) => {
      // An engine that ends while it serves ends the session's tool server with it.
      if (started === engine && !hostClosed) finish(code ?? 1);
    });
    return started;
  };

  let engine = start(options.ownEngine, options.env);
  let finish: (code: number) => void = () => {};
  const done = new Promise<number>((resolve) => {
    finish = resolve;
  });

  /** Records why the session cannot move, with how to move it by hand. */
  const cannotMove = (reason: string) => options.onMoveFailed(`${reason}; to move it, ${options.reconnect}`);
  let toldNoOpening = false;

  /** Moves the session to the installed build when one other than its own is there and none of its own calls is still running. Returns the line to tell the session, or null. */
  const maybeMove = async (call: Message): Promise<string | null> => {
    const envelope = envelopeOf(call);
    // A new engine is opened in the protocol of the host's calls.
    if (options.installedEngine === null || engineVersion === null || (envelope === null && initialize === null)) return null;
    const installed = options.installedVersion();
    if (installed === null || installed === engineVersion || installed === failedFor) {
      // No other build to wait for; a failed move is told by onMoveFailed.
      waitFor(null);
      return null;
    }
    if (inFlight.size > 0) {
      waitFor(OWN_CALL_RUNNING);
      return null;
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
      old.retire();
      engineVersion = versionOf(answer) ?? installed;
      options.onVersion(engineVersion);
      // The new build may serve other tools; the host asks for the list again. A host of MCP
      // 2026-07-28 hears of it only on a subscription that asked, which the new engine takes over.
      if (envelope === null) toHost({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      for (const [id, listen] of subscriptions) {
        reopened.add(id);
        engine.send(listen);
        if (wantsToolChanges(listen)) toHost({ jsonrpc: "2.0", method: "notifications/tools/list_changed", params: { _meta: { [SUBSCRIPTION_ID_META_KEY]: id } } });
      }
      return `${options.program} moved this session from ${from} to ${engineVersion}.`;
    } catch (error) {
      next.child.kill();
      failedFor = installed;
      const reason = error instanceof Error ? error.message : String(error);
      cannotMove(reason);
      return `${options.program} ${installed} is installed, but this session stays on ${from}: its tool server could not move (${reason}). To move it, ${options.reconnect}.`;
    }
  };

  // Host messages are handled one at a time, so a move never starts while a request is on its way.
  let queue = Promise.resolve();
  const lines = createInterface({ input });
  lines.on("line", (line) => {
    queue = queue.then(async () => {
      if (line.trim() === "") return;
      let message: Message;
      try {
        message = JSON.parse(line) as Message;
      } catch {
        engine.send(line);
        return;
      }
      const request = message.method !== undefined && message.id !== undefined && message.id !== null;
      if (request && (message.method === "initialize" || message.method === "server/discover")) {
        if (message.method === "initialize") initialize = message;
        opened = true;
        openings.add(message.id!);
      } else if (request && !opened && !toldNoOpening && message.method !== "ping" && options.installedEngine !== null) {
        toldNoOpening = true;
        cannotMove(NO_OPENING);
      }
      if (request && message.method === "tools/call") {
        const note = await maybeMove(message);
        if (note !== null) notes.set(message.id!, note);
      }
      if (request && message.method === "subscriptions/listen") subscriptions.set(message.id!, message);
      else if (request) inFlight.add(message.id!);
      // A host cancels a call it no longer waits for, and the engine never answers it, so the call
      // no longer holds the session on its build. The engine still hears of it.
      const cancelled = message.method === "notifications/cancelled" ? message.params?.requestId : undefined;
      if (typeof cancelled === "string" || typeof cancelled === "number") {
        inFlight.delete(cancelled);
        notes.delete(cancelled);
        subscriptions.delete(cancelled);
        reopened.delete(cancelled);
      }
      engine.send(line);
    });
  });
  lines.once("close", () => {
    void queue.then(async () => {
      hostClosed = true;
      engine.retire();
      finish((await engine.exited) ?? 0);
    });
  });
  return done;
}
