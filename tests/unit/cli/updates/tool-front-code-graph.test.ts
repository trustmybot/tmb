// A session whose engine loaded another code-graph than the installed build has in use moves at its next
// tool call, as it does to another build (docs/flows/1_INSTALL.md, "Hot update"), with stand-in engines;
// flow 1.2 runs it with compiled builds and real downloads.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY } from "@modelcontextprotocol/server";
import type { FrontReplacement, HandOver } from "../../../../src/cli/updates/hand-over.ts";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";

setDefaultTimeout(30_000);

const STAND_IN = path.join(import.meta.dir, "stall-engine.ts");
const MODERN = "2026-07-28";
const META = { [PROTOCOL_VERSION_META_KEY]: MODERN, [CLIENT_INFO_META_KEY]: { name: "test", version: "1" }, [CLIENT_CAPABILITIES_META_KEY]: {} };
const INITIALIZE = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } };

type Answer = { id?: unknown; method?: string; result?: { content?: { text: string }[] } };

let scratch: string;
let ends: (() => Promise<unknown>)[];
beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "tmb-front-code-graph-"));
  ends = [];
});
afterEach(async () => {
  for (const end of ends) await end();
  rmSync(scratch, { recursive: true, force: true });
});

/** A front on build 1.0.0 whose engines load the code-graph in use as they start and list the `tools` given for it; `names` false makes them say none. */
function session(options: { modern?: boolean; names?: boolean; replacement?: FrontReplacement; takeOver?: HandOver; tools?: Record<string, unknown[][]> } = {}) {
  const { modern = false } = options;
  const loads = path.join(scratch, "loads");
  let build = "1.0.0";
  let inUse: string | null = null;
  const use = (version: string) => writeFileSync(loads, (inUse = version));
  use("A");
  const tools = path.join(scratch, "tools.json");
  writeFileSync(tools, JSON.stringify(options.tools ?? {}));
  const input = new PassThrough();
  const output = new PassThrough();
  const seen: Answer[] = [];
  createInterface({ input: output }).on("line", (line) => seen.push(JSON.parse(line) as Answer));
  const engine = (version: string) => [process.execPath, STAND_IN, version, MODERN];
  const installedEngine = engine(build);
  const told: { engine: string | null; all: string[] }[] = [];
  const failures: string[] = [];
  const front = runFront({
    ownEngine: engine(build),
    installedEngine,
    installedVersion: () => build,
    codeGraphInUse: () => inUse,
    onCodeGraphs: (loaded, all) => told.push({ engine: loaded, all }),
    env: { ...process.env, STALL_ENGINE_TOOLS: tools, ...(options.names === false ? {} : { STALL_ENGINE_CODE_GRAPH: loads }) },
    onVersion: () => {},
    onWait: () => {},
    onMoveFailed: (reason) => failures.push(reason),
    restartHost: "restart it",
    reloadTools: "a new chat",
    program: "tmb",
    replacement: options.replacement,
    takeOver: options.takeOver,
    input,
    output,
  });
  ends.push(() => (input.end(), front));
  const send = (message: Record<string, unknown>) => void input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const ask = async (id: number, method: string, params: Record<string, unknown>) => {
    send({ id, method, params: modern ? { ...params, _meta: META } : params });
    for (;;) {
      const answer = seen.find((message) => message.id === id && message.method === undefined);
      if (answer !== undefined) return (answer.result?.content ?? []).map((part) => part.text);
      await Bun.sleep(5);
    }
  };
  const call = (id: number, name = "echo", args: Record<string, unknown> = {}) => ask(id, "tools/call", { name, arguments: args });
  return {
    seen,
    told,
    failures,
    call,
    open: () => ask(1, modern ? "server/discover" : "initialize", modern ? {} : INITIALIZE),
    use,
    /** Puts none the installed build checked in use. */
    useNone: () => (inUse = null),
    install: (version: string) => {
      build = version;
      installedEngine[2] = version;
    },
    /** Makes the installed build's engine one that ends at once, or whole again. */
    breakInstalled: (broken: boolean) => (installedEngine[1] = broken ? path.join(scratch, "none.ts") : STAND_IN),
  };
}

async function until(holds: () => boolean): Promise<void> {
  while (!holds()) await Bun.sleep(5);
}

for (const modern of [false, true]) {
  test(`moves at the next call and names both versions, and the old engine drains (${modern ? "server/discover" : "initialize"})`, async () => {
    const host = session({ modern });
    await host.open();
    expect(await host.call(2)).toEqual(["1.0.0"]);
    const gate = path.join(scratch, "gate");
    const slow = host.call(3, "slow", { gate });
    // Answered after the front passed the slow one on.
    await host.call(6);
    host.use("B");
    expect(await host.call(4)).toEqual(["1.0.0", "tmb moved this session from code-graph A to B."]);
    expect(host.told.at(-1)).toEqual({ engine: "B", all: ["A", "B"] });
    writeFileSync(gate, "");
    expect(await slow).toEqual(["1.0.0"]);
    await until(() => host.told.at(-1)!.all.length === 1);
    expect(host.told.at(-1)).toEqual({ engine: "B", all: ["B"] });
    expect(await host.call(5)).toEqual(["1.0.0"]);
    if (!modern) expect(host.seen.filter((message) => message.method === "notifications/tools/list_changed")).toHaveLength(1);
  });
}

test("tells how the tools changed when the other code-graph brings others", async () => {
  const tool = (name: string, properties: Record<string, unknown> = {}) => ({ name, inputSchema: { type: "object", properties } });
  const host = session({ tools: { A: [[tool("code_graph_find")]], B: [[tool("code_graph_find", { area: { type: "string", description: "Only here." } }), tool("code_graph_path")]] } });
  await host.open();
  host.use("B");
  const [answer, note] = await host.call(2);
  expect(answer).toBe("1.0.0");
  expect(note).toStartWith("tmb moved this session from code-graph A to B. The tool definitions changed:\n- code_graph_find:\n  - new input area (string, optional): Only here.\n- New tools: code_graph_path\n");
  expect(await host.call(3)).toEqual(["1.0.0"]);
});

test("stays, and says nothing, when the installed build checked none, or when its engine names none", async () => {
  const unchecked = session();
  await unchecked.open();
  unchecked.useNone();
  expect(await unchecked.call(2)).toEqual(["1.0.0"]);
  const nameless = session({ names: false });
  await nameless.open();
  nameless.use("B");
  expect(await nameless.call(2)).toEqual(["1.0.0"]);
  expect([...unchecked.failures, ...nameless.failures, ...nameless.told]).toEqual([]);
});

describe("a failed move", () => {
  test("is told once, is not tried again for that code-graph, and a newer one is", async () => {
    const host = session();
    await host.open();
    host.use("B");
    host.breakInstalled(true);
    const [answer, note] = await host.call(2);
    expect(answer).toBe("1.0.0");
    expect(note).toMatch(/^code-graph B is in use, but this session stays on A: its tool server could not move \(.+\)\. To move it, restart it\.$/);
    expect(host.failures).toHaveLength(1);
    // It could move now, and is not asked to.
    host.breakInstalled(false);
    expect(await host.call(3)).toEqual(["1.0.0"]);
    host.use("C");
    expect(await host.call(4)).toEqual(["1.0.0", "tmb moved this session from code-graph A to C."]);
    expect(host.failures).toHaveLength(1);
  });

  test("is tried again for a newer tmb with the same code-graph", async () => {
    const host = session();
    await host.open();
    host.use("B");
    host.breakInstalled(true);
    await host.call(2);
    host.breakInstalled(false);
    host.install("2.0.0");
    expect(await host.call(3)).toEqual(["2.0.0", "tmb moved this session from 1.0.0 to 2.0.0."]);
  });
});

test("the front replaces itself after such a move, and one that took over knows the code-graph of the engine it opened", async () => {
  const handed: HandOver[] = [];
  const replacement: FrontReplacement = {
    ready: Promise.resolve(),
    successor: async () => ({ version: "1.0.0", current: () => true }),
    replace: (handOver) => {
      handed.push(handOver);
      throw new Error("E2BIG");
    },
    onStays: () => {},
  };
  const host = session({ replacement });
  await host.open();
  host.use("B");
  await host.call(2);
  await until(() => handed.length === 1);
  expect(await host.call(3)).toEqual(["1.0.0"]);

  const next = session({ takeOver: handed[0]! });
  await until(() => next.told.length > 0);
  expect(next.told).toEqual([{ engine: "A", all: ["A"] }]);
  next.use("B");
  expect(await next.call(3)).toEqual(["1.0.0", "tmb moved this session from code-graph A to B."]);
});
