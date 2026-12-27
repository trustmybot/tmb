// `tmb mcp --host codex` where Codex does not run tmb's hooks, as in the ChatGPT desktop app, which never asks the
// user to trust them: the server's instructions name session_start, which gives the planner what the hook would have
// (ADAPTERS.md "Where Codex does not run tmb's hooks"). Codex is a stand-in, and no model runs.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CodexAdapter } from "../../../src/adapters/codex/index.ts";
import { HOOKS_LIST_TIMEOUT_MS } from "../../../src/adapters/codex/hooks-trust.ts";
import { handleEvent, localSessionEnvironment, roleStartEnvironment } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { CLI, tmbProcesses, type ToolResult } from "../../lib/tmb-processes.ts";
import { appendOpenTask } from "../../unit/adapters/task-fixtures.ts";
import { type AppServer, runs, sessionStartHook, writeCodex } from "../../unit/adapters/codex/app-server-fixtures.ts";
import { installStandIn, readEngines, SESSION_PROGRAM, until } from "../../unit/cli/updates/front-helpers.ts";

setDefaultTimeout(30_000);

const TOOL = "session_start";
const PLANNER = "You are bro, the planner";
const UNTRUSTED = [sessionStartHook("untrusted")];
const metaOf = (session: string, thread = session) => ({ sessionId: session, threadId: thread, "x-codex-turn-metadata": { thread_source: thread === session ? "user" : "subagent", model: "gpt-6-luna" } });

describe.skipIf(process.platform === "win32")("tmb mcp where Codex may not run tmb's hooks", () => {
  const processes = tmbProcesses("tmb-unrun-hooks-");
  const savedCodexHome = process.env.CODEX_HOME;
  let record: TestRecord;
  let bin: string;
  const clients: Client[] = [];

  beforeAll(() => {
    const home = path.join(processes.scratch, "codex-home");
    mkdirSync(home);
    process.env.CODEX_HOME = home;
    new CodexAdapter().parts.userWide.config.put([process.execPath, CLI]);
  });

  beforeEach(() => {
    bin = realpathSync(mkdtempSync(path.join(processes.scratch, "bin-")));
    record = openRecord();
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    record.close();
  });

  afterAll(() => {
    process.env.CODEX_HOME = savedCodexHome;
    processes.cleanup();
  });

  const envWith = (more: NodeJS.ProcessEnv = {}) => ({ ...processes.env, CODEX_HOME: path.join(processes.scratch, "codex-home"), PATH: `${bin}${path.delimiter}${processes.env.PATH}`, ...more }) as Record<string, string>;

  async function connect(env: Record<string, string>, command = process.execPath, args = [CLI]): Promise<Client> {
    const client = new Client({ name: "codex", version: "1" });
    clients.push(client);
    await client.connect(new StdioClientTransport({ command, args: [...args, "mcp", "--host", "codex", "--project", record.dir], env, stderr: "pipe" }));
    return client;
  }

  const lists = async (client: Client) => (await client.listTools()).tools.some(({ name }) => name === TOOL);
  const start = async (client: Client, _meta: Record<string, unknown>, args: Record<string, unknown> = {}) => {
    const { isError, content } = (await client.callTool({ name: TOOL, arguments: args, _meta })) as ToolResult;
    return { isError: isError === true, text: content[0]!.text };
  };

  test.each<[string, AppServer, string]>([
    ["untrusted", UNTRUSTED, 'choose "Trust all and continue"'],
    ["changed", [sessionStartHook("modified")], 'choose "Trust all and continue"'],
    ["disabled", [sessionStartHook("trusted", false)], "turn tmb's hooks on in `/hooks`"],
  ])("with the hook %s, names session_start, which gives the planner its prompt and state in the call's session", async (_, server, step) => {
    const { starts } = writeCodex(path.join(bin, "codex"), server);
    record.store.createIssue({ kind: "human" }, { title: "Waiting for a planner" });
    const client = await connect(envWith());
    const instructions = client.getInstructions()!;
    expect(instructions.length).toBeLessThanOrEqual(280);
    expect(instructions).toStartWith("You are bro, this project's planner (\"@bro\" is you), but Codex skipped tmb's hooks");
    expect(instructions).toContain(TOOL);
    expect(await lists(client)).toBe(true);

    const { isError, text } = await start(client, metaOf("thread-1"));
    expect(isError).toBe(false);
    const [first, ...rest] = text.split("\n\n");
    expect(first).toStartWith("Tell the user in your first answer: Codex is not running tmb's hooks");
    expect(first).toContain(`run \`codex\` in the project folder, ${step}, then start a new session; an app restart is not needed.`);
    expect(rest.join("\n\n")).toContain(PLANNER);
    expect(text).toContain("## Open work in the record");
    expect(record.store.sessionOf("codex", "thread-1")).toMatchObject({ role: "planner", endedAt: null });
    expect(starts().filter(runs)).toEqual([]);
  });

  test.each<[string, AppServer]>([
    ["trusted", [sessionStartHook("trusted")]],
    ["unknown, as codex fails", "fails"],
    ["unknown, as codex does not know hooks/list", "unknown-method"],
    ["unknown, as codex hangs", "hangs"],
  ])("with the hook %s, sends no instructions and lists no session_start", async (_, server) => {
    const { starts } = writeCodex(path.join(bin, "codex"), server);
    const from = Date.now();
    const client = await connect(envWith());
    // What the start takes beside the wait for codex, on a loaded machine.
    expect(Date.now() - from).toBeLessThan(HOOKS_LIST_TIMEOUT_MS + 10_000);
    expect(client.getInstructions()).toBeUndefined();
    expect(await lists(client)).toBe(false);
    await expect(start(client, metaOf("thread-1"))).rejects.toThrow(`Unknown tool: ${TOOL}`);
    expect(starts()).toHaveLength(1);
    expect(starts().filter(runs)).toEqual([]);
  });

  test("a session tmb started for a role, or on a local model, is not asked about and lists no session_start", async () => {
    const { starts } = writeCodex(path.join(bin, "codex"), UNTRUSTED);
    for (const env of [roleStartEnvironment({ line: "agent=designer", id: "start-1" }), localSessionEnvironment({ server: "http://127.0.0.1:9", model: "m" })]) {
      const client = await connect(envWith(env));
      expect(client.getInstructions()).toBeUndefined();
      expect(await lists(client)).toBe(false);
    }
    expect(starts()).toEqual([]);
  });

  test("a subagent, another role and a session that holds a run are told to go on with their own role", async () => {
    writeCodex(path.join(bin, "codex"), UNTRUSTED);
    const client = await connect(envWith());
    const task = appendOpenTask(record.store, record.dir, { kind: "agent", role: "planner", host: "codex" });
    handleEvent({ type: "planner-turn", projectDir: record.dir, host: "codex", hostSessionId: "claimed", folder: path.join(record.dir, ".tmb", "worktrees", "a"), prompt: `task_id=${task}` });
    expect(record.store.claimedRun(record.store.sessionOf("codex", "claimed")!.id)).toMatchObject({ role: "worker" });
    for (const [meta, args] of [[metaOf("claimed"), {}], [metaOf("thread-1", "thread-2"), {}], [metaOf("thread-1"), { role: "worker" }], [metaOf("thread-1"), { role: "reviewer" }]] as const) {
      const { isError, text } = await start(client, meta, args);
      expect(isError).toBe(true);
      expect(text).toContain("go on with your own role");
      expect(text).not.toContain(PLANNER);
    }
    expect(record.store.sessionOf("codex", "thread-1")).toBeNull();
    expect((await start(client, metaOf("thread-1"), { nonsense: 1 })).text).toContain("does not take nonsense");
  });

  test("a move to another build keeps the instructions' tool without asking codex again", async () => {
    const { starts } = writeCodex(path.join(bin, "codex"), UNTRUSTED);
    const installed = path.join(bin, "tmb");
    const engines = path.join(bin, "engines");
    installStandIn(installed, "1.0.0");
    const env = envWith({ TMB_STATE_DIR: path.join(bin, "state"), TMB_UPDATE_FILE: installed, TMB_RELEASES_URL: "http://127.0.0.1:9", TMB_RELEASES_API: "http://127.0.0.1:9", SESSION_ENGINES: engines, SESSION_LOOKS: path.join(bin, "looks"), SESSION_REAL_ENGINE: "1" });
    delete env.TMB_NO_UPDATE;
    const client = await connect(env, process.execPath, [SESSION_PROGRAM, "1.0.0"]);
    expect(await lists(client)).toBe(true);
    installStandIn(installed, "2.0.0");
    await client.callTool({ name: "issue_list", arguments: {} });
    await until("the installed build's engine started", () => readEngines(engines).length > 1);
    expect(await lists(client)).toBe(true);
    expect((await start(client, metaOf("thread-1"))).text).toContain(PLANNER);
    expect(starts()).toHaveLength(1);
  });
});
