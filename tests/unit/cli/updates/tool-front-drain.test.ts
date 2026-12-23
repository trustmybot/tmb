// After an update the session's new calls run on the installed build at once, while the engine it
// left answers the calls it already runs; a call that engine refuses for a newer record runs once
// more on the installed build (docs/flows/1_INSTALL.md, "Hot update"). Each test runs in both
// protocols: a host that opens with `initialize`, and one that opens with `server/discover`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY } from "@modelcontextprotocol/server";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";
import { openRecord } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const STAND_IN = path.join(import.meta.dir, "stall-engine.ts");
const TMB_ENGINE = path.join(import.meta.dir, "meta-engine.ts");
const OWN = "1.0.0";
const INSTALLED = "2.0.0";
const NEWEST = "3.0.0";
const MODERN = "2026-07-28";
const META = { [PROTOCOL_VERSION_META_KEY]: MODERN, [CLIENT_INFO_META_KEY]: { name: "test", version: "1" }, [CLIENT_CAPABILITIES_META_KEY]: {} };

type Message = {
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
  result?: { isError?: boolean; content?: { text: string }[] };
  error?: { code: number; message: string };
};

let scratch: string;
let log: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-front-drain-")));
  log = path.join(scratch, "ended");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const movedLine = (from: string, to: string) => `tmb moved this session from ${from} to ${to}.`;
const texts = (answer: Message) => (answer.result?.content ?? []).map((part) => part.text);
/** The versions of the stand-in engines whose input closed. */
const ended = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);

/** The file the call `id` waits for before it is answered; `finish(id)` makes it. */
const gate = (id: number) => path.join(scratch, `gate-${id}`);
const finish = (id: number) => writeFileSync(gate(id), "");

async function until(holds: () => boolean): Promise<void> {
  while (!holds()) await Bun.sleep(10);
}

for (const protocol of ["initialize", "server/discover"] as const) {
  const modern = protocol === "server/discover";
  const standIn = (version: string) => [process.execPath, STAND_IN, version, ...(modern ? [MODERN] : [])];

  /** An open session on build OWN; `install(version)` puts that build in place of the installed one. */
  async function session(ownEngine = standIn(OWN)) {
    const input = new PassThrough();
    const output = new PassThrough();
    const seen: Message[] = [];
    createInterface({ input: output }).on("line", (line) => seen.push(JSON.parse(line) as Message));
    const waits: (string | null)[] = [];
    let installed = OWN;
    /** How often the front read the installed version: once for each tool call, before it sends the call on. */
    let reads = 0;
    let landsNow: (() => boolean) | null = null;
    const installedEngine = standIn(OWN);
    const install = (version = INSTALLED) => {
      installed = version;
      installedEngine[2] = version;
    };
    let exit: number | null = null;
    const front = runFront({
      ownEngine,
      installedEngine,
      installedVersion: () => {
        reads++;
        if (landsNow?.()) install();
        return installed;
      },
      env: { ...process.env, STALL_ENGINE_LOG: log },
      onVersion: () => {},
      onWait: (reason) => waits.push(reason),
      onMoveFailed: () => {},
      reconnect: "restart it",
      program: "tmb",
      input,
      output,
    }).then((code) => (exit = code));
    const send = (message: Record<string, unknown>) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const answersTo = (id: number) => seen.filter((message) => message.id === id && message.method === undefined);
    const ask = async (id: number, method: string, params: Record<string, unknown>) => {
      send({ id, method, params: modern ? { ...params, _meta: META } : params });
      await until(() => answersTo(id).length > 0);
      return answersTo(id)[0]!;
    };
    if (modern) await ask(1, protocol, {});
    else {
      await ask(1, protocol, { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
      send({ method: "notifications/initialized" });
    }
    const call = (id: number, name: string, args: Record<string, unknown> = {}) => ask(id, "tools/call", { name, arguments: args });
    /** Sends a call and waits until the front has passed it on, so a build installed next finds it running. */
    const start = async (id: number, name: string, args: Record<string, unknown> = {}) => {
      const before = reads;
      const answer = call(id, name, args);
      await until(() => reads > before);
      return { answer };
    };
    /** Installs INSTALLED at the first read of the installed version for which `lands` holds. */
    const installAfter = (lands: () => boolean) => {
      landsNow = lands;
    };
    const close = async () => {
      input.end();
      await front;
    };
    return { seen, waits, send, answersTo, call, start, install, installAfter, close, exit: () => exit };
  }

  describe(`a call still running when the update lands (${protocol})`, () => {
    test("is answered by the engine it started on, while the next call runs on the installed build", async () => {
      const host = await session();
      const { answer: running } = await host.start(2, "slow", { gate: gate(2) });
      host.install();
      expect(texts(await host.call(3, "echo"))).toEqual([INSTALLED, movedLine(OWN, INSTALLED)]);
      expect(host.answersTo(2)).toEqual([]);
      expect(ended()).toEqual([]);
      expect(host.waits).toEqual([]);
      finish(2);
      expect(texts(await running)).toEqual([OWN]);
      // Its last call answered, the old engine ends, and the session goes on.
      await until(() => ended().includes(OWN));
      expect(texts(await host.call(4, "echo"))).toEqual([INSTALLED]);
      await host.close();
      expect(host.exit()).toBe(0);
    });

    test("outlives a second update: two engines drain at once", async () => {
      const host = await session();
      const { answer: first } = await host.start(2, "slow", { gate: gate(2) });
      host.install();
      const { answer: second } = await host.start(3, "slow", { gate: gate(3) });
      // Answered on INSTALLED, so that move is over.
      await host.call(5, "echo");
      host.install(NEWEST);
      expect(texts(await host.call(4, "echo"))).toEqual([NEWEST, movedLine(INSTALLED, NEWEST)]);
      finish(2);
      finish(3);
      expect(texts(await first)).toEqual([OWN]);
      expect(texts(await second)).toEqual([INSTALLED, movedLine(OWN, INSTALLED)]);
      await until(() => ended().length === 2);
      expect(ended().sort()).toEqual([OWN, INSTALLED]);
      await host.close();
    });

    test("is cancelled on the engine that holds it", async () => {
      const host = await session();
      await host.start(2, "stall");
      const { answer: kept } = await host.start(3, "slow", { gate: gate(3) });
      host.install();
      await host.call(4, "echo");
      host.send({ method: "notifications/cancelled", params: { requestId: 2 } });
      await until(() => host.seen.some((message) => message.method === "notifications/message"));
      expect(host.seen.filter((message) => message.method === "notifications/message").map((message) => message.params?.data)).toEqual([`${OWN} heard the cancel of 2`]);
      finish(3);
      expect(texts(await kept)).toEqual([OWN]);
      expect(host.answersTo(2)).toEqual([]);
      await host.close();
    });

    test("no longer holds the old engine once cancelled", async () => {
      const host = await session();
      await host.start(2, "stall");
      host.install();
      await host.call(3, "echo");
      expect(ended()).toEqual([]);
      host.send({ method: "notifications/cancelled", params: { requestId: 2 } });
      await until(() => ended().includes(OWN));
      await host.close();
    });

    test("is answered with an error when its engine dies, and the session goes on", async () => {
      const host = await session();
      const { answer: dying } = await host.start(2, "die", { gate: gate(2) });
      const { answer: beside } = await host.start(3, "stall");
      host.install();
      await host.call(4, "echo");
      finish(2);
      for (const answer of [await dying, await beside]) {
        expect(answer.error?.code).toBe(-32603);
        expect(answer.error?.message).toContain(`tmb ${OWN}, which ran this request, ended before it answered`);
      }
      expect(texts(await host.call(5, "echo"))).toEqual([INSTALLED]);
      expect(host.exit()).toBeNull();
      await host.close();
    });

    test("gets the host's answer to its own question, though both engines ask under one id", async () => {
      const host = await session();
      const { answer: old } = await host.start(2, "ask");
      const questions = () => host.seen.filter((message) => message.method === "elicitation/create");
      await until(() => questions().length === 1);
      host.install();
      const { answer: next } = await host.start(3, "ask");
      await until(() => questions().length === 2);
      const idOf = (version: string) => questions().find((message) => message.params?.message === version)!.id;
      expect(idOf(OWN)).not.toBe(idOf(INSTALLED));
      host.send({ id: idOf(INSTALLED), result: "new" });
      host.send({ id: idOf(OWN), result: "old" });
      expect(texts(await old)).toEqual([`${OWN} was told "old"`]);
      expect(texts(await next)[0]).toBe(`${INSTALLED} was told "new"`);
      await host.close();
    });
  });

  describe(`a call refused for a newer record (${protocol})`, () => {
    const ranTwice = (version: string) => expect.stringMatching(new RegExp(`^tmb ran this call twice: .* on ${version.replaceAll(".", "\\.")};`));

    test("by an engine the session left runs once more on the installed build, and the host gets that one answer", async () => {
      const host = await session();
      const { answer: running } = await host.start(2, "refuse", { gate: gate(2), reads: INSTALLED });
      host.install();
      await host.call(3, "echo");
      finish(2);
      const answer = await running;
      expect(answer.result?.isError).toBeUndefined();
      expect(texts(answer)).toEqual([INSTALLED, ranTwice(INSTALLED)]);
      await until(() => ended().includes(OWN));
      await host.call(4, "echo");
      expect(host.answersTo(2)).toHaveLength(1);
      await host.close();
    });

    test("by the session's own engine moves the session, then runs once more", async () => {
      const host = await session();
      const { answer: running } = await host.start(2, "refuse", { gate: gate(2), reads: INSTALLED });
      host.install();
      finish(2);
      expect(texts(await running)).toEqual([INSTALLED, ranTwice(INSTALLED)]);
      expect(texts(await host.call(3, "echo"))).toEqual([INSTALLED]);
      expect(host.answersTo(2)).toHaveLength(1);
      await host.close();
    });

    test("twice is not run a third time", async () => {
      const host = await session();
      const { answer: running } = await host.start(2, "refuse", { gate: gate(2), reads: NEWEST });
      host.install();
      finish(2);
      const answer = await running;
      expect(answer.result?.isError).toBe(true);
      expect(texts(answer)).toEqual([`${INSTALLED} refuses`, ranTwice(INSTALLED)]);
      // A newer build still finds the call answered, not waiting for one more run.
      host.install(NEWEST);
      await host.call(3, "echo");
      expect(host.answersTo(2)).toHaveLength(1);
      await host.close();
    });

    test("with no other build installed keeps its refusal", async () => {
      const host = await session();
      const answer = await host.call(2, "refuse", { reads: INSTALLED });
      expect(texts(answer)).toEqual([`${OWN} refuses`]);
      expect(host.answersTo(2)).toHaveLength(1);
      await host.close();
    });

    test("without the rerun mark is not run again", async () => {
      const host = await session();
      const { answer: running } = await host.start(2, "refuse", { gate: gate(2), reads: INSTALLED, mark: false });
      host.install();
      await host.call(3, "echo");
      finish(2);
      expect(texts(await running)).toEqual([`${OWN} refuses`]);
      await host.close();
    });

    test("that the host cancelled is not run again", async () => {
      const host = await session();
      await host.start(2, "refuse", { gate: gate(2), reads: INSTALLED });
      const { answer: beside } = await host.start(3, "slow", { gate: gate(3) });
      host.install();
      await host.call(4, "echo");
      host.send({ method: "notifications/cancelled", params: { requestId: 2 } });
      finish(2);
      // The refusal comes before the other call's answer.
      await Bun.sleep(50);
      finish(3);
      await beside;
      await host.call(5, "echo");
      expect(host.answersTo(2)).toEqual([]);
      await host.close();
    });

    test("by tmb's own tool server is marked, so it runs again", async () => {
      const record = openRecord();
      try {
        const host = await session([process.execPath, TMB_ENGINE, record.dir, OWN]);
        expect((await host.call(2, "issue_create", { title: "before the update" })).result?.isError).toBeFalsy();
        const db = new Database(record.path);
        const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
        db.run(`PRAGMA user_version = ${version + 1}`);
        db.close();
        const refused = await host.call(3, "issue_create", { title: "no newer build yet" });
        expect(refused.result?.isError).toBe(true);
        expect(texts(refused)[0]).toContain("This write was refused; anything written before it stays. Call issue_create again once this session runs a tmb that reads the record");
        // The version the installed file reports is read once before the call, and once more when it is refused.
        let asked = 0;
        host.installAfter(() => asked++ > 0);
        expect(texts(await host.call(4, "issue_create", { title: "after it" }))).toEqual([INSTALLED, ranTwice(INSTALLED)]);
        await host.close();
      } finally {
        record.close();
      }
    });
  });
}
