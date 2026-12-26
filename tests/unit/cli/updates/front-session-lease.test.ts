// `tmb mcp`'s front writes the session a tools/call's `_meta` names into its own lease, for Codex and
// Antigravity, without rewriting the lease on repeated calls of the same session, and keeps already
// named sessions when a newer build's front takes over (ADAPTERS.md "The tool server learns its session
// the host's way").
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Lease } from "../../../../src/cli/updates/update-state.ts";
import { Updater } from "../../../../src/cli/updates/updater.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";
import { installStandIn, readEngines, until } from "./front-helpers.ts";
import { endLeftovers } from "./process-end.ts";

setDefaultTimeout(30_000);

const OWN = "1.0.0";
const INSTALLED = "2.0.0";

type Message = { id?: unknown; method?: string; result?: { isError?: boolean; content?: { text: string }[] }; error?: unknown };

let scratch: string;
let record: TestRecord;
let project: string;
let installed: string;
let stateDir: string;
let sessionsDir: string;
let child: ChildProcess | undefined;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-front-session-")));
  record = openRecord();
  project = record.dir;
  installed = path.join(scratch, "bin", "tmb");
  mkdirSync(path.dirname(installed));
  stateDir = path.join(scratch, "state");
  sessionsDir = path.join(stateDir, "sessions");
});

afterEach(() => {
  child?.kill("SIGKILL");
  child = undefined;
  endLeftovers(engines());
  record.close();
  rmSync(scratch, { recursive: true, force: true });
});

const install = (version: string) => installStandIn(installed, version);
const engines = () => readEngines(path.join(scratch, "engines"));

async function startFront(host: string, hostEnv: NodeJS.ProcessEnv = {}) {
  install(OWN);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: scratch,
    TMB_STATE_DIR: stateDir,
    TMB_UPDATE_FILE: installed,
    TMB_RELEASES_URL: "http://127.0.0.1:9",
    TMB_RELEASES_API: "http://127.0.0.1:9",
    SESSION_ENGINES: path.join(scratch, "engines"),
    ...hostEnv,
  };
  for (const name of ["TMB_NO_UPDATE", "TMB_HANDED_OVER", "TMB_INSTALLED_FILE"]) delete env[name];
  const proc = spawn(installed, ["mcp", "--host", host, "--project", project], { env, stdio: ["pipe", "pipe", "pipe"] });
  child = proc;
  const exited = new Promise<number | null>((resolve) => proc.once("exit", (code) => resolve(code)));
  const answers = new Map<unknown, (message: Message) => void>();
  createInterface({ input: proc.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as Message;
    if (message.method === undefined && message.id !== undefined) answers.get(message.id)?.(message);
  });
  const send = (message: Record<string, unknown>) => proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const ask = (id: number, method: string, params: Record<string, unknown> = {}) =>
    new Promise<Message>((resolve) => {
      answers.set(id, resolve);
      send({ id, method, params });
    });
  const opening = await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  expect(opening.error).toBeUndefined();
  send({ method: "notifications/initialized" });

  const leasePath = path.join(sessionsDir, `${proc.pid!}.json`);
  const readLease = () => JSON.parse(readFileSync(leasePath, "utf8")) as Lease;
  const updater = new Updater({ version: OWN, target: installed, stateDir, releasesUrl: "http://127.0.0.1:9", releasesApi: "http://127.0.0.1:9", enabled: true });
  const end = async () => {
    proc.stdin.end();
    return exited;
  };
  return { proc, ask, leasePath, readLease, updater, end };
}

describe("tmb mcp's front names the session in its lease from tools/call _meta", () => {
  test("for Codex, trims the id, ignores blank or missing _meta, avoids rewriting on repeat, and keeps multiple sessions", async () => {
    const session = await startFront("codex");
    expect(session.updater.connections(project)).toEqual({ sessions: [], unnamed: true });

    // Missing and blank session ids leave the lease unnamed.
    await session.ask(2, "tools/call", { name: "meta", arguments: {} });
    await session.ask(3, "tools/call", { name: "meta", arguments: {}, _meta: { sessionId: "   " } });
    expect(session.updater.connections(project)).toEqual({ sessions: [], unnamed: true });

    // First named call adds the trimmed session to the lease.
    const first = await session.ask(4, "tools/call", { name: "meta", arguments: {}, _meta: { sessionId: "  codex-1  " } });
    expect(first.result?.isError).toBeFalsy();
    expect(JSON.parse(first.result!.content![0]!.text)).toEqual({ sessionId: "  codex-1  " });
    expect(session.readLease().hostSessions).toEqual([{ host: "codex", id: "codex-1" }]);
    expect(session.updater.connections(project)).toEqual({ sessions: [{ host: "codex", id: "codex-1" }], unnamed: false });

    // A second call for the same session writes nothing (writeJson replaces the file via rename, so the inode stays the same).
    const inodeBefore = statSync(session.leasePath).ino;
    await session.ask(5, "tools/call", { name: "meta", arguments: {}, _meta: { sessionId: "codex-1" } });
    expect(statSync(session.leasePath).ino).toBe(inodeBefore);

    // A call naming a second session adds it beside the first.
    await session.ask(6, "tools/call", { name: "meta", arguments: {}, _meta: { sessionId: "codex-2" } });
    expect(session.updater.connections(project)).toEqual({
      sessions: [
        { host: "codex", id: "codex-1" },
        { host: "codex", id: "codex-2" },
      ],
      unnamed: false,
    });

    expect(await session.end()).toBe(0);
  });

  test("for Antigravity, writes the root conversation id from _meta into the lease", async () => {
    const session = await startFront("antigravity");
    expect(session.updater.connections(project)).toEqual({ sessions: [], unnamed: true });

    const call = await session.ask(2, "tools/call", {
      name: "meta",
      arguments: {},
      _meta: {
        "antigravity.google/root_conversation_id": "agy-root-1",
        "antigravity.google/conversation_id": "agy-sub-1",
      },
    });
    expect(call.result?.isError).toBeFalsy();
    expect(session.readLease().hostSessions).toEqual([{ host: "antigravity", id: "agy-root-1" }]);
    expect(session.updater.connections(project)).toEqual({ sessions: [{ host: "antigravity", id: "agy-root-1" }], unnamed: false });

    expect(await session.end()).toBe(0);
  });

  test("a front that takes over from another build keeps the sessions already named in the lease", async () => {
    const session = await startFront("codex");
    await session.ask(2, "tools/call", { name: "meta", arguments: {}, _meta: { sessionId: "codex-before" } });
    expect(session.readLease().hostSessions).toEqual([{ host: "codex", id: "codex-before" }]);

    // Install a newer build, trigger a move at the next tool call, and wait for the front to replace itself.
    install(INSTALLED);
    await session.ask(3, "tools/call", { name: "meta", arguments: {}, _meta: { sessionId: "codex-before" } });
    await until("the new front wrote its version to the lease", () => existsSync(session.leasePath) && session.readLease().front === INSTALLED);

    expect(session.readLease()).toMatchObject({
      build: INSTALLED,
      front: INSTALLED,
      hostSessions: [{ host: "codex", id: "codex-before" }],
    });
    // The server of a host that names no session at its start knows no id to write.
    expect(session.readLease()).not.toHaveProperty("hostSession");

    // A call on the new front with a second session keeps the first and adds the second.
    await session.ask(4, "tools/call", { name: "meta", arguments: {}, _meta: { sessionId: "codex-after" } });
    expect(session.readLease().hostSessions).toEqual([
      { host: "codex", id: "codex-before" },
      { host: "codex", id: "codex-after" },
    ]);

    expect(await session.end()).toBe(0);
  });

  test("a front that takes over a lease naming no session writes the host's session id and keeps the other fields", async () => {
    const session = await startFront("claude-code", { CLAUDE_CODE_SESSION_ID: "claude-1" });
    // A lease from a build that did not write the host's session yet.
    const { hostSession, ...started } = session.readLease();
    expect(hostSession).toEqual({ host: "claude-code", id: "claude-1" });
    const older: Lease = { ...started, title: "My session", hostSessions: [{ host: "claude-code", id: "claude-0" }] };
    writeFileSync(session.leasePath, JSON.stringify(older));

    install(INSTALLED);
    await session.ask(2, "tools/call", { name: "meta", arguments: {} });
    await until("the new front wrote its version to the lease", () => existsSync(session.leasePath) && session.readLease().front === INSTALLED);

    const { pid, project: leaseProject, startedAt, ancestors, title, hostSessions } = older;
    expect(session.readLease()).toMatchObject({ pid, project: leaseProject, startedAt, ancestors, title, hostSessions, build: INSTALLED, hostSession: { host: "claude-code", id: "claude-1" } });

    expect(await session.end()).toBe(0);
  });

  test("retries writing a session id on the next tool call when the lease could not be read", async () => {
    const session = await startFront("codex");
    const saved = readFileSync(session.leasePath, "utf8");
    // Remove the lease before the first call so addHostSession cannot read it.
    rmSync(session.leasePath);

    await session.ask(2, "tools/call", { name: "meta", arguments: {}, _meta: { sessionId: "codex-retry" } });
    expect(existsSync(session.leasePath)).toBe(false);

    // Restore the lease and repeat the same session id: it must be written now.
    writeFileSync(session.leasePath, saved);
    await session.ask(3, "tools/call", { name: "meta", arguments: {}, _meta: { sessionId: "codex-retry" } });
    expect(session.readLease().hostSessions).toEqual([{ host: "codex", id: "codex-retry" }]);

    expect(await session.end()).toBe(0);
  });
});
