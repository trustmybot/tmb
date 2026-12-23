// A session's front replaces its own process with the installed build (docs/flows/1_INSTALL.md, "Hot
// update"): real processes, a real `process.execve` and tmb's own `mcp` command, with stand-in engines.
// The client talks as a slow host does, in partial lines and in bursts, while the change happens.
// What a real process adds is proven here, in both protocols where the hand-over differs; when the
// front replaces itself, and how it goes on when it cannot, is in hand-over.test.ts, in one process.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY, SUBSCRIPTION_ID_META_KEY } from "@modelcontextprotocol/server";
import { openRecord, type TestRecord } from "../../../lib/record.ts";
import { endLeftovers, eventuallyEnded } from "./process-end.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PROGRAM = path.join(import.meta.dir, "session-program.ts");
const OWN = "1.0.0";
const INSTALLED = "2.0.0";
const MODERN = "2026-07-28";
const META = { [PROTOCOL_VERSION_META_KEY]: MODERN, [CLIENT_INFO_META_KEY]: { name: "test", version: "1" }, [CLIENT_CAPABILITIES_META_KEY]: {} };

type Message = { id?: unknown; method?: string; params?: { _meta?: Record<string, unknown> }; result?: { content?: { text: string }[] }; error?: unknown };
type Entry = { pid: number; startedAt: string; title: string | null; ancestors: number[]; build: string; front: string; frontError: string | null };

let scratch: string;
let record: TestRecord;
let project: string;
let installed: string;
let sessions: string;
let child: ChildProcess | undefined;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-front-replace-")));
  record = openRecord();
  project = record.dir;
  installed = path.join(scratch, "bin", "tmb");
  mkdirSync(path.dirname(installed));
  sessions = path.join(scratch, "state", "sessions");
});

afterEach(() => {
  child?.kill("SIGKILL");
  child = undefined;
  endLeftovers(engines());
  record.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** What tmb's own `mcp --takes-over 1` answers, by build: asked once each, since every start of tmb's source is slow. */
const takesOverAnswers = new Map<string, string>();
function takesOver(version: string): string {
  let answer = takesOverAnswers.get(version);
  if (answer === undefined) {
    answer = spawnSync(process.execPath, [PROGRAM, version, "mcp", "--takes-over", "1"], { encoding: "utf8" }).stdout.trim();
    takesOverAnswers.set(version, answer);
  }
  return answer;
}

/** Puts a build at the installed file, by a rename as an update does; `refuses` makes one that takes no front over. */
function install(version: string, refuses = false): void {
  const next = `${installed}.next`;
  const asked = refuses ? 'echo "Unknown option" >&2; exit 2' : `echo '${takesOver(version)}'; exit 0`;
  writeFileSync(next, `#!/bin/sh\ncase "$*" in *'--takes-over 1'*) ${asked};; esac\nexec '${process.execPath}' '${PROGRAM}' ${version} "$@"\n`);
  chmodSync(next, 0o755);
  renameSync(next, installed);
}

async function until(what: string, holds: () => boolean): Promise<void> {
  const limit = Date.now() + 25_000;
  while (!holds()) {
    if (Date.now() > limit) throw new Error(`timed out waiting until ${what}`);
    await Bun.sleep(10);
  }
}

/** The versions of the engines whose input closed, ended or not. */
const closing = () => (existsSync(path.join(scratch, "closing")) ? readFileSync(path.join(scratch, "closing"), "utf8").trim().split("\n") : []);

/** The process ids of the engines started, ended or not. */
const engines = () => (existsSync(path.join(scratch, "engines")) ? readFileSync(path.join(scratch, "engines"), "utf8").trim().split("\n").map(Number) : []);

const text = (message: Message) => message.result?.content?.[0]?.text;

for (const protocol of ["initialize", "server/discover"] as const) {
  const modern = protocol === "server/discover";

  /** Starts a session; with `opens` false it does not wait for the first answer. */
  async function session(extra: Record<string, string> = {}, opens = true) {
    install(OWN);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: scratch, TMB_STATE_DIR: path.join(scratch, "state"), TMB_UPDATE_FILE: installed, TMB_RELEASES_URL: "http://127.0.0.1:9", TMB_RELEASES_API: "http://127.0.0.1:9", STALL_ENGINE_LISTENS: "1", STALL_ENGINE_LOG: path.join(scratch, "ended"), STALL_ENGINE_CLOSING: path.join(scratch, "closing"), SESSION_ENGINES: path.join(scratch, "engines"), ...(modern ? { STALL_ENGINE_PROTOCOL: MODERN } : {}), ...extra };
    for (const name of ["TMB_NO_UPDATE", "TMB_HANDED_OVER", "TMB_INSTALLED_FILE"]) delete env[name];
    const front = spawn(installed, ["mcp", "--host", "test", "--project", project], { env, stdio: ["pipe", "pipe", "pipe"] });
    child = front;
    let exit: { code: number | null; signal: string | null } | null = null;
    front.once("exit", (code, signal) => (exit = { code, signal }));
    let stderr = "";
    front.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const seen: Message[] = [];
    createInterface({ input: front.stdout }).on("line", (line) => seen.push(JSON.parse(line) as Message));
    const line = (message: Record<string, unknown>) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;
    const request = (id: number, method: string, params: Record<string, unknown> = {}) => line({ id, method, params: modern ? { ...params, _meta: META } : params });
    const call = (id: number, name = "echo", args: Record<string, unknown> = {}) => request(id, "tools/call", { name, arguments: args });
    const write = (bytes: string | Buffer) => void front.stdin.write(bytes);
    const answers = (id: number) => seen.filter((message) => message.id === id && message.method === undefined);
    const answer = async (id: number) => {
      await until(`request ${id} is answered; stderr: ${stderr}`, () => answers(id).length > 0);
      return answers(id)[0]!;
    };
    const entry = () => JSON.parse(readFileSync(path.join(sessions, `${front.pid}.json`), "utf8")) as Entry;
    write(request(1, protocol, modern ? {} : { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }));
    if (opens) await answer(1);
    if (!modern) write(line({ method: "notifications/initialized" }));
    /** Installs INSTALLED and has the next call move the engine there. */
    const move = async (id: number) => {
      install(INSTALLED);
      write(call(id));
      expect(text(await answer(id))).toBe(INSTALLED);
    };
    const replaced = () => until(`the front is replaced; stderr: ${stderr}`, () => entry().front === INSTALLED);
    const ended = () => until("the process ends", () => exit !== null);
    return { front, seen, line, request, call, write, answers, answer, entry, move, replaced, ended, exit: () => exit, stderr: () => stderr };
  }

  describe.skipIf(typeof process.execve !== "function" || process.platform === "win32")(`a session's front after a move (${protocol})`, () => {
    test("loses no message and answers none twice, sent in partial lines and in bursts throughout", async () => {
      const host = await session();
      await host.move(2);
      const sent: number[] = [];
      let id = 100;
      // Characters of more than one byte, so a chunk may end inside one.
      const next = () => {
        sent.push(id);
        return Buffer.from(host.call(id++, "echo", { note: "é漢字🙂".repeat(20) }));
      };
      let round = 0;
      // One slow line at a time, with pauses long enough for the change to begin between and inside them.
      const talk = async () => {
        const pause = [0, 2, 5, 15, 40, 100][round % 6]!;
        if (round % 3 === 0) for (let burst = 0; burst < 40; burst++) host.write(next());
        else {
          const bytes = next();
          const cut = 1 + ((round * 37) % (bytes.length - 2));
          host.write(bytes.subarray(0, cut));
          await Bun.sleep(pause);
          host.write(bytes.subarray(cut));
        }
        await Bun.sleep(pause);
        round++;
      };
      const limit = Date.now() + 25_000;
      while (host.entry().front !== INSTALLED && Date.now() < limit) await talk();
      expect(host.entry().front).toBe(INSTALLED);
      for (let after = 0; after < 6; after++) await talk();
      await until("every call is answered", () => sent.every((call) => host.answers(call).length > 0));
      // Answers keep their order, so a second answer to any call comes before this one's.
      host.write(host.call(99));
      await host.answer(99);
      expect(sent.filter((call) => host.answers(call).length !== 1)).toEqual([]);
      expect(host.answers(sent.at(-1)!).map(text)).toEqual([INSTALLED]);
      expect(host.exit()).toBeNull();
    });

    test("hands on what arrives while the old engine ends, a line cut in two included", async () => {
      const host = await session({ STALL_ENGINE_LINGERS: "200" });
      await host.move(2);
      await until("the change has begun", () => closing().includes(INSTALLED));
      const bytes = Buffer.from(host.call(11, "echo", { note: "漢字" }));
      const cut = bytes.indexOf(Buffer.from("漢")) + 1;
      host.write(Buffer.concat([Buffer.from(host.call(10)), bytes.subarray(0, cut)]));
      await host.replaced();
      host.write(bytes.subarray(cut));
      expect(text(await host.answer(10))).toBe(INSTALLED);
      expect(text(await host.answer(11))).toBe(INSTALLED);
      expect([host.answers(10).length, host.answers(11).length]).toEqual([1, 1]);
    });

    if (!modern) {
      test("runs the installed build in the same process, with the session's entry and the host's connection kept", async () => {
        const host = await session();
        const before = host.entry();
        expect(before).toMatchObject({ build: OWN, front: OWN });
        await until("the look for an update is over", () => existsSync(path.join(scratch, "state", "last-check.json")));
        const lookedAt = readFileSync(path.join(scratch, "state", "last-check.json"), "utf8");
        await host.move(2);
        await host.replaced();
        const told = host.seen.length;
        expect(host.entry()).toEqual({ ...before, build: INSTALLED, front: INSTALLED });
        host.write(host.call(3));
        expect(await host.answer(3)).toMatchObject({ result: { content: [{ type: "text", text: INSTALLED }] } });
        // The change itself told the host nothing: after it came the answer alone, without a second line.
        expect(host.seen.slice(told)).toEqual(host.answers(3));
        expect(host.answers(3)[0]!.result!.content).toHaveLength(1);
        expect(readFileSync(path.join(scratch, "state", "last-check.json"), "utf8")).toBe(lookedAt);
        expect(readdirSync(sessions)).toEqual([`${host.front.pid}.json`]);
        // The engine the first front started, and the one it moved to, both ended before the change.
        expect(readFileSync(path.join(scratch, "ended"), "utf8").trim().split("\n").sort()).toEqual([OWN, INSTALLED]);
        host.front.stdin.end();
        await host.ended();
        expect(host.exit()).toEqual({ code: 0, signal: null });
        expect(readdirSync(sessions)).toEqual([]);
      });

      test("loses nothing of an answer the host has not read yet", async () => {
        const host = await session();
        install(INSTALLED);
        host.front.stdout.pause();
        const size = 3_000_000;
        host.write(host.call(2, "big", { size }));
        await until("the answer begins to arrive", () => host.front.stdout.readableLength > 0);
        // Each has the front look for a quiet moment again. One that did not wait for the host to
        // read would ask the installed build and end its engine within this time.
        for (let look = 0; look < 20; look++) {
          host.write(host.line({ method: "notifications/roots/list_changed" }));
          await Bun.sleep(20);
        }
        expect(closing()).not.toContain(INSTALLED);
        expect(host.entry()).toMatchObject({ build: INSTALLED, front: OWN });
        host.front.stdout.resume();
        expect(text(await host.answer(2))).toHaveLength(INSTALLED.length + size);
        await host.replaced();
      });

      test("ends on a signal as before: its entry goes and it exits 0", async () => {
        const host = await session();
        await host.move(2);
        await host.replaced();
        // Answered, so the new front listens for signals.
        host.write(host.call(3));
        await host.answer(3);
        host.front.kill("SIGTERM");
        await host.ended();
        expect(host.exit()).toEqual({ code: 0, signal: null });
        expect(readdirSync(sessions)).toEqual([]);
      });

      test("stays when the installed build does not say yes, and says why in the session's entry alone", async () => {
        const host = await session();
        install(INSTALLED, true);
        host.write(host.call(2));
        expect(text(await host.answer(2))).toBe(INSTALLED);
        await until("the front knows it stays", () => host.entry().frontError !== null);
        expect(host.entry()).toMatchObject({ build: INSTALLED, front: OWN, frontError: "the installed build did not say that it can take a running front over" });
        host.write(host.call(3));
        expect((await host.answer(3)).result!.content).toEqual([{ type: "text", text: INSTALLED } as never]);
        expect(host.exit()).toBeNull();
      });
    }

    if (modern) {
      test("keeps an open subscription, without a second acknowledgement or an end", async () => {
        const host = await session();
        host.write(host.request(7, "subscriptions/listen", { notifications: { toolsListChanged: true } }));
        const about = (method: string) => host.seen.filter((message) => message.method === method && message.params?._meta?.[SUBSCRIPTION_ID_META_KEY] === 7);
        await until("the subscription is acknowledged", () => about("notifications/subscriptions/acknowledged").length > 0);
        await host.move(2);
        await host.replaced();
        host.write(host.call(3));
        await host.answer(3);
        expect(about("notifications/subscriptions/acknowledged")).toHaveLength(1);
        expect(about("notifications/tools/list_changed")).toHaveLength(1);
        expect(host.answers(7)).toEqual([]);
        // The new front holds the subscription: the engine it started ends it with the session.
        host.front.stdin.end();
        await host.ended();
        expect(host.answers(7)).toHaveLength(1);
      });
    }
  });

  if (!modern) {
    describe.skipIf(typeof process.execve !== "function" || process.platform === "win32")("a session that ends while its front starts an engine", () => {
      type Host = Awaited<ReturnType<typeof session>>;
      const started = (count: number) => until(`engine ${count} starts`, () => engines().length === count);
      /** Has the next call move the session, whose new engine is the second one started. */
      const move = async (host: Host) => {
        install(INSTALLED);
        host.write(host.call(2, "issue_list"));
        await started(2);
      };
      const moments: [string, (host: Host) => Promise<void>][] = [
        ["at its start", () => started(1)],
        ["during a move", async (host) => {
          await host.answer(1);
          await move(host);
        }],
        ["just after the front replaced itself", async (host) => {
          await host.answer(1);
          await move(host);
          await started(3);
          expect(host.entry().front).toBe(INSTALLED);
        }],
      ];
      const ends: [string, (host: Host) => void][] = [
        ["the host closes the connection", (host) => void host.front.stdin.end()],
        ["the front gets a signal", (host) => void host.front.kill("SIGTERM")],
      ];
      for (const [when, reached] of moments) {
        for (const [how, end] of ends) {
          test(`leaves no engine: ${how} ${when}`, async () => {
            const host = await session({ SESSION_REAL_ENGINE: "1" }, false);
            await reached(host);
            end(host);
            await host.ended();
            expect(await eventuallyEnded(engines())).toEqual([]);
          });
        }
      }
    });

    describe.skipIf(process.platform === "win32")("an engine that crashes while it serves", () => {
      test("ends the process with its exit code, though the host keeps its end open and the engine before it still runs a call", async () => {
        const host = await session({ STALL_ENGINE_LINGERS: "3000" });
        host.write(host.call(2, "slow", { ms: 60_000 }));
        // Answered on OWN, so the call before it is there too.
        host.write(host.call(3));
        await host.answer(3);
        await host.move(4);
        host.write(host.call(5));
        host.write(host.call(6, "die"));
        await host.ended();
        expect(host.exit()).toEqual({ code: 3, signal: null });
        expect(text(await host.answer(5))).toBe(INSTALLED);
        // The process did not wait for the engine that ran the slow call.
        expect(existsSync(path.join(scratch, "ended"))).toBe(false);
        expect(readdirSync(sessions)).toEqual([]);
      });
    });
  }
}

describe("a front started on a hand-over it cannot go on with", () => {
  /** Runs a front on `handOver` with the host's connection open; resolves once the process ended. */
  async function takeOver(handOver: string) {
    install(INSTALLED);
    mkdirSync(sessions, { recursive: true });
    const file = path.join(sessions, "1.hand-over");
    writeFileSync(file, handOver);
    const front = spawn(installed, ["mcp", "--host", "test", "--project", project, "--take-over", file], { env: { ...process.env, HOME: scratch, TMB_STATE_DIR: path.join(scratch, "state"), TMB_UPDATE_FILE: installed }, stdio: ["pipe", "pipe", "pipe"] });
    child = front;
    let stdout = "";
    let stderr = "";
    front.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    front.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const code = await new Promise((resolve) => front.once("close", resolve));
    return { code, stdout, stderr };
  }

  test("ends with an error on stderr when it cannot be read, and leaves no hand-over and no entry", async () => {
    const { code, stdout, stderr } = await takeOver('{"format":1,"engineVer');
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toContain("cannot go on with this session");
    expect(stderr).toContain("To go on, restart the host.");
    expect(readdirSync(sessions)).toEqual([]);
  });

  test("ends with an error on stderr when its engine cannot be opened, rather than stay without one", async () => {
    // This engine offers no protocol version, so it refuses the opening.
    const { code, stdout, stderr } = await takeOver(JSON.stringify({ format: 1, engineVersion: INSTALLED, initialize: null, opening: { method: "server/discover", params: { _meta: META } }, subscriptions: [], engineRequestCount: 0, unread: "" }));
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toContain("this session's tool server could not start again");
    expect(readdirSync(sessions)).toEqual([]);
  });
});
