// `tmb mcp --host codex` where Codex does not run tmb's hooks, as in the ChatGPT desktop app, which never asks the
// user to trust them: the server's instructions name session_start, which gives the planner what the hook would have
// (ADAPTERS.md "Where Codex does not run tmb's hooks"). Codex is a stand-in, and no model runs.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CodexAdapter } from "../../../src/adapters/codex/index.ts";
import { CODEX_POSTS_HOOK, type HookName, isTmbHookCommand } from "../../../src/adapters/codex/hooks-json.ts";
import { HOOKS_LIST_TIMEOUT_MS } from "../../../src/adapters/codex/hooks-trust.ts";
import { HookCommand } from "../../../src/cli/commands/hook.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { handleEvent, localSessionEnvironment, roleStartEnvironment } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { CLI, tmbProcesses, type ToolResult } from "../../lib/tmb-processes.ts";
import { appendOpenTask } from "../../lib/task-fixtures.ts";
import { type AppServer, type ListedHook, runs, sessionStartHook, tmbHooks, writeCodex } from "../../lib/app-server-fixtures.ts";
import { installStandIn, readEngines, SESSION_PROGRAM, until } from "../../unit/cli/updates/front-helpers.ts";

setDefaultTimeout(30_000);

const TOOL = "session_start";
const PLANNER = "You are bro, the planner";
const UNTRUSTED = [sessionStartHook("untrusted")];
const SKIPS = "Codex skips hooks of tmb's";
/** All of tmb's hooks as trusted, the one named `name` changed by `as`. */
const trustedBut = (name: HookName, as: Partial<ListedHook>): ListedHook[] => tmbHooks("trusted").map((hook) => (isTmbHookCommand(hook.command, name) ? { ...hook, ...as } : hook));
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
    expect(first).toContain(`run \`codex\` in the project folder, ${step}, then archive and restore each chat already open, or start a new one; an app restart is not needed.`);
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

  describe("at a start that Codex's own hook answers", () => {
    const savedPath = process.env.PATH;
    afterEach(() => void (process.env.PATH = savedPath));

    /** A tmb-dev installed on macOS, with which BoToB comes. */
    class WithBotob extends Runtime {
      override doctorEnvironment(cwd: string) {
        return { ...super.doctorEnvironment(cwd), installed: "/bin/tmb-dev", program: { name: "tmb-dev", channel: "dev" } } as ReturnType<Runtime["doctorEnvironment"]>;
      }
    }

    /** The start text of a new chat where Codex answers as `server`, and how often it was asked. */
    async function startText(server: AppServer, { env = {}, Kind = Runtime, platform = "darwin" }: { env?: NodeJS.ProcessEnv; Kind?: typeof Runtime; platform?: string } = {}) {
      const { starts } = writeCodex(path.join(bin, "codex"), server);
      process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
      new CodexAdapter().parts.userWide.register(record.dir, [process.execPath, CLI]);
      const [said, failed]: [string[], string[]] = [[], []];
      const into = (texts: string[]) => ({ write: (text: string) => texts.push(text) > 0, isTTY: false });
      const event = { session_id: "thread-1", hook_event_name: "SessionStart", source: "startup", cwd: record.dir, transcript_path: path.join(bin, "rollout.jsonl") };
      const ports = {
        env: envWith({ HOME: bin, ...env }), stdin: { isTTY: false }, stdout: into(said), stderr: into(failed), execPath: process.execPath, pid: process.pid, ppid: process.ppid, platform,
        cwd: () => record.dir, main: Bun.main, readStdin: async () => JSON.stringify(event), once: () => undefined, exit: () => undefined,
      } as unknown as ProcessPorts;
      expect(await new HookCommand(new Kind(ports), { spawn: () => 7 }).run(["session-start", "--host", "codex"])).toBe(0);
      expect(failed).toEqual([]);
      return { text: said.join(""), asked: starts().length };
    }
    const FIX = 'To fix it: run `codex` in the project folder, choose "Trust all and continue", then archive and restore each chat already open, or start a new one; an app restart is not needed. Only the user can trust them; never do it for them.';
    const lineOf = (events: string, missing: string) => `Tell the user once: ${SKIPS} that the user has not trusted as they are now, at ${events}. Until they are trusted, ${missing}. ${FIX}`;
    const POSTS = "BoToB group posts and the text of waiting BoToB messages do not reach the chat";
    const NOT_RUN = "tmb's hooks at those events do not run";
    const untrusted = { trustStatus: "untrusted" };

    test.each<[string, AppServer, Parameters<typeof startText>[1], string]>([
      ["the hook for group posts, where BoToB comes with tmb", trustedBut(CODEX_POSTS_HOOK, untrusted), { Kind: WithBotob }, lineOf("UserPromptSubmit", POSTS)],
      ["that hook on a system without BoToB", trustedBut(CODEX_POSTS_HOOK, untrusted), { Kind: WithBotob, platform: "linux" }, lineOf("UserPromptSubmit", NOT_RUN)],
      ["that hook with a tmb that brings no BoToB", trustedBut(CODEX_POSTS_HOOK, untrusted), {}, lineOf("UserPromptSubmit", NOT_RUN)],
      ["the other hook of the same event", trustedBut("user-prompt-submit", untrusted), { Kind: WithBotob }, lineOf("UserPromptSubmit", NOT_RUN)],
      ["a changed one", trustedBut("stop", { trustStatus: "modified" }), { Kind: WithBotob }, lineOf("Stop", NOT_RUN)],
    ])("has the planner tell of %s", async (_, server, options, line) => {
      const { text } = await startText(server, options);
      expect(text).toContain(PLANNER);
      expect(text.split(line)).toHaveLength(2);
      expect(text.split(SKIPS)).toHaveLength(2);
    });

    test.each<[string, AppServer]>([
      ["every hook is trusted", tmbHooks("trusted")],
      ["the user turned the hook for group posts off", trustedBut(CODEX_POSTS_HOOK, { enabled: false })],
      ["Codex fails", "fails"],
    ])("says nothing of it when %s", async (_, server) => {
      const { text, asked } = await startText(server, { Kind: WithBotob });
      expect(text).toContain(PLANNER);
      expect(text).not.toContain(SKIPS);
      expect(asked).toBe(1);
    });

    test("goes on without it when Codex hangs, before doctor's longer limit", async () => {
      const from = Date.now();
      const { text, asked } = await startText("hangs", { Kind: WithBotob });
      expect(Date.now() - from).toBeLessThan(HOOKS_LIST_TIMEOUT_MS);
      expect(text).toContain(PLANNER);
      expect(text).not.toContain(SKIPS);
      expect(asked).toBe(1);
    });

    test.each<[string, NodeJS.ProcessEnv]>([
      ["nobody can answer", { TMB_UNATTENDED: "1" }],
      ["tmb started for a role", roleStartEnvironment({ line: "agent=designer", id: "start-1" })],
    ])("asks nothing in a session that %s", async (_, env) => {
      const { text, asked } = await startText(tmbHooks("untrusted"), { Kind: WithBotob, env });
      expect(text).not.toContain(SKIPS);
      expect(asked).toBe(0);
    });

    test("says nothing of it where Codex is the project's reviewer", async () => {
      record.set("host_roles", { codex: "reviewer" });
      expect((await startText(tmbHooks("untrusted"), { Kind: WithBotob })).text).not.toContain(SKIPS);
    });
  });

  test.each<[string, AppServer]>([
    ["untrusted", tmbHooks("untrusted")],
    ["turned off while another one is untrusted", tmbHooks("trusted", { Stop: "untrusted" }).map((hook) => (isTmbHookCommand(hook.command, "session-start") ? { ...hook, enabled: false } : hook))],
  ])("session_start, with the start hook %s, tells only that the hooks do not run", async (_, server) => {
    const { starts } = writeCodex(path.join(bin, "codex"), server);
    new CodexAdapter().parts.userWide.register(record.dir, [process.execPath, CLI]);
    const { isError, text } = await start(await connect(envWith()), metaOf("thread-1"));
    expect(isError).toBe(false);
    expect(text).toContain("Codex is not running tmb's hooks");
    expect(text).toContain(PLANNER);
    expect(text).not.toContain(SKIPS);
    expect(starts()).toHaveLength(1);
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
