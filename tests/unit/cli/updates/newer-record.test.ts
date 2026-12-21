// A session's tool server moves to the installed build at its next call by itself (docs/flows/1_INSTALL.md,
// "Hot update"), whatever tasks and runs are open and whatever the record's schema: the one thing
// that holds it is a call of its own still running.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const KEPT = "0.1.0-dev.1";
const INSTALLED = "0.1.0-dev.2";
/** A build installed after the session moved to INSTALLED. */
const NEWER = "0.1.0-dev.3";

describe("the tool server with a task in progress and a live run of its own", () => {
  const ENGINE = path.join(import.meta.dir, "stall-engine.ts");
  type Answer = { id?: unknown; result?: { content?: { text: string }[] } };

  /** A front on build KEPT. `install(version)` puts that build in place of the installed one; INSTALLED unless given. */
  function session() {
    const input = new PassThrough();
    const output = new PassThrough();
    const answers = new Map<unknown, (answer: Answer) => void>();
    createInterface({ input: output }).on("line", (line) => {
      const answer = JSON.parse(line) as Answer;
      if (answer.id !== undefined) answers.get(answer.id)?.(answer);
    });
    const waits: (string | null)[] = [];
    let installed = KEPT;
    // The installed file's engine: replaced in place, as a new install replaces the file.
    const installedEngine = [process.execPath, ENGINE, installed];
    const front = runFront({
      ownEngine: [process.execPath, ENGINE, KEPT],
      installedEngine,
      installedVersion: () => installed,
      env: { ...process.env },
      onVersion: () => {},
      onWait: (reason) => waits.push(reason),
      onMoveFailed: () => {},
      reconnect: "restart it",
      program: "tmb",
      input,
      output,
    });
    const send = (message: Record<string, unknown>) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const ask = (id: number, method: string, params: Record<string, unknown>) =>
      new Promise<Answer>((resolve) => {
        answers.set(id, resolve);
        send({ id, method, params });
      });
    const open = async () => {
      await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
      send({ method: "notifications/initialized" });
    };
    const call = (id: number, name: string) => ask(id, "tools/call", { name, arguments: {} });
    const close = async () => {
      input.end();
      return front;
    };
    const install = (version = INSTALLED) => {
      installed = version;
      installedEngine[2] = version;
    };
    return { open, call, install, close, waits };
  }

  const firstText = (answer: Answer) => answer.result?.content?.[0]?.text;

  test("moves at its next call, a task in progress and a live run of its own notwithstanding", async () => {
    const host = session();
    await host.open();
    host.install();
    expect(firstText(await host.call(2, "echo"))).toBe(INSTALLED);
    expect(host.waits).toEqual([]);
    await host.close();
  });

  test("a call of its own still running still holds it, and nothing else does", async () => {
    const host = session();
    await host.open();
    void host.call(2, "stall");
    await Bun.sleep(50);
    host.install();
    expect(firstText(await host.call(3, "echo"))).toBe(KEPT);
    expect(host.waits).toEqual(["a call of its own is still running"]);
    await host.close();
  });

  test("it moves again at the next call after each newer build, with no hold in between", async () => {
    const host = session();
    await host.open();
    host.install();
    expect(firstText(await host.call(2, "echo"))).toBe(INSTALLED);
    host.install(NEWER);
    expect(firstText(await host.call(3, "echo"))).toBe(NEWER);
    expect(host.waits).toEqual([]);
    await host.close();
  });
});
