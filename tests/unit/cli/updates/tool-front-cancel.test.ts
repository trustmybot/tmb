// A tool call the host cancels no longer holds the session on its build, and a session that stays
// records why (docs/flows/1_INSTALL.md, "A running session keeps its build"). The engines are a
// stand-in that never answers a call to `stall`, as tmb's engine never answers a cancelled call.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";
import { SCHEMA_VERSION } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ENGINE = path.join(import.meta.dir, "stall-engine.ts");
const OWN = "1.0.0";
const INSTALLED = "2.0.0";

type Answer = { id?: unknown; method?: string; result?: { content?: { text: string }[] }; error?: unknown };

/**
 * A front on build OWN; `install()` puts INSTALLED in place of OWN. `moveWait` answers the move
 * rule, and every reason the front records lands in `waits`.
 */
function session(moveWait: () => string | null = () => null) {
  const input = new PassThrough();
  const output = new PassThrough();
  const answers = new Map<unknown, (answer: Answer) => void>();
  createInterface({ input: output }).on("line", (line) => {
    const answer = JSON.parse(line) as Answer;
    if (answer.id !== undefined) answers.get(answer.id)?.(answer);
  });
  const waits: (string | null)[] = [];
  let installed = OWN;
  const front = runFront({
    ownEngine: [process.execPath, ENGINE, OWN],
    installedEngine: [process.execPath, ENGINE, INSTALLED],
    installedVersion: () => installed,
    moveWait,
    ownSchema: SCHEMA_VERSION,
    installedSchema: () => SCHEMA_VERSION,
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
  /** Sends a call the engine never answers; resolves once the front has passed it on. */
  const stall = async (id: number) => {
    void call(id, "stall");
    await Bun.sleep(50);
  };
  const close = async () => {
    input.end();
    return front;
  };
  const install = () => {
    installed = INSTALLED;
  };
  return { send, open, call, stall, install, close, waits };
}

const texts = (answer: Answer) => (answer.result?.content ?? []).map((item) => item.text);

describe("a cancelled tool call", () => {
  test("no longer holds the session: the next call moves it to the installed build", async () => {
    const host = session();
    await host.open();
    await host.stall(2);
    host.install();
    host.send({ method: "notifications/cancelled", params: { requestId: 2, reason: "the Human pressed Esc" } });
    const next = await host.call(3, "echo");
    expect(texts(next)).toEqual([INSTALLED, `tmb moved this session from ${OWN} to ${INSTALLED}.`]);
    expect(host.waits).toEqual([]);
    await host.close();
  });

  test("a call still running, not cancelled, keeps the session and says why", async () => {
    const host = session();
    await host.open();
    await host.stall(2);
    host.install();
    const next = await host.call(3, "echo");
    expect(texts(next)).toEqual([OWN]);
    expect(host.waits).toEqual(["a call of its own is still running"]);
    await host.close();
  });
});

describe("why a session waits", () => {
  test("the move rule's reason is recorded once while it holds, and cleared when the session moves", async () => {
    let reason: string | null = "one of its own tasks is in progress";
    const host = session(() => reason);
    await host.open();
    host.install();
    expect(texts(await host.call(2, "echo"))).toEqual([OWN]);
    expect(texts(await host.call(3, "echo"))).toEqual([OWN]);
    expect(host.waits).toEqual(["one of its own tasks is in progress"]);
    reason = "the record cannot be read";
    expect(texts(await host.call(4, "echo"))).toEqual([OWN]);
    expect(host.waits).toEqual(["one of its own tasks is in progress", "the record cannot be read"]);
    reason = null;
    expect(texts(await host.call(5, "echo"))[0]).toBe(INSTALLED);
    expect(host.waits).toEqual(["one of its own tasks is in progress", "the record cannot be read", null]);
    await host.close();
  });
});
