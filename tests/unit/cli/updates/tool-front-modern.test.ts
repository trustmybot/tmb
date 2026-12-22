// A session whose host speaks MCP 2026-07-28 moves to the installed build at its next tool call
// (docs/flows/1_INSTALL.md, "Hot update"). The engines are tmb's own tool server.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY, SERVER_INFO_META_KEY, SUBSCRIPTION_ID_META_KEY } from "@modelcontextprotocol/server";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";
import { openProjectStore } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ENGINE = path.join(import.meta.dir, "meta-engine.ts");
const STALL_ENGINE = path.join(import.meta.dir, "stall-engine.ts");
const OWN = "1.0.0";
const INSTALLED = "2.0.0";
const META = {
  [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
  [CLIENT_INFO_META_KEY]: { name: "test", version: "1" },
  [CLIENT_CAPABILITIES_META_KEY]: {},
};

let scratch: string;
let project: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-front-modern-")));
  project = path.join(scratch, "project");
  mkdirSync(project);
  env = { ...process.env, HOME: scratch, XDG_CONFIG_HOME: scratch, XDG_DATA_HOME: scratch, XDG_STATE_HOME: scratch, XDG_CACHE_HOME: scratch, TMB_NO_UPDATE: "1" };
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

type Message = {
  id?: unknown;
  method?: string;
  params?: { notifications?: Record<string, unknown>; _meta?: Record<string, unknown> };
  result?: { isError?: boolean; capabilities?: { tools?: { listChanged?: boolean } }; content?: { text: string }[]; _meta?: Record<string, unknown> };
  error?: unknown;
};

/** A front on build OWN; `install()` puts INSTALLED in place of OWN. Every message to the host lands in `seen`. */
function session(installedEngine = [process.execPath, ENGINE, "", INSTALLED]) {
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
  const versions: string[] = [];
  let installed = OWN;
  const front = runFront({
    ownEngine: [process.execPath, ENGINE, project, OWN],
    // The real engine takes the project before its version.
    installedEngine: installedEngine.map((part) => (part === "" ? project : part)),
    installedVersion: () => installed,
    env,
    onVersion: (version) => versions.push(version),
    onWait: () => {},
    onMoveFailed: (reason) => failures.push(reason),
    reconnect: "restart it",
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
  return { seen, send, ask, listen, call, end, failures, versions, install: () => (installed = INSTALLED) };
}

const methods = (seen: Message[], method: string) => seen.filter((message) => message.method === method);
const text = (answer: Message) => answer.result!.content!.map((part) => part.text).join("\n");

describe("a session opened with server/discover (tmb's own engine)", () => {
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

  test("an open subscriptions/listen neither holds the move nor ends with it, and hears once that the tools changed", async () => {
    const { seen, ask, listen, call, end, install } = session();
    await ask(0, "server/discover");
    const acknowledged = await listen(1, { toolsListChanged: true });
    expect(acknowledged.params!.notifications).toEqual({ toolsListChanged: true });
    install();
    expect(text(await call(2, "after the move"))).toContain("moved this session");
    // A later call reaches the host after everything the new engine said about the subscription.
    await call(3, "one more");
    expect(methods(seen, "notifications/subscriptions/acknowledged")).toHaveLength(1);
    const changed = methods(seen, "notifications/tools/list_changed");
    expect(changed).toHaveLength(1);
    expect(changed[0]!.params!._meta![SUBSCRIPTION_ID_META_KEY]).toBe(1);
    expect(seen.filter((message) => message.id === 1)).toEqual([]);
    expect(await end()).toBe(0);
  });

  test("the new engine gets the subscription under the host's request id", async () => {
    const { seen, ask, listen, call, end, install } = session([process.execPath, STALL_ENGINE, INSTALLED, "2026-07-28"]);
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
    test(`an installed engine that ${what} leaves the session, with the reason and how to reconnect`, async () => {
      const { ask, call, end, install, failures } = session([process.execPath, ...engine]);
      await ask(0, "server/discover");
      install();
      const kept = await call(2, "after the failed move");
      expect(kept.result!.isError).toBeFalsy();
      expect((kept.result!._meta![SERVER_INFO_META_KEY] as { version: string }).version).toBe(OWN);
      expect(text(kept)).toContain(`this session stays on ${OWN}`);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toContain(why);
      expect(failures[0]).toEndWith("; to move it, restart it");
      expect(await end()).toBe(0);
    });
  }

  test("a host that sends neither initialize nor server/discover keeps its engine, with the reason recorded once", async () => {
    const { call, end, install, failures, versions } = session();
    install();
    const first = await call(2, "no opening");
    await call(3, "still none");
    expect((first.result!._meta![SERVER_INFO_META_KEY] as { version: string }).version).toBe(OWN);
    expect(failures).toEqual(["the host opened the connection with neither initialize nor server/discover, which a move needs; to move it, restart it"]);
    expect(versions).toEqual([]);
    expect(await end()).toBe(0);
  });
});
