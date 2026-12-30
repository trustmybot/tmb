// The installed BoToB client against simulated Claude Code and Codex sessions: which of them it lets join, what proves the
// name, and that a signal of tmb's arrives. Every folder it uses is temporary, so no chat of the user's and no name of theirs is touched. Run it outside a sandbox that hides processes.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { botobClient } from "../../../src/cli/program/index.ts";
import { BOTOB_SIGNAL } from "../../../src/engine/session/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

setDefaultTimeout(30_000);

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-btb-")));
const env: Record<string, string> = {
  PATH: process.env.PATH!,
  HOME: path.join(root, "home"),
  BTB_HOME: path.join(root, "btb"),
  CLAUDE_CONFIG_DIR: path.join(root, "claude"),
  CODEX_HOME: path.join(root, "codex"),
  BTB_WAIT_PERCENT: "20",
  TMPDIR: tmpdir(),
};
for (const dir of ["home", "btb", "claude/sessions", "claude/projects/p", "codex/sessions/2026/01/02", "app"]) mkdirSync(path.join(root, dir), { recursive: true });
const installed = process.platform === "darwin" && botobClient(env, "CLAUDE_CODE_SESSION_ID").ready();

const HOST_SCRIPT = path.join(root, "host.ts");
const CODEX_PROGRAM = path.join(root, "app", "codex");

type Ended = { code: number; out: string; err: string };
type Asked = { args: readonly string[]; variable: string; id: string };
const hosts: Host[] = [];

/** A host's process: the client, and tmb's own check, run as its children, as in a real session. */
class Host {
  readonly process: ChildProcess;
  readonly started = new Date();
  private readonly waiting: ((answer: any) => void)[] = [];
  private buffer = "";

  constructor(
    program: string,
    private readonly variable: string,
    readonly id: string,
  ) {
    this.process = spawn(program, [HOST_SCRIPT], { env, stdio: ["pipe", "pipe", "inherit"] });
    this.process.stdout!.on("data", (data) => {
      this.buffer += data;
      for (let end = this.buffer.indexOf("\n"); end >= 0; end = this.buffer.indexOf("\n")) {
        this.waiting.shift()?.(JSON.parse(this.buffer.slice(0, end)));
        this.buffer = this.buffer.slice(end + 1);
      }
    });
    hosts.push(this);
  }

  private ask<T>(args: readonly string[]): Promise<T> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      this.process.stdin!.write(`${JSON.stringify({ args, variable: this.variable, id: this.id } satisfies Asked)}\n`);
    });
  }

  btb(...args: string[]): Promise<Ended> {
    return this.ask(args);
  }

  /** What tmb's own client module says in this session. */
  holds(name: string): Promise<boolean> {
    return this.ask(["holds", name]);
  }

  /** tmb's own send, from a process of its own below this session's, as a host's tool server is. */
  send(name: string, text: string): Promise<string> {
    return this.ask(["send", name, text]);
  }

  /** Whether the name is proven before the time is up; the client reads the session's record some time after it is written. */
  async proven(name: string, limitMs: number): Promise<boolean> {
    for (const end = Date.now() + limitMs; ; await Bun.sleep(150)) {
      if (await this.holds(name)) return true;
      if (Date.now() >= end) return false;
    }
  }
}

/** A process start as Claude Code notes it, such as `Tue Dec 29 2026` with its time between, in UTC. */
function processStart(date: Date): string {
  const [day, dayOfMonth, month, year, time] = date.toUTCString().replace(",", "").split(" ") as [string, string, string, string, string];
  return `${day} ${month} ${Number(dayOfMonth)} ${time} ${year}`;
}

let calls = 0;

const sockets: Server[] = [];

/** A session of Claude Code; with `inbox`, one that takes messages of other sessions, each kept there and written down as Claude Code does. */
async function claude(entrypoint: string, inbox?: string[]) {
  const id = crypto.randomUUID();
  const host = new Host(process.execPath, "CLAUDE_CODE_SESSION_ID", id);
  await Bun.sleep(150);
  const messagingSocketPath = path.join(root, `${host.process.pid}.sock`);
  const receiving = inbox === undefined ? {} : { messagingSocketPath, peerProtocol: 1 };
  const register = (start: Date) =>
    writeFileSync(path.join(root, "claude", "sessions", `${host.process.pid}.json`), JSON.stringify({ sessionId: id, pid: host.process.pid, procStart: processStart(start), entrypoint, version: "2.1.358", status: inbox === undefined ? "busy" : "idle", ...receiving }));
  register(host.started);
  const file = path.join(root, "claude", "projects", "p", `${id}.jsonl`);
  writeFileSync(file, "");
  // The start is noted in whole seconds, so the next one is tried too.
  if (/has ended/.test((await host.btb("status")).err)) register(new Date(host.started.getTime() + 1000));
  const row = (fields: object) => appendFileSync(file, `${JSON.stringify({ sessionId: id, timestamp: new Date().toISOString(), isSidechain: false, ...fields })}\n`);
  if (inbox !== undefined) {
    const server = createServer((socket) => {
      let text = "";
      socket.on("data", (data) => {
        text += data;
        if (!text.endsWith("\n")) return;
        const { message, msg_id } = JSON.parse(text) as { message: { content: string }; msg_id: string };
        text = "";
        inbox.push(message.content);
        row({ type: "user", origin: { kind: "peer", msg_id, body: message.content.split("\n").slice(1, -1).join("\n") }, message: { role: "user", content: message.content } });
      });
    });
    sockets.push(server.listen(messagingSocketPath));
  }
  return {
    host,
    call(tool: string, isSidechain = false): string {
      const call = `t${calls++}`;
      row({ type: "assistant", isSidechain, message: { role: "assistant", content: [{ type: "tool_use", id: call, name: tool, input: {} }] } });
      return call;
    },
    result: (call: string, out: string, isSidechain = false) =>
      row({ type: "user", isSidechain, message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: out }] }, toolUseResult: { stdout: out, stderr: "", interrupted: false } }),
    hook: (out: string) => row({ type: "attachment", attachment: { type: "hook_additional_context", content: [out] } }),
  };
}

function codex(meta: object) {
  const id = crypto.randomUUID();
  const host = new Host(CODEX_PROGRAM, "CODEX_THREAD_ID", id);
  const file = path.join(root, "codex", "sessions", "2026", "01", "02", `rollout-2026-01-02T03-04-05-${id}.jsonl`);
  const write = (type: string, payload: object) => appendFileSync(file, `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`);
  const item = (fields: object) => write("event_msg", { type: "item_completed", thread_id: id, turn_id: "a", item: fields });
  write("session_meta", { id, originator: "codex-tui", source: "vscode", thread_source: "user", cli_version: "0.180.0", ...meta });
  return {
    host,
    command: (out: string, source = "unified_exec_startup") => item({ type: "CommandExecution", source, aggregated_output: out }),
    mcp: (out: string) => item({ type: "McpToolCall", result: out }),
  };
}

/** Joins, which must work, and returns what the client printed. */
async function joined(host: Host, name: string): Promise<string> {
  const { code, out, err } = await host.btb("join", name);
  expect({ code, err: code === 0 ? "" : err }).toEqual({ code: 0, err: "" });
  return out;
}

beforeAll(() => {
  if (!installed) return;
  copyFileSync(process.execPath, CODEX_PROGRAM);
  writeFileSync(
    HOST_SCRIPT,
    `import { spawnSync } from "node:child_process";
import { botobClient } from ${JSON.stringify(path.join(REPO_ROOT, "src", "cli", "program", "botob-client.ts"))};
for await (const line of console) {
  const { args, variable, id } = JSON.parse(line);
  if (args[0] === "holds") {
    console.log(JSON.stringify(botobClient(process.env, variable).holds(args[1], id)));
    continue;
  }
  if (args[0] === "send") {
    const sender = 'import { botobClient } from ' + JSON.stringify(${JSON.stringify(path.join(REPO_ROOT, "src", "cli", "program", "botob-client.ts"))}) + '; const [variable, id, name, text] = process.argv.slice(-4); console.log(botobClient(process.env, variable).send(name, id, text));';
    const { stdout } = spawnSync(process.execPath, ["-e", sender, "--", variable, id, args[1], args[2]], { encoding: "utf8" });
    console.log(JSON.stringify(stdout.trim()));
    continue;
  }
  const { status, stdout, stderr } = spawnSync(${JSON.stringify(Bun.which("btb"))}, args, { encoding: "utf8", env: { ...process.env, [variable]: id } });
  console.log(JSON.stringify({ code: status, out: stdout, err: stderr }));
}`,
  );
});

afterAll(async () => {
  for (const socket of sockets) socket.close();
  for (const host of hosts) host.process.kill();
  await Bun.sleep(hosts.length === 0 ? 0 : 500);
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!installed)("the installed BoToB client", () => {
  test.each(["cli", "claude-desktop"])("Claude Code's %s: the shell result of the join proves the name, for that session and that name alone", async (entrypoint) => {
    const name = `p-${entrypoint}`;
    const session = await claude(entrypoint);
    expect(await session.host.holds(name)).toBe(false);
    const call = session.call("Bash");
    const out = await joined(session.host, name);
    expect(await session.host.holds(name)).toBe(false);
    session.result(call, out);
    expect(await session.host.proven(name, 6_000)).toBe(true);
    expect(await session.host.holds("other")).toBe(false);
    expect((await session.host.btb("join", name)).code).toBe(0);
    expect(await session.host.holds(name)).toBe(true);

    const later = await claude(entrypoint);
    expect((await later.host.btb("join", name)).code).not.toBe(0);
    expect(await later.host.holds(name)).toBe(false);
    expect(await session.host.holds(name)).toBe(true);
  });

  test("Claude Code: what the join printed proves nothing in a hook's text, an MCP result or a subagent's shell result", async () => {
    const hook = await claude("cli");
    hook.hook(await joined(hook.host, "n-hook"));
    const mcp = await claude("cli");
    mcp.result(mcp.call("mcp__tmb__x"), await joined(mcp.host, "n-mcp"));
    const side = await claude("cli");
    side.result(side.call("Bash", true), await joined(side.host, "n-side"), true);
    expect(await Promise.all([hook.host.proven("n-hook", 3_000), mcp.host.proven("n-mcp", 3_000), side.host.proven("n-side", 3_000)])).toEqual([false, false, false]);
  });

  test("a signal sent from two processes below the sender's session is accepted and arrives once, with nothing of a request", async () => {
    const inbox: string[] = [];
    const [from, to] = [await claude("cli"), await claude("cli", inbox)];
    for (const [session, name] of [[from, "s-from"], [to, "s-to"]] as const) {
      session.result(session.call("Bash"), await joined(session.host, name));
      expect(await session.host.proven(name, 6_000)).toBe(true);
    }
    expect(await from.host.send("s-to", BOTOB_SIGNAL)).toBe("accepted");
    for (const end = Date.now() + 10_000; inbox.length === 0 && Date.now() < end; ) await Bun.sleep(100);
    await Bun.sleep(3_000);
    expect(inbox).toHaveLength(1);
    // The client marks each line of the sender's text; the rest is its own notice.
    expect(inbox[0]!.split("\n").filter((line) => line.startsWith("| "))).toEqual([`| ${BOTOB_SIGNAL}`]);
  });

  test.each(["sdk-cli", "sdk-ts"])("Claude Code's headless %s is refused", async (entrypoint) => {
    expect((await (await claude(entrypoint)).host.btb("join", "x")).code).not.toBe(0);
  });

  test.each([
    ["codex-cli", {}],
    ["codex-cli-source-cli", { source: "cli" }],
    ["codex-desktop", { originator: "Codex Desktop" }],
  ])("Codex, %s: the agent's own command proves the name", async (name, meta) => {
    const session = codex(meta);
    const out = await joined(session.host, name);
    expect(await session.host.holds(name)).toBe(false);
    session.command(out);
    expect(await session.host.proven(name, 6_000)).toBe(true);
  });

  test("Codex: what the join printed proves nothing in an MCP result or a command the user typed", async () => {
    const mcp = codex({});
    mcp.mcp(await joined(mcp.host, "c-mcp"));
    const typed = codex({});
    typed.command(await joined(typed.host, "c-user"), "user_shell");
    expect(await Promise.all([mcp.host.proven("c-mcp", 3_000), typed.host.proven("c-user", 3_000)])).toEqual([false, false]);
  });

  test.each([
    ["subagent", { source: { subagent: "review" }, thread_source: "subagent", parent_thread_id: "p" }],
    ["exec", { source: "exec", originator: "codex_exec" }],
    ["desktop exec", { source: "exec", originator: "Codex Desktop" }],
  ])("Codex's %s thread is refused", async (_kind, meta) => {
    expect((await codex(meta).host.btb("join", "y")).code).not.toBe(0);
  });
});
