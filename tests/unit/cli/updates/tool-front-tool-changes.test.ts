// The line that says a session moved to another build also says how the tools changed
// (docs/flows/1_INSTALL.md, "Hot update"). The engines are stand-ins (stall-engine.ts) that list what
// the test gives each build; tool-changes.test.ts holds the text's own cases. When the call that moved
// the session gets no answer that can carry the line, the next answered call carries it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY } from "@modelcontextprotocol/server";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";
import { until } from "./front-helpers.ts";

setDefaultTimeout(30_000);

const STAND_IN = path.join(import.meta.dir, "stall-engine.ts");
const OWN = "1.0.0";
const INSTALLED = "2.0.0";
const MODERN = "2026-07-28";
const META = { [PROTOCOL_VERSION_META_KEY]: MODERN, [CLIENT_INFO_META_KEY]: { name: "test", version: "1" }, [CLIENT_CAPABILITIES_META_KEY]: {} };
const MOVED = `tmb moved this session from ${OWN} to ${INSTALLED}.`;
const CLOSING = "The host may still show the old definition of a tool this conversation already loaded; a call may use the inputs named here all the same. a new chat loads the full new definitions.";
const UNKNOWN = "The tool definitions may have changed: the tools before and after the move could not be compared. The host may still show the old definition of a tool this conversation already loaded. a new chat loads the full new definitions.";

const tool = (name: string, properties: Record<string, unknown> = {}, description = "Does it.") => ({ name, description, inputSchema: { type: "object", properties } });

type Answer = { id?: unknown; method?: string; result?: { content?: { text: string }[]; tools?: unknown[]; nextCursor?: string }; error?: { code: number; message: string } };

let scratch: string;
let ends: (() => Promise<unknown>)[];
beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "tmb-front-tool-changes-"));
  ends = [];
});
afterEach(async () => {
  for (const end of ends) await end();
  rmSync(scratch, { recursive: true, force: true });
});

for (const protocol of ["initialize", "server/discover"] as const) {
  const modern = protocol === "server/discover";

  /** An open session on build OWN; each build lists the pages of tools, or stays silent, as `before` and `after` say. */
  async function session(before: unknown[][] | "silent", after: unknown[][] | "silent", expireOnMove = false) {
    const tools = path.join(scratch, "tools.json");
    writeFileSync(tools, JSON.stringify({ [OWN]: before, [INSTALLED]: after }));
    const input = new PassThrough();
    const output = new PassThrough();
    const seen: Answer[] = [];
    createInterface({ input: output }).on("line", (line) => seen.push(JSON.parse(line) as Answer));
    const failures: string[] = [];
    const log = path.join(scratch, "ended.log");
    writeFileSync(log, "");
    let installed = OWN;
    const expirations = new Set<() => void>();
    const expireCursors = () => {
      for (const expire of expirations) {
        expirations.delete(expire);
        expire();
      }
    };
    let successorChecks = 0;
    let replacements = 0;
    const engine = (version: string) => [process.execPath, STAND_IN, version, ...(modern ? [MODERN] : [])];
    const front = runFront({
      ownEngine: engine(OWN),
      installedEngine: engine(INSTALLED),
      installedVersion: () => installed,
      env: { ...process.env, STALL_ENGINE_TOOLS: tools, STALL_ENGINE_LOG: log },
      onVersion: (version) => {
        if (version === INSTALLED && expireOnMove) expireCursors();
      },
      scheduleToolCursorExpiry: (expire) => {
        expirations.add(expire);
        return () => void expirations.delete(expire);
      },
      onWait: () => {},
      onMoveFailed: (reason) => failures.push(reason),
      restartHost: "restart it",
      reloadTools: "a new chat",
      program: "tmb",
      replacement: {
        successor: async () => {
          successorChecks++;
          return { version: INSTALLED, current: () => true };
        },
        replace: () => {
          replacements++;
          throw new Error("no other process in a test");
        },
        onStays: () => {},
      },
      input,
      output,
    });
    const close = () => (input.end(), front);
    ends.push(close);
    const send = (message: Record<string, unknown>) => void input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const request = (id: number, method: string, params: Record<string, unknown>) =>
      send({ id, method, params: modern ? { ...params, _meta: META } : params });
    const ask = async (id: number, method: string, params: Record<string, unknown>) => {
      request(id, method, params);
      for (;;) {
        const answer = seen.find((message) => message.id === id && message.method === undefined);
        if (answer !== undefined) return answer;
        await Bun.sleep(5);
      }
    };
    const call = async (id: number, name = "echo", args: Record<string, unknown> = {}) =>
      ((await ask(id, "tools/call", { name, arguments: args })).result?.content ?? []).map((part) => part.text);
    const list = async (id: number, cursor?: string) => (await ask(id, "tools/list", cursor === undefined ? {} : { cursor })).result;
    await ask(1, protocol, modern ? {} : { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    const cancel = (id: number) => send({ method: "notifications/cancelled", params: { requestId: id } });
    return { request, ask, call, list, cancel, close, expirations, seen, failures, successorChecks: () => successorChecks, replacements: () => replacements, install: () => void (installed = INSTALLED), ended: () => readFileSync(log, "utf8").split("\n").filter(Boolean) };
  }

  describe(`the line of a move (${protocol})`, () => {
    test("overlaps old and fresh tool lists across a move", async () => {
      const kept = tool("kept");
      const added = tool("new");
      const gone = tool("gone");
      const oldPage = tool("old_page");
      const host = await session([[gone], [oldPage], [kept]], [[added], [kept]]);
      const old = await host.list(2);
      expect(old).toEqual({ tools: [gone], nextCursor: expect.any(String) });

      host.install();
      const fresh = await host.list(3);
      expect(fresh).toEqual({ tools: [added], nextCursor: expect.any(String) });
      const oldNext = await host.list(4, old!.nextCursor!);
      expect(oldNext).toEqual({ tools: [oldPage], nextCursor: expect.any(String) });
      expect(fresh?.nextCursor).not.toBe(old?.nextCursor);
      expect(await host.list(5, fresh!.nextCursor!)).toEqual({ tools: [kept] });
      expect(host.ended()).not.toContain(OWN);
      expect(await host.list(6, oldNext!.nextCursor!)).toEqual({ tools: [kept] });
      await until("the old engine retires after its final page", () => host.ended().includes(OWN));
      expect((await host.ask(7, "tools/list", { cursor: old!.nextCursor! })).error?.code).toBe(-32602);
      expect(await host.call(8, "new")).toEqual([
        INSTALLED,
        [`${MOVED} The tool definitions changed:`, "- New tools: new", "- Tools that are gone: gone, old_page", CLOSING].join("\n"),
      ]);
      expect(await host.call(9, "new")).toEqual([INSTALLED]);
    });

    test("honors a continuation received before its cursor expires during the move", async () => {
      const oldPage = tool("old_page");
      const host = await session([[tool("old")], [oldPage]], [[tool("new")]], true);
      const old = await host.list(2);
      const abandoned = await host.list(3);
      host.install();
      const fresh = host.list(4);
      const next = host.list(5, old!.nextCursor!);
      host.request(6, "tools/list", { cursor: old!.nextCursor! });
      host.cancel(6);
      const duplicate = host.ask(7, "tools/list", { cursor: old!.nextCursor! });
      expect(await fresh).toEqual({ tools: [tool("new")] });
      expect(await next).toEqual({ tools: [oldPage] });
      expect((await duplicate).error?.code).toBe(-32602);
      expect((await host.ask(8, "tools/list", { cursor: abandoned!.nextCursor! })).error?.code).toBe(-32602);
      await until("the old engine retires after the reserved page", () => host.ended().includes(OWN));
    });

    test("retires the old engine when its abandoned cursor is evicted", async () => {
      const host = await session([[tool("old")], []], [[tool("new")], []]);
      const abandoned = await host.list(2);
      host.install();
      for (let id = 3; id < 67; id++) expect((await host.list(id))?.nextCursor).toBeString();
      await until("the old engine retires after cursor eviction", () => host.ended().includes(OWN));
      expect((await host.ask(67, "tools/list", { cursor: abandoned!.nextCursor! })).error?.code).toBe(-32602);
    });

    test("retires the old engine when its queued continuation is cancelled", async () => {
      const host = await session([[tool("old")], []], [[tool("new")]]);
      const old = await host.list(2);
      host.install();
      expect(await host.list(3)).toEqual({ tools: [tool("new")] });
      expect(host.ended()).not.toContain(OWN);
      host.request(4, "tools/list", { cursor: old!.nextCursor! });
      host.cancel(4);
      await until("the old engine retires after continuation cancellation", () => host.ended().includes(OWN));
      expect((await host.ask(5, "tools/list", { cursor: old!.nextCursor! })).error?.code).toBe(-32602);
      expect(host.seen.some((message) => message.id === 4 || message.method === "notifications/message")).toBe(false);
      expect(host.expirations.size).toBe(0);
    });

    test("clears cursor expirations and retires both engines when the host closes", async () => {
      const host = await session([[tool("old")], []], [[tool("new")], []]);
      expect((await host.list(2))?.nextCursor).toBeString();
      host.install();
      expect((await host.list(3))?.nextCursor).toBeString();
      expect(host.expirations.size).toBe(2);
      expect(await host.close()).toBe(0);
      expect(host.expirations.size).toBe(0);
      expect(host.ended().sort()).toEqual([OWN, INSTALLED]);
    });

    test("waits to look for a successor until a tool result carries the discovery notice", async () => {
      const host = await session([[]], [[tool("new")]]);
      host.install();
      expect(await host.list(2)).toEqual({ tools: [tool("new")] });
      await until("the old engine retires after listing tools", () => host.ended().includes(OWN));
      expect(await host.list(3)).toEqual({ tools: [tool("new")] });
      expect(host.successorChecks()).toBe(0);
      expect(await host.call(4, "new")).toEqual([INSTALLED, expect.stringContaining(MOVED)]);
      await until("the front attempts replacement", () => host.replacements() > 0);
      expect(await host.call(5, "new")).toEqual([INSTALLED]);
    });

    test("names what changed, from every page of both lists, once, and the old engine still ends", async () => {
      const host = await session(
        [[tool("a"), tool("b")], [tool("old")]],
        [[tool("b", {}, "Does more.")], [tool("new")], [tool("a", { x: { type: "string", description: "An X." } })]],
      );
      host.install();
      expect(await host.call(2)).toEqual([
        INSTALLED,
        [`${MOVED} The tool definitions changed:`, "- a:", "  - new input x (string, optional): An X.", "- Changed description: b", "- New tools: new", "- Tools that are gone: old", CLOSING].join("\n"),
      ]);
      expect(await host.call(3)).toEqual([INSTALLED]);
      while (!host.ended().includes(OWN)) await Bun.sleep(5);
    });

    test("lists without a note on an unchanged build and reports only the move when its lists match", async () => {
      const listed = [tool("a"), tool("b")];
      const host = await session([listed], [listed]);
      expect(await host.list(2)).toEqual({ tools: listed });
      expect(await host.call(3)).toEqual([OWN]);
      host.install();
      expect(await host.list(4)).toEqual({ tools: listed });
      expect(await host.list(5)).toEqual({ tools: listed });
      expect(await host.call(6)).toEqual([INSTALLED, MOVED]);
      expect(await host.call(7)).toEqual([INSTALLED]);
    });

    test("a discovery move lets an in-flight call finish on its original engine", async () => {
      const host = await session([[]], [[tool("new")]]);
      const gate = path.join(scratch, "gate");
      const running = host.call(2, "slow", { gate });
      try {
        await host.list(3);
        host.install();
        expect(await host.list(4)).toEqual({ tools: [tool("new")] });
        expect(host.ended()).not.toContain(OWN);
        expect(await host.call(5, "new")).toEqual([INSTALLED, expect.stringContaining(MOVED)]);
      } finally {
        writeFileSync(gate, "");
      }
      expect(await running).toEqual([OWN]);
      while (!host.ended().includes(OWN)) await Bun.sleep(5);
    });

    for (const [which, before, after] of [["left", "silent", [[]]], ["opened", [[]], "silent"]] as const) {
      test(`says the tools may have changed when the engine it ${which} does not list them, and the session moves`, async () => {
        const host = await session(before as never, after as never);
        host.install();
        expect(await host.call(2)).toEqual([INSTALLED, `${MOVED} ${UNKNOWN}`]);
        expect(await host.call(3)).toEqual([INSTALLED]);
        expect(host.failures).toEqual([]);
        while (!host.ended().includes(OWN)) await Bun.sleep(5);
      });
    }

    test("says so too when a list cannot be read", async () => {
      const host = await session([[tool("a")]], [["a"]]);
      host.install();
      expect(await host.call(2)).toEqual([INSTALLED, `${MOVED} ${UNKNOWN}`]);
    });

    test("is not lost when the call that moved the session ran twice", async () => {
      const host = await session([[]], [[tool("new")]]);
      const gate = path.join(scratch, "gate");
      const running = host.call(2, "refuse", { gate, reads: INSTALLED });
      // Answered after the front passed the one above on.
      await host.call(3);
      host.install();
      writeFileSync(gate, "");
      const [answer, note] = await running;
      expect(answer).toBe(INSTALLED);
      expect(note).toStartWith("tmb ran this call twice: ");
      expect(note).toEndWith(["The tool definitions changed:", "- New tools: new", CLOSING].join("\n"));
    });

    test("goes out on the next answered call, once, when the call that moved the session is answered with an error", async () => {
      const host = await session([[tool("gone")]], [[tool("new")]]);
      host.install();
      expect(await host.call(2, "gone")).toEqual([]);
      expect(await host.call(3)).toEqual([INSTALLED, [`${MOVED} The tool definitions changed:`, "- New tools: new", "- Tools that are gone: gone", CLOSING].join("\n")]);
      expect(await host.call(4)).toEqual([INSTALLED]);
    });

    test("goes out on the next answered call, once, when the host cancels the moving call during the comparison", async () => {
      const host = await session("silent", [[tool("new")]]);
      host.install();
      void host.call(2);
      // The comparison waits 3 s for the engine that lists nothing.
      await Bun.sleep(300);
      host.cancel(2);
      expect(await host.call(3)).toEqual([INSTALLED, `${MOVED} ${UNKNOWN}`]);
      expect(await host.call(4)).toEqual([INSTALLED]);
    });

    test("goes out on the next answered call, once, when the host cancels the moving call before its answer, and the front is not replaced before that", async () => {
      const host = await session([[]], [[tool("new")]]);
      host.install();
      void host.call(2, "stall");
      await Bun.sleep(500);
      host.cancel(2);
      // Long enough for the engine the session left to end, which a replacement waits for.
      await Bun.sleep(500);
      expect(host.replacements()).toBe(0);
      expect(await host.call(3)).toEqual([INSTALLED, [`${MOVED} The tool definitions changed:`, "- New tools: new", CLOSING].join("\n")]);
      while (host.replacements() === 0) await Bun.sleep(5);
      expect(await host.call(4)).toEqual([INSTALLED]);
    });
  });
}
