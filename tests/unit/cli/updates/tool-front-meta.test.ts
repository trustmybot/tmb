// A tool call's `_meta` reaches the engine through the front unchanged, so an engine whose host
// names its session there can record the call under it (ADAPTERS.md "The tool server learns its
// session the host's way"). The engine is a stand-in that answers with the `_meta` it got;
// tests/integration/cli/hot-update-front.test.ts runs tmb's own tool server.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ENGINE = path.join(import.meta.dir, "stall-engine.ts");

type Answer = { id?: unknown; result?: { isError?: boolean; content?: { text: string }[] }; error?: unknown };

/** The fronts a test opened, ended after it so none leaves an engine running, also when it failed. */
const ends: (() => Promise<number>)[] = [];

afterEach(async () => {
  for (const end of ends.splice(0)) await end();
});

describe("the front forwards a tool call's _meta", () => {
  test("a call's _meta reaches the engine unchanged", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const answers = new Map<unknown, (answer: Answer) => void>();
    createInterface({ input: output }).on("line", (line) => {
      const answer = JSON.parse(line) as Answer;
      answers.get(answer.id)?.(answer);
    });
    const ask = (id: number, method: string, params: Record<string, unknown>) =>
      new Promise<Answer>((resolve) => {
        answers.set(id, resolve);
        input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    const front = runFront({
      ownEngine: [process.execPath, ENGINE, "0.0.0-meta"],
      installedEngine: null,
      installedVersion: () => null,
      onWait: () => {},
      env: { ...process.env },
      onVersion: () => {},
      onMoveFailed: () => {},
      restartHost: "restart it",
      reloadTools: "a new chat",
      program: "tmb",
      input,
      output,
    });
    ends.push(() => (input.end(), front));
    const opening = await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(opening.error).toBeUndefined();
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const call = await ask(2, "tools/call", { name: "meta", arguments: {}, _meta: { sessionId: "host-front" } });
    expect(call.result?.isError).toBeFalsy();
    expect(JSON.parse(call.result!.content![0]!.text)).toEqual({ sessionId: "host-front" });
    input.end();
    expect(await front).toBe(0);
  });
});
