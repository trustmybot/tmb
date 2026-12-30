// The optional name in BoToB as a host's hooks and `tmb session list` show it, with a stand-in client on PATH: who is asked, once,
// what proves the name, and a request through the tool server (docs/architecture/COMMUNICATION.md, "An optional name in BoToB"). No real client runs here.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { openRecord, withRecordAt } from "../../lib/record.ts";
import { type StandInBtb, standInBtb } from "../../lib/stand-in-btb.ts";
import { executableIn } from "../../lib/stand-in-process.ts";
import { askToolServer } from "../../lib/tool-server.ts";

setDefaultTimeout(30_000);

type Host = "claude-code" | "codex";
type Env = Record<string, string | undefined>;

let scratch: string;
let btb: StandInBtb;
let project: string;

/** A project whose record holds the setting as given; none leaves it unset. */
function newProject(name: string, enabled?: boolean): string {
  const folder = path.join(scratch, name);
  mkdirSync(folder);
  const record = openRecord({ host_roles: { "claude-code": "planner", codex: "planner" }, sync: { enabled: false }, ...(enabled === undefined ? {} : { botob: { enabled } }) }, folder);
  record.close();
  return folder;
}

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-hook-")));
  btb = standInBtb(scratch);
  project = newProject("project", true);
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** The environment of a session with the stand-in client on PATH, and nothing of the session that runs these tests. */
function environment(over: Env): Env {
  const env: Env = { ...process.env, PATH: `${btb.bin}${path.delimiter}${process.env.PATH}`, ...over };
  // What the session or the role that runs these tests has set.
  for (const name of Object.keys(env)) if (/^(CLAUDE_CODE_(SESSION_ID|ENTRYPOINT)|CODEX_THREAD_ID|TMB_(UNATTENDED|START_\w+|LOCAL_\w+))$/.test(name) && !(name in over)) delete env[name];
  return env;
}

function tmb(args: string[], cwd: string, over: Env = {}, input = ""): Promise<string> {
  const env = environment(over);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"], timeout: 25_000 });
    let [out, err] = ["", ""];
    child.stdout.on("data", (data) => (out += data));
    child.stderr.on("data", (data) => (err += data));
    child.on("close", (code) => (code === 0 && err === "" ? resolve(out) : reject(new Error(`tmb ${args.join(" ")} exited ${code}: ${err}`))));
    child.stdin.end(input);
  });
}

const hook = (host: Host, name: string, input: Record<string, unknown>, env: Env = {}) => tmb(["hook", name, "--host", host], String(input.cwd), env, JSON.stringify(input));

/** A prompt in Claude Code's command line, unless `env` or `extra` says otherwise. */
const claudePrompt = (session: string, { env = {}, extra = {}, folder = project }: { env?: Env; extra?: object; folder?: string } = {}) =>
  hook("claude-code", "user-prompt-submit", { session_id: session, cwd: folder, hook_event_name: "UserPromptSubmit", prompt: "hi", ...extra }, { CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ID: session, ...env });
const claudeStart = (session: string, source: string) => hook("claude-code", "session-start", { session_id: session, cwd: project, hook_event_name: "SessionStart", source }, { CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ID: session });
const claudeEnd = (session: string, reason: string) => hook("claude-code", "session-end", { session_id: session, cwd: project, hook_event_name: "SessionEnd", reason });

/** A prompt in a Codex thread whose rollout opens with `meta`; none writes no rollout. */
function codexPrompt(session: string, meta: object | null, env: Env = {}): Promise<string> {
  const rollout = path.join(scratch, `rollout-${session}.jsonl`);
  if (meta !== null) writeFileSync(rollout, `${JSON.stringify({ timestamp: "2026-01-02T03:04:05.000Z", type: "session_meta", payload: { id: session, originator: "codex-tui", source: "cli", thread_source: "user", ...meta } })}\n`);
  return hook("codex", "user-prompt-submit", { session_id: session, turn_id: "t", transcript_path: rollout, cwd: project, hook_event_name: "UserPromptSubmit", model: "gpt-6-luna", prompt: "hi" }, { CODEX_THREAD_ID: session, ...env });
}

const addressOf = (session: string, host: Host = "claude-code", folder = project) => withRecordAt(folder, (store) => `tmb-${store.sessionOf(host, session)!.id.toLowerCase()}`);
/** The names an answer asks to join. */
const askedNames = (answer: string) => [...answer.matchAll(/btb join (tmb-\w+)/g)].map((match) => match[1]!);
const filesOf = (folder = project) => (existsSync(path.join(folder, ".tmb", "botob")) ? readdirSync(path.join(folder, ".tmb", "botob")) : []);
const list = async (folder = project) => JSON.parse(await tmb(["session", "list", "--json"], folder)) as { address: string; botob?: { state: string; proven_at?: string } }[];
const standings = async (folder = project) => (await list(folder)).map(({ botob }) => botob?.state).sort();

describe("with the setting off", () => {
  test.each([["absent", undefined], ["false", false]])("%s: no client call, no file, no text, and the list is as it was", async (name, enabled) => {
    const off = newProject(`off-${name}`, enabled);
    expect(await claudePrompt("chat", { folder: off })).toBe("");
    expect(btb.calls()).toEqual([]);
    expect(filesOf(off)).toEqual([]);
    expect(await list(off)).toEqual([{ address: "claude-code", shown_name: null, host: "claude-code", state: "at_work" }] as never);
    expect(await tmb(["session", "list"], off)).toBe("claude-code  claude-code  at work\n");
  });
});

describe("an eligible session", () => {
  test("is asked once in its own turn, and proven by the client's exit code for its own name alone", async () => {
    await claudeStart("chat", "startup");
    expect(await standings()).toEqual(["not_asked"]);
    const answer = await claudePrompt("chat");
    const name = addressOf("chat");
    expect(askedNames(answer)).toEqual([name]);
    expect(btb.calls()).toEqual(["chat --version"]);
    expect(await tmb(["session", "list"], project)).toContain("  BoToB: asked, not proven");

    btb.hold("chat", "tmb-another");
    expect(await claudePrompt("chat")).toBe("");
    expect(await standings()).toEqual(["asked"]);
    btb.hold("chat", name);
    expect(await claudePrompt("chat")).toBe("");
    expect(btb.calls().at(-1)).toBe(`chat history ${name}`);
    const [listed] = await list();
    expect(listed!.botob).toEqual({ state: "proven", proven_at: expect.any(String) });
    expect(await tmb(["session", "list"], project)).toContain(`  BoToB: proven ${listed!.botob!.proven_at}`);
    btb.forget();
    await claudePrompt("chat");
    expect(btb.calls()).toEqual([]);
  });

  test.each<[string, () => Promise<string>]>([
    ["Claude Code's desktop app", () => claudePrompt("chat", { env: { CLAUDE_CODE_ENTRYPOINT: "claude-desktop" } })],
    ["a Claude Code that names no session in the environment", () => claudePrompt("chat", { env: { CLAUDE_CODE_SESSION_ID: undefined } })],
    ["Codex's command line", () => codexPrompt("chat", {})],
    ["Codex's command line with source vscode", () => codexPrompt("chat", { source: "vscode" })],
    ["Codex's desktop app", () => codexPrompt("chat", { originator: "Codex Desktop", source: "vscode" })],
  ])("is one of %s", async (_surface, prompt) => {
    expect(askedNames(await prompt())).toHaveLength(1);
    expect(await prompt()).not.toContain("btb");
    expect(filesOf()).toHaveLength(1);
  });

  test("in Codex is checked as its own thread", async () => {
    const [name] = askedNames(await codexPrompt("thread", {}));
    btb.hold("thread", name!);
    await codexPrompt("thread", null);
    expect(btb.calls().at(-1)).toBe(`thread history ${name}`);
    expect(await standings()).toEqual(["proven"]);
  });

  test("in each of two projects gets a name of its own, though both show the same address", async () => {
    const other = newProject("other", true);
    const names = [...askedNames(await claudePrompt("chat")), ...askedNames(await claudePrompt("chat", { folder: other }))];
    expect(names).toEqual([addressOf("chat"), addressOf("chat", "claude-code", other)]);
    expect(new Set(names).size).toBe(2);
    expect((await list()).map(({ address }) => address)).toEqual((await list(other)).map(({ address }) => address));
    btb.hold("chat", names[0]!);
    await claudePrompt("chat");
    await claudePrompt("chat", { folder: other });
    expect([await standings(), await standings(other)]).toEqual([["proven"], ["asked"]]);
  });

  test("is asked by one of several hooks at once", async () => {
    await claudeStart("chat", "startup");
    const answers = await Promise.all(Array.from({ length: 5 }, () => claudePrompt("chat")));
    expect(answers.flatMap(askedNames)).toEqual([addressOf("chat")]);
    expect(filesOf()).toHaveLength(1);
  });

  test("keeps its name through a resume, and a fork and a clear are new sessions asked for names of their own", async () => {
    const [name] = askedNames(await claudePrompt("chat"));
    await claudeEnd("chat", "other");
    await claudeStart("chat", "resume");
    expect(askedNames(await claudePrompt("chat"))).toEqual([]);
    expect(addressOf("chat")).toBe(name!);

    await claudeStart("forked", "resume");
    const forked = askedNames(await claudePrompt("forked"));
    await claudeEnd("chat", "clear");
    await claudeStart("cleared", "clear");
    const cleared = askedNames(await claudePrompt("cleared"));
    expect([...forked, ...cleared]).toEqual([addressOf("forked"), addressOf("cleared")]);
    expect(new Set([name, ...forked, ...cleared]).size).toBe(3);
  });
});

describe("a name that is not proven", () => {
  test("a refused command, or a name another session holds, stays asked: five checks, no second ask, no join of tmb's own", async () => {
    const [name] = askedNames(await claudePrompt("chat"));
    btb.hold("someone-else", name!);
    btb.forget();
    for (let turn = 0; turn < 7; turn++) expect(await claudePrompt("chat")).toBe("");
    expect(btb.calls().filter((call) => !call.endsWith("--version"))).toEqual(Array.from({ length: 5 }, () => `chat history ${name}`));
    expect(await standings()).toEqual(["asked"]);
  });

  test("a client that is missing or of another version is not asked for, until a checked one is there", async () => {
    expect(await claudePrompt("chat", { env: { PATH: "/usr/bin:/bin" } })).toBe("");
    btb.version("0.2.0");
    expect(await claudePrompt("chat")).toBe("");
    expect(filesOf()).toEqual([]);
    expect(await standings()).toEqual(["not_asked"]);
    btb.version("0.1.0");
    expect(askedNames(await claudePrompt("chat"))).toHaveLength(1);
  });

  test("a client that hangs holds the hook for its limit alone, and proves nothing", async () => {
    const timed = async () => {
      const started = Date.now();
      expect(await claudePrompt("chat")).toBe("");
      expect(Date.now() - started).toBeLessThan(12_000);
    };
    btb.hang("--version");
    await timed();
    expect(filesOf()).toEqual([]);
    btb.hang(null);
    const [name] = askedNames(await claudePrompt("chat"));
    btb.hold("chat", name!);
    btb.hang("history");
    await timed();
    expect(await standings()).toEqual(["asked"]);
  });
});

describe("a request through the tool server", () => {
  /** Two proven sessions, `from` on `host` and `to` on Claude Code; returns the names they hold. */
  async function twoProven(host: Host): Promise<{ from: string; to: string }> {
    const prompt = { from: () => (host === "codex" ? codexPrompt("from", {}) : claudePrompt("from")), to: () => claudePrompt("to") };
    const names = { from: "", to: "" };
    for (const session of ["to", "from"] as const) {
      [names[session]] = askedNames(await prompt[session]()) as [string];
      btb.hold(session, names[session]);
      await prompt[session]();
    }
    expect(await standings()).toEqual(["proven", "proven"]);
    btb.forget();
    return names;
  }

  async function ask(host: Host, to: string) {
    const program = executableIn(path.join(scratch, "bin"), "tmb", `#!/bin/sh\nexec '${process.execPath}' '${CLI_ENTRY}' "$@"\n`);
    const env = environment(host === "codex" ? {} : { CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ID: "from" });
    const id = withRecordAt(project, (store) => store.sessionOf("claude-code", to)!.id);
    const meta = host === "codex" ? { sessionId: "from" } : undefined;
    const [answer] = await askToolServer(program, project, env, [{ name: "session_message", args: { action: "request", text: "Run the export tests", to: id } }], { host, ...(meta === undefined ? {} : { meta }) });
    expect(answer).toMatchObject({ ok: true });
    return answer!.json as { id: string; botob?: string };
  }
  const deliver = () => writeFileSync(path.join(project, ".tmb", "config.toml"), readFileSync(path.join(project, ".tmb", "config.toml"), "utf8").replace("# deliver_requests = false", "deliver_requests = true"));

  test.each<Host>(["claude-code", "codex"])("goes out once as the signal from a %s session, and the recipient is told of it at its next turn", async (host) => {
    const { from, to } = await twoProven(host);
    deliver();
    const { id, botob } = await ask(host, "to");
    expect(botob).toBe("accepted");
    expect(btb.calls()).toEqual(["from --version", `from history ${from}`, `from send ${to}`].map((call) => (host === "codex" ? call.replace("from --version", "- --version") : call)));
    expect(btb.sent()).toEqual([expect.stringContaining("tmb has a request for you.")]);
    expect(btb.sent()[0]).not.toContain("export");
    expect(await claudePrompt("to")).toContain(id);
  });

  test("runs no client while deliver_requests is not set", async () => {
    await twoProven("claude-code");
    expect(await ask("claude-code", "to")).not.toHaveProperty("botob");
    expect(btb.calls()).toEqual([]);
  });
});

describe("is never asked", () => {
  test.each<[string, { env?: Env; extra?: object }]>([
    ["Claude Code headless, sdk-cli", { env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } }],
    ["Claude Code headless, sdk-ts", { env: { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" } }],
    ["Claude Code on an unknown surface", { env: { CLAUDE_CODE_ENTRYPOINT: "new-surface" } }],
    ["Claude Code that names no surface", { env: { CLAUDE_CODE_ENTRYPOINT: undefined } }],
    ["a run no one can answer", { env: { TMB_UNATTENDED: "1" } }],
    ["a session variable that names another session", { env: { CLAUDE_CODE_SESSION_ID: "other" } }],
    ["a role start for another session", { env: { TMB_START_LINE: "task_id=01ARZ3NDEKTSV4RRFFQ69G5FAV", TMB_START_ID: "start-1" } }],
    ["part of a role start", { env: { TMB_START_ID: "start-1" } }],
    ["a local planner session", { env: { TMB_LOCAL_SERVER: "http://127.0.0.1:1" } }],
    ["a worker", { extra: { agent_type: "worker" } }],
    ["a reviewer", { extra: { agent_type: "reviewer" } }],
    ["a created role", { extra: { agent_type: "tester" } }],
    ["an agent the user named", { extra: { agent_type: "my-agent" } }],
    ["a subagent's prompt", { extra: { agent_id: "a1", agent_type: "worker" } }],
  ])("%s", async (_kind, given) => {
    withRecordAt(project, (store) => store.createRole({ kind: "human" }, { name: "tester", purpose: "Tests.", prompt: "You test." }));
    expect(await claudePrompt("chat", given)).not.toContain("btb");
    expect({ calls: btb.calls(), files: filesOf() }).toEqual({ calls: [], files: [] });
  });

  test.each<[string, { meta: object | null; env?: Env }]>([
    ["exec", { meta: { originator: "codex_exec", source: "exec" } }],
    ["desktop exec", { meta: { originator: "Codex Desktop", source: "exec" } }],
    ["desktop with the command line's source", { meta: { originator: "Codex Desktop", source: "cli" } }],
    ["review", { meta: { source: { subagent: "review" }, thread_source: "subagent" } }],
    ["child", { meta: { parent_thread_id: "p" } }],
    ["unknown client's", { meta: { originator: "new-client" } }],
    ["thread source unknown", { meta: { thread_source: undefined } }],
    ["rollout-less", { meta: null }],
    ["mismatched", { meta: {}, env: { CODEX_THREAD_ID: "other" } }],
  ])("a Codex thread: %s", async (_kind, { meta, env }) => {
    expect(await codexPrompt("thread", meta, env)).not.toContain("btb");
    expect({ calls: btb.calls(), files: filesOf() }).toEqual({ calls: [], files: [] });
  });

  test.each<[string, (env: Env) => Promise<string>, string]>([
    ["Claude Code session with Codex's", (env) => claudePrompt("chat", { env }), "CODEX_THREAD_ID"],
    ["Codex session with Claude Code's", (env) => codexPrompt("chat", {}, env), "CLAUDE_CODE_SESSION_ID"],
  ])("a %s session variable set too; and once asked without it, it is not checked with it", async (_kind, prompt, variable) => {
    expect(await prompt({ [variable]: "outer" })).not.toContain("btb");
    expect({ calls: btb.calls(), files: filesOf() }).toEqual({ calls: [], files: [] });

    const [name] = askedNames(await prompt({}));
    btb.hold("chat", name!);
    btb.forget();
    expect(await prompt({ [variable]: "outer" })).not.toContain("btb");
    expect(btb.calls()).toEqual([]);
    expect(await standings()).toEqual(["asked"]);
    await prompt({});
    expect(await standings()).toEqual(["proven"]);
  });
});
