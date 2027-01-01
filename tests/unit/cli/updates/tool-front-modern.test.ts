// A session whose host speaks MCP 2026-07-28 moves to the installed build at its next tool call or fresh tool list
// (docs/flows/1_INSTALL.md, "Hot update"). The engines are quick stand-ins (stall-engine.ts), as only
// the front is judged; tests/integration/cli/hot-update-front.test.ts moves a session between two of
// tmb's own.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY, SERVER_INFO_META_KEY, SUBSCRIPTION_ID_META_KEY } from "@modelcontextprotocol/server";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";

setDefaultTimeout(30_000);

const STALL_ENGINE = path.join(import.meta.dir, "stall-engine.ts");
const OWN = "1.0.0";
const INSTALLED = "2.0.0";
const META = {
  [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
  [CLIENT_INFO_META_KEY]: { name: "test", version: "1" },
  [CLIENT_CAPABILITIES_META_KEY]: {},
};

let scratch: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-front-modern-")));
  env = { ...process.env, HOME: scratch, XDG_CONFIG_HOME: scratch, XDG_DATA_HOME: scratch, XDG_STATE_HOME: scratch, XDG_CACHE_HOME: scratch, TMB_NO_UPDATE: "1" };
});

/** The fronts a test opened, ended after it so none leaves an engine running, also when it failed. */
const fronts: (() => Promise<number>)[] = [];

afterEach(async () => {
  for (const end of fronts.splice(0)) await end();
  rmSync(scratch, { recursive: true, force: true });
});

type Message = {
  id?: unknown;
  method?: string;
  params?: { notifications?: Record<string, unknown>; _meta?: Record<string, unknown> };
  result?: { isError?: boolean; capabilities?: { tools?: { listChanged?: boolean } }; content?: { text: string }[]; tools?: unknown[]; _meta?: Record<string, unknown> };
  error?: unknown;
};

const standIn = (version: string, ...more: string[]) => [process.execPath, STALL_ENGINE, version, "2026-07-28", ...more];
/** A stand-in that keeps a subscription open, as tmb's engine does. */
const listening = (version: string) => standIn(version, "listens");

/** A front on build OWN; `install()` puts INSTALLED in place of OWN. Every message to the host lands in `seen`. */
function session(installedEngine = listening(INSTALLED), ownEngine = listening(OWN)) {
  const input = new PassThrough();
  const output = new PassThrough();
  const seen: Message[] = [];
  const waiters: { matches: (message: Message) => boolean; resolve: (message: Message) => void }[] = [];
  createInterface({ input: output }).on("line", (line) => {
    const message = JSON.parse(line) as Message;
    seen.push(message);
    for (const waiter of waiters) if (waiter.matches(message)) waiter.resolve(message);
  });
  const next = (matches: (message: Message) => boolean) =>
    new Promise<Message>((resolve) => {
      waiters.push({ matches, resolve });
    });
  const failures: string[] = [];
  /** The session's entry, written as `tmb mcp` writes it from what the front reports. */
  const entry: { moveError: string | null; waitReason: string | null } = { moveError: null, waitReason: null };
  const versions: string[] = [];
  let installed = OWN;
  const front = runFront({
    ownEngine,
    installedEngine,
    installedVersion: () => installed,
    env,
    onVersion: (version) => {
      versions.push(version);
      entry.moveError = null;
    },
    onWait: (reason) => (entry.waitReason = reason),
    onMoveFailed: (reason) => failures.push((entry.moveError = reason)),
    restartHost: "restart it",
    reloadTools: "a new chat",
    program: "tmb",
    input,
    output,
  });
  const send = (message: Record<string, unknown>) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const ask = (id: number, method: string, params: Record<string, unknown> = {}) => {
    const answer = next((message) => message.id === id && message.method === undefined);
    send({ id, method, params: { ...params, _meta: META } });
    return answer;
  };
  const listen = (id: number, notifications: Record<string, unknown>) => {
    const acknowledged = next((message) => message.method === "notifications/subscriptions/acknowledged");
    send({ id, method: "subscriptions/listen", params: { _meta: META, notifications } });
    return acknowledged;
  };
  const call = (id: number, title: string) => ask(id, "tools/call", { name: "issue_create", arguments: { title } });
  const end = async () => {
    input.end();
    return front;
  };
  fronts.push(end);
  /** A tool call of the older protocols: it names no protocol version. */
  const plainCall = (id: number, title: string) => {
    const answer = next((message) => message.id === id && message.method === undefined);
    send({ id, method: "tools/call", params: { name: "issue_create", arguments: { title } } });
    return answer;
  };
  const initialize = (id: number) => {
    const answer = next((message) => message.id === id && message.method === undefined);
    send({ id, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    return answer;
  };
  /** A `server/discover` the engine refuses: it names a protocol version nobody serves. */
  const refusedDiscover = (id: number) => {
    const answer = next((message) => message.id === id && message.method === undefined);
    send({ id, method: "server/discover", params: { _meta: { ...META, [PROTOCOL_VERSION_META_KEY]: "2030-01-01" } } });
    return answer;
  };
  return { seen, send, ask, listen, call, plainCall, initialize, refusedDiscover, end, failures, versions, entry, install: (version = INSTALLED) => (installed = version) };
}

/** A session whose builds end each subscription as they acknowledge it, or whose installed one is `installedEngine`. */
const standInSession = (installedEngine = standIn(INSTALLED)) => session(installedEngine, standIn(OWN));

const methods = (seen: Message[], method: string) => seen.filter((message) => message.method === method);
const text = (answer: Message) => answer.result!.content!.map((part) => part.text).join("\n");

describe("a session opened with server/discover", () => {
  test("its next tool call is answered by the installed build, which it is told about", async () => {
    const { ask, call, end, install, versions, failures } = session();
    const discovered = await ask(0, "server/discover");
    expect(discovered.result!.capabilities!.tools!.listChanged).toBe(true);
    expect(versions).toEqual([OWN]);
    install();
    const moved = await call(2, "after the move");
    expect(failures).toEqual([]);
    expect(moved.result!.isError).toBeFalsy();
    expect((moved.result!._meta![SERVER_INFO_META_KEY] as { version: string }).version).toBe(INSTALLED);
    expect(text(moved)).toContain(`tmb moved this session from ${OWN} to ${INSTALLED}.`);
    expect(versions).toEqual([OWN, INSTALLED]);
    expect(await end()).toBe(0);
  });

  test("a call that moves it and only asks for the user's input passes as it is, and the call after it tells of the move", async () => {
    const { ask, end, install } = session();
    await ask(0, "server/discover");
    install();
    const asked = await ask(2, "tools/call", { name: "input", arguments: {} });
    expect(asked.result as unknown).toEqual({ resultType: "input_required", requestState: INSTALLED });
    const answered = await ask(3, "tools/call", { name: "input", arguments: {}, requestState: INSTALLED });
    expect(text(answered)).toContain(`tmb moved this session from ${OWN} to ${INSTALLED}.`);
    expect(await end()).toBe(0);
  });

  test("an open subscriptions/listen neither holds the move nor ends with it, and hears once that the tools changed", async () => {
    const { seen, ask, listen, call, end, install } = session();
    await ask(0, "server/discover");
    const acknowledged = await listen(1, { toolsListChanged: true });
    expect(acknowledged.params!.notifications).toEqual({ toolsListChanged: true });
    install();
    expect((await ask(2, "tools/list")).result).toEqual({ tools: [] });
    expect((await ask(3, "tools/list")).result).toEqual({ tools: [] });
    expect(text(await call(4, "after the move"))).toContain("moved this session");
    expect(text(await call(5, "one more"))).toBe(INSTALLED);
    expect(methods(seen, "notifications/subscriptions/acknowledged")).toHaveLength(1);
    const changed = methods(seen, "notifications/tools/list_changed");
    expect(changed).toHaveLength(1);
    expect(changed[0]!.params!._meta![SUBSCRIPTION_ID_META_KEY]).toBe(1);
    expect(seen.filter((message) => message.id === 1)).toEqual([]);
    expect(await end()).toBe(0);
  });

  test("the new engine gets the subscription under the host's request id", async () => {
    const { seen, ask, listen, call, end, install } = session(standIn(INSTALLED));
    await ask(0, "server/discover");
    await listen(1, { toolsListChanged: true });
    install();
    expect(text(await call(2, "after the move"))).toContain("moved this session");
    expect(seen.filter((message) => message.id === 1).map((message) => message.result!._meta)).toEqual([{ "stand-in": INSTALLED }]);
    expect(methods(seen, "notifications/subscriptions/acknowledged")).toHaveLength(1);
    expect(await end()).toBe(0);
  });

  test("a host with no subscription for tool changes is sent none", async () => {
    const { seen, ask, listen, call, end, install } = session();
    await ask(0, "server/discover");
    await listen(1, { promptsListChanged: true });
    install();
    expect(text(await call(2, "after the move"))).toContain("moved this session");
    expect(methods(seen, "notifications/tools/list_changed")).toEqual([]);
    expect(await end()).toBe(0);
  });

  test("a cancelled subscription is not opened again, and nothing is told of it", async () => {
    const { seen, send, ask, listen, call, end, install } = session();
    await ask(0, "server/discover");
    await listen(1, { toolsListChanged: true });
    send({ method: "notifications/cancelled", params: { requestId: 1, _meta: META } });
    install();
    expect(text(await call(2, "after the move"))).toContain("moved this session");
    expect(methods(seen, "notifications/tools/list_changed")).toEqual([]);
    expect(methods(seen, "notifications/subscriptions/acknowledged")).toHaveLength(1);
    expect(await end()).toBe(0);
  });
});

describe("a session the front cannot move", () => {
  for (const [what, engine, why] of [
    ["refuses server/discover", [STALL_ENGINE, INSTALLED], "server/discover failed"],
    ["offers another protocol version", [STALL_ENGINE, INSTALLED, "2030-01-01"], "server/discover does not offer protocol version 2026-07-28"],
  ] as const) {
    test(`an installed engine that ${what} leaves the session, with the reason and how to restart the host`, async () => {
      const { ask, call, end, install, failures, seen, versions } = standInSession([process.execPath, ...engine]);
      await ask(0, "server/discover");
      install();
      expect((await ask(2, "tools/list")).result).toEqual({ tools: [] });
      expect((await ask(3, "tools/list")).result).toEqual({ tools: [] });
      const kept = await call(4, "after the failed move");
      expect(kept.result!.isError).toBeFalsy();
      expect(kept.result!.content![0]!.text).toBe(OWN);
      expect(text(kept)).toContain(`this session stays on ${OWN}`);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toContain(why);
      expect(failures[0]).toEndWith("; to move it, restart it");
      expect(text(await call(5, "one more"))).toBe(OWN);
      expect(versions).toEqual([OWN]);
      expect(methods(seen, "notifications/tools/list_changed")).toEqual([]);
      expect(await end()).toBe(0);
    });
  }

  const NO_INITIALIZE = "the host sent no initialize, which a move needs for a call that names no protocol version; to move it, restart it";

  test("a call that names no protocol version, with no initialize, keeps its engine, with the reason and, on a refusal, how to restart the host", async () => {
    const { plainCall, end, install, entry, versions } = standInSession();
    install();
    const first = await plainCall(2, "no opening");
    expect(first.result!.isError).toBeFalsy();
    expect(text(first)).not.toContain("restart it");
    expect(entry.moveError).toBe(NO_INITIALIZE);
    const refused = await plainCall(3, "");
    expect(refused.result!.isError).toBe(true);
    expect(text(refused)).toContain("To move it, restart it.");
    expect(versions).toEqual([]);
    expect(await end()).toBe(0);
  });

  test("a call without a protocol version after server/discover says why it cannot move", async () => {
    const { ask, plainCall, end, install, entry } = standInSession();
    await ask(0, "server/discover");
    install();
    await plainCall(2, "legacy call");
    expect(entry.moveError).toBe(NO_INITIALIZE);
    expect(await end()).toBe(0);
  });

  test("a call sent before initialize is answered records no reason", async () => {
    const { initialize, plainCall, end, install, failures } = standInSession();
    install();
    const opened = initialize(0);
    const called = plainCall(2, "pipelined");
    await opened;
    await called;
    expect(failures).toEqual([]);
    expect(await end()).toBe(0);
  });

  test("an installed build that does not say its version is why the session waits", async () => {
    const { ask, call, end, install, entry } = standInSession();
    await ask(0, "server/discover");
    install(null as unknown as string);
    await call(2, "no version");
    expect(text(await call(4, ""))).not.toContain("restart it");
    expect(entry.waitReason).toBe("the installed build did not say its version");
    install();
    await call(3, "moved");
    expect(entry.waitReason).toBeNull();
    expect(await end()).toBe(0);
  });
});

describe("after a failed move", () => {
  const BROKEN = [process.execPath, "-e", "process.exit(1)"];

  for (const [protocol, open] of [
    ["server/discover", (host: ReturnType<typeof session>, id: number) => host.ask(id, "server/discover")],
    ["initialize", (host: ReturnType<typeof session>, id: number) => host.initialize(id)],
  ] as const) {
    test(`a second ${protocol} leaves the reason in the session's entry`, async () => {
      const host = standInSession(BROKEN);
      await open(host, 0);
      host.install();
      await host.call(2, "the move fails");
      const reason = host.entry.moveError;
      expect(reason).toContain("it exited (1)");
      await open(host, 3);
      await host.call(4, "still here");
      expect(host.entry.moveError).toBe(reason);
      expect(await host.end()).toBe(0);
    });
  }

  test("a refused call says how to restart the host, an accepted one does not", async () => {
    const { ask, call, end, install } = standInSession(BROKEN);
    await ask(0, "server/discover");
    install();
    await call(2, "the move fails");
    expect(text(await call(3, "accepted"))).not.toContain("restart it");
    const refused = await call(4, "");
    expect(refused.result!.isError).toBe(true);
    expect(text(refused)).toContain("To move it, restart it.");
    expect(await end()).toBe(0);
  });

  test("a refused call in a session that can move says nothing of a restart", async () => {
    const { ask, call, end, failures } = standInSession();
    await ask(0, "server/discover");
    const refused = await call(2, "");
    expect(refused.result!.isError).toBe(true);
    expect(text(refused)).not.toContain("restart it");
    expect(failures).toEqual([]);
    expect(await end()).toBe(0);
  });
});

describe("after a refused server/discover, calls of MCP 2026-07-28", () => {
  test("move at the next tool call", async () => {
    const { refusedDiscover, call, end, install, failures, versions } = session();
    expect((await refusedDiscover(0)).error).toBeDefined();
    install();
    const moved = await call(2, "moved");
    expect(failures).toEqual([]);
    expect((moved.result!._meta![SERVER_INFO_META_KEY] as { version: string }).version).toBe(INSTALLED);
    expect(versions).toEqual([OWN, INSTALLED]);
    expect(await end()).toBe(0);
  });

  test("say why not when the engine does not tell its version", async () => {
    const { ask, call, end, install, entry } = session(undefined, [process.execPath, STALL_ENGINE, OWN]);
    await ask(0, "server/discover");
    install();
    await call(2, "stays");
    expect(entry.moveError).toBe("its tool server did not say which version it runs; to move it, restart it");
    expect(await end()).toBe(0);
  });
});

describe("a subscription cancelled while a move is under way", () => {
  /** What the host got about subscription `id` after its first `before` messages. */
  const about = (seen: Message[], id: number, before: number) => seen.slice(before).filter((message) => message.id === id || message.params?._meta?.[SUBSCRIPTION_ID_META_KEY] === id);

  test("gets no message after the cancel", async () => {
    const { seen, send, ask, listen, call, end, install } = session();
    await ask(0, "server/discover");
    await listen(1, { toolsListChanged: true });
    install();
    const before = seen.length;
    const moved = call(2, "moves");
    send({ method: "notifications/cancelled", params: { requestId: 1, _meta: META } });
    expect(text(await moved)).toContain("moved this session");
    await call(3, "one more");
    expect(about(seen, 1, before)).toEqual([]);
    expect(await end()).toBe(0);
  });

  test("gets none when it was also opened during the move", async () => {
    const { seen, send, ask, call, end, install } = session();
    await ask(0, "server/discover");
    install();
    const moved = call(2, "moves");
    send({ id: 1, method: "subscriptions/listen", params: { _meta: META, notifications: { toolsListChanged: true } } });
    send({ method: "notifications/cancelled", params: { requestId: 1, _meta: META } });
    await moved;
    await call(3, "one more");
    expect(about(seen, 1, 0)).toEqual([]);
    expect(await end()).toBe(0);
  });
});
