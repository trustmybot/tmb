// When a session's front replaces itself, what it hands over, and how it goes on when the
// replacement fails (docs/flows/1_INSTALL.md, "Hot update"), with stand-in engines and no real
// `process.execve`: front-replacement.test.ts runs the real one.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY, SUBSCRIPTION_ID_META_KEY } from "@modelcontextprotocol/server";
import { type Execve, type FrontReplacement, type HandOver, readHandOver, replacementBy, type Successor, takesOverAnswer, writeHandOver } from "../../../../src/cli/updates/hand-over.ts";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const STAND_IN = path.join(import.meta.dir, "stall-engine.ts");
const OWN = "1.0.0";
const INSTALLED = "2.0.0";
const MODERN = "2026-07-28";
const META = { [PROTOCOL_VERSION_META_KEY]: MODERN, [CLIENT_INFO_META_KEY]: { name: "test", version: "1" }, [CLIENT_CAPABILITIES_META_KEY]: {} };
const INITIALIZE = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } };

type Message = { id?: unknown; method?: string; params?: { message?: string; _meta?: Record<string, unknown> }; result?: { content?: { text: string }[] } };

let scratch: string;
let file: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-hand-over-")));
  file = path.join(scratch, "sessions", "7.hand-over");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

async function until(holds: () => boolean): Promise<void> {
  while (!holds()) await Bun.sleep(10);
}

const standIn = (version: string) => [process.execPath, STAND_IN, version, MODERN];

/** A front on build OWN whose host speaks the older protocol unless a request says otherwise. */
function session(options: { replacement?: FrontReplacement; takeOver?: HandOver; own?: string[]; holdMs?: number; env?: Record<string, string> } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const seen: Message[] = [];
  createInterface({ input: output }).on("line", (line) => seen.push(JSON.parse(line) as Message));
  let installed = OWN;
  const front = runFront({
    ownEngine: options.own ?? standIn(OWN),
    installedEngine: standIn(INSTALLED),
    installedVersion: () => installed,
    env: { ...process.env, STALL_ENGINE_LISTENS: "1", ...options.env },
    onVersion: () => {},
    onWait: () => {},
    onMoveFailed: () => {},
    restartHost: "restart it",
    reloadTools: "a new chat",
    program: "tmb",
    replacement: options.replacement,
    takeOver: options.takeOver,
    holdMs: options.holdMs,
    input,
    output,
  });
  const send = (message: Record<string, unknown>) => void input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const answers = (id: number) => seen.filter((message) => message.id === id && message.method === undefined);
  const ask = async (id: number, method: string, params: Record<string, unknown>) => {
    send({ id, method, params });
    await until(() => answers(id).length > 0);
    return answers(id)[0]!;
  };
  const call = (id: number, name = "echo", args: Record<string, unknown> = {}) => ask(id, "tools/call", { name, arguments: args });
  const open = async () => {
    await ask(1, "initialize", INITIALIZE);
    send({ method: "notifications/initialized" });
  };
  const close = () => {
    input.end();
    return front;
  };
  return { input, seen, front, send, answers, ask, call, open, close, install: () => (installed = INSTALLED) };
}

/** A replacement that keeps every hand-over and then fails, as an execve that throws. */
function failing(successor: () => Promise<Successor | string> = async () => ({ version: INSTALLED, current: () => true }), ready: Promise<unknown> = Promise.resolve()) {
  const handed: HandOver[] = [];
  const reasons: (string | null)[] = [];
  let asked = 0;
  const replacement: FrontReplacement = {
    ready,
    successor: () => (asked++, successor()),
    replace: (handOver) => {
      handed.push(handOver);
      throw new Error("E2BIG");
    },
    onStays: (reason) => reasons.push(reason),
  };
  return { replacement, handed, reasons, asked: () => asked };
}

const text = (message: Message) => message.result!.content![0]!.text;

describe("the quiet moment", () => {
  test("comes only after a move, and never while a call or a question of the engine is open", async () => {
    const { replacement, handed, asked } = failing();
    const host = session({ replacement });
    await host.open();
    await host.call(2);
    await Bun.sleep(100);
    expect(asked()).toBe(0);
    host.install();
    // The call that moves the session asks the host.
    host.send({ id: 4, method: "tools/call", params: { name: "ask", arguments: {} } });
    const question = () => host.seen.find((message) => message.method === "elicitation/create");
    await until(() => question() !== undefined);
    await Bun.sleep(100);
    expect(handed).toHaveLength(0);
    host.send({ id: question()!.id, result: "yes" });
    await until(() => handed.length === 1);
    expect(text(host.answers(4)[0]!)).toBe(`${INSTALLED} was told "yes"`);
    expect(handed[0]!.engineRequestCount).toBe(1);
    await host.close();
  });

  test("waits until the front's own look for an update is over", async () => {
    let over = () => {};
    const { replacement, handed } = failing(undefined, new Promise<void>((resolve) => (over = resolve)));
    const host = session({ replacement });
    await host.open();
    host.install();
    await host.call(2);
    await Bun.sleep(150);
    expect(handed).toHaveLength(0);
    over();
    await until(() => handed.length === 1);
    await host.close();
  });

  test("a line the host has begun is finished first", async () => {
    let answer = (_: Successor) => {};
    const { replacement, handed, asked } = failing(() => new Promise((resolve) => (answer = resolve)));
    const host = session({ replacement });
    await host.open();
    host.install();
    await host.call(2);
    await until(() => asked() === 1);
    const line = `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: {} } })}\n`;
    host.input.write(line.slice(0, 20));
    await Bun.sleep(20);
    answer({ version: INSTALLED, current: () => true });
    await Bun.sleep(100);
    expect(handed).toHaveLength(0);
    host.input.write(line.slice(20));
    await until(() => host.answers(3).length === 1 && asked() === 2);
    answer({ version: INSTALLED, current: () => true });
    await until(() => handed.length === 1);
    await host.close();
  });
});

describe("an engine that takes long to end for the replacement", () => {
  test("does not hold a call: the front goes on by itself on a new engine, and is replaced later", async () => {
    const { replacement, handed } = failing();
    const closing = path.join(scratch, "closing");
    const host = session({ replacement, holdMs: 20, env: { STALL_ENGINE_LINGERS: "300", STALL_ENGINE_CLOSING: closing } });
    await host.open();
    host.install();
    await host.call(2);
    // The engine the session moved to is asked to end only for the replacement.
    await until(() => existsSync(closing) && readFileSync(closing, "utf8").includes(INSTALLED));
    expect(text(await host.call(3))).toBe(INSTALLED);
    expect(handed).toHaveLength(0);
    await until(() => handed.length === 1);
    expect(text(await host.call(4))).toBe(INSTALLED);
    expect(host.answers(3)).toHaveLength(1);
    await host.close();
  });
});

describe("a front whose replacement fails", () => {
  test("goes on with a working engine and its subscription, records why once, and does not try again", async () => {
    const { replacement, handed, reasons, asked } = failing();
    const host = session({ replacement });
    await host.open();
    const listen = { jsonrpc: "2.0", id: 9, method: "subscriptions/listen", params: { _meta: META, notifications: {} } };
    host.input.write(`${JSON.stringify(listen)}\n`);
    const acknowledged = () => host.seen.filter((message) => message.method === "notifications/subscriptions/acknowledged");
    await until(() => acknowledged().length === 1);
    host.install();
    await host.call(2);
    await until(() => reasons.length === 2);
    expect(reasons).toEqual([null, "replacing its process failed: E2BIG"]);
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({ engineVersion: INSTALLED, initialize: { id: 1, params: INITIALIZE }, opening: { method: "initialize", params: INITIALIZE }, engineRequestCount: 0, unread: "" });
    expect(handed[0]!.subscriptions).toEqual([{ line: JSON.stringify(listen), acknowledged: true }]);
    expect(text(await host.call(3))).toBe(INSTALLED);
    expect(text(await host.call(4))).toBe(INSTALLED);
    await Bun.sleep(100);
    expect(asked()).toBe(1);
    expect(acknowledged()).toHaveLength(1);
    expect(host.answers(9)).toEqual([]);
    expect(await host.close()).toBe(0);
    expect(host.answers(9)).toHaveLength(1);
  });

  test("stays without ending its engine when the installed build says no", async () => {
    const { replacement, handed, reasons } = failing(async () => "it cannot");
    const host = session({ replacement });
    await host.open();
    host.install();
    await host.call(2);
    await until(() => reasons.length === 2);
    expect(reasons[1]).toBe("it cannot");
    expect(text(await host.call(3))).toBe(INSTALLED);
    expect(handed).toHaveLength(0);
    await host.close();
  });

  test("leaves its engine running when another build was installed since the move", async () => {
    const { replacement, handed, reasons } = failing(async () => ({ version: "3.0.0", current: () => true }));
    const host = session({ replacement });
    await host.open();
    host.install();
    await host.call(2);
    await host.call(3);
    await Bun.sleep(100);
    expect(handed).toHaveLength(0);
    expect(reasons).toEqual([null]);
    await host.close();
  });
});

describe("a front that takes a session over", () => {
  const listenLine = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, method: "subscriptions/listen", params: { _meta: META, notifications: { toolsListChanged: true } } });
  const handOver = (change: Partial<HandOver> = {}): HandOver => ({ engineVersion: OWN, initialize: { method: "initialize", params: INITIALIZE }, opening: { method: "initialize", params: INITIALIZE }, subscriptions: [], engineRequestCount: 0, unread: "", ...change });
  const callLine = (id: number, name = "echo") => `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: { note: "漢" } } })}\n`;

  test("handles what the other had not, a cut character included, and tells the host nothing else", async () => {
    const bytes = Buffer.from(callLine(20) + callLine(21));
    const cut = bytes.lastIndexOf(Buffer.from("漢")) + 1;
    const host = session({ takeOver: handOver({ unread: bytes.subarray(0, cut).toString("base64") }) });
    host.input.write(bytes.subarray(cut));
    await until(() => host.answers(21).length === 1);
    expect(host.seen.map((message) => message.id)).toEqual([20, 21]);
    expect(await host.close()).toBe(0);
  });

  test("passes on only the acknowledgement the host does not have", async () => {
    const host = session({ takeOver: handOver({ opening: { method: "server/discover", params: { _meta: META } }, initialize: null, subscriptions: [{ line: listenLine(8), acknowledged: true }, { line: listenLine(9), acknowledged: false }] }) });
    await host.call(20);
    expect(host.seen.filter((message) => message.method !== undefined).map((message) => [message.method, message.params?._meta?.[SUBSCRIPTION_ID_META_KEY]])).toEqual([["notifications/subscriptions/acknowledged", 9]]);
    await host.close();
  });

  test("tells the host to ask for the tools again when its engine runs another version", async () => {
    const host = session({ takeOver: handOver({ engineVersion: "0.9.0" }) });
    await host.call(20);
    expect(host.seen.map((message) => message.method ?? message.id)).toEqual(["notifications/tools/list_changed", 20]);
    await host.close();
  });

  test("gives its engine's questions ids the host has not seen, and drops a late answer to an old one", async () => {
    const host = session({ takeOver: handOver({ engineRequestCount: 4 }) });
    host.input.write(callLine(20, "ask"));
    await until(() => host.seen.length === 1);
    expect(host.seen[0]!.id).toBe("tmb-engine-5");
    host.send({ id: "tmb-engine-4", result: "late" });
    host.send({ id: "tmb-engine-5", result: "now" });
    await until(() => host.answers(20).length === 1);
    expect(text(host.answers(20)[0]!)).toBe(`${OWN} was told "now"`);
    await host.close();
  });

  test("ends with an error when its engine does not start", async () => {
    const host = session({ takeOver: handOver(), own: [process.execPath, "-e", "process.exit(0)"] });
    await expect(host.front).rejects.toThrow(/^this session's tool server could not start again: .*\. To go on, restart it\.$/s);
  });
});

describe("the hand-over's file", () => {
  const whole: HandOver = { engineVersion: OWN, initialize: null, opening: { method: "server/discover", params: {} }, subscriptions: [], engineRequestCount: 2, unread: "eA==" };

  test("is only this user's, is read once, and is deleted as it is read", () => {
    writeHandOver(file, whole);
    writeFileSync(file, "an old one");
    chmodSync(file, 0o644);
    writeHandOver(file, whole);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readHandOver(file)).toMatchObject(whole);
    expect(existsSync(file)).toBe(false);
    expect(() => readHandOver(file)).toThrow("cannot go on with this session");
  });

  test("of another format, or lacking a part, is refused and deleted", () => {
    for (const text of ['{"format":2}', JSON.stringify({ format: 1, ...whole, unread: undefined }), "", "null"]) {
      writeHandOver(file, whole);
      writeFileSync(file, text);
      expect(() => readHandOver(file)).toThrow("cannot go on with this session");
      expect(existsSync(file)).toBe(false);
    }
  });

  test("a build says yes to its own format alone", () => {
    expect(takesOverAnswer("1", INSTALLED)).toBe(`yes ${INSTALLED}`);
    expect(takesOverAnswer("2", INSTALLED)).toBe("no");
  });
});

describe.skipIf(process.platform === "win32")("the replacement by the installed file", () => {
  const installed = () => path.join(scratch, "tmb");
  const install = (script: string) => {
    writeFileSync(installed(), `#!/bin/sh\necho asked >> '${scratch}/asked'\n${script}\n`);
    chmodSync(installed(), 0o755);
  };
  const asked = () => readFileSync(path.join(scratch, "asked"), "utf8").trim().split("\n").length;
  const replacement = (execve: Execve | null) =>
    replacementBy({ file: installed(), args: ["mcp", "--host", "test"], env: { KEPT: "1", GONE: undefined, TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: "x" }, handOverFile: file, ready: Promise.resolve(), onStays: () => {}, execve });

  test("asks an installed file once, and again when it changes", async () => {
    const by = replacement(() => {});
    for (const script of ["exit 1", "echo no", "echo 21"]) {
      rmSync(path.join(scratch, "asked"), { force: true });
      rmSync(installed(), { force: true });
      install(script);
      expect(await by.successor()).toBe("the installed build did not say that it can take a running front over");
      expect(typeof (await by.successor())).toBe("string");
      expect(asked()).toBe(1);
    }
    install(`echo yes ${INSTALLED}`);
    const next = (await by.successor()) as Successor;
    expect(next.version).toBe(INSTALLED);
    expect(next.current()).toBe(true);
    install("echo yes 3.0.0 # another build");
    expect(next.current()).toBe(false);
  });

  test("without process.execve asks nothing and says why", async () => {
    install(`echo yes ${INSTALLED}`);
    expect(await replacement(null).successor()).toBe("this system cannot replace a running process");
    expect(existsSync(path.join(scratch, "asked"))).toBe(false);
  });

  test("starts it on the hand-over, as no handed-over call, and leaves no file when that throws", () => {
    const whole: HandOver = { engineVersion: OWN, initialize: null, opening: { method: "server/discover", params: {} }, subscriptions: [], engineRequestCount: 0, unread: "" };
    let given: unknown[] = [];
    const by = replacement((...args) => {
      given = [...args, existsSync(file)];
      throw new Error("ENOEXEC");
    });
    expect(() => by.replace(whole)).toThrow("ENOEXEC");
    expect(given).toEqual([installed(), [installed(), "mcp", "--host", "test", "--take-over", file], { KEPT: "1" }, true]);
    expect(existsSync(file)).toBe(false);
  });
});
