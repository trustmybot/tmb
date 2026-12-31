// `tmb hook` binds the session listener to the host adapter's hooks (ADAPTERS.md "The session
// listener follows the host's session"): the adapter's start hooks start it, its renew hooks renew it
// only from an open session, its stop hooks stop it once no other session of the project is open, and
// an adapter without the part never runs one. Every process is a stand-in: no real gh, no detached process.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import type { HookRun, HostAdapter } from "../../../src/adapters/host-adapter.ts";
import { followSession, HookCommand, type ListenerSeams } from "../../../src/cli/commands/hook.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import type { Store, SyncRow } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { wireCodexInProject } from "../../lib/real-host.ts";
import { existingRecord, openRecord, roleStartEnvironment, syncRowOf } from "../../lib/record.ts";
import { useParentClimb } from "../../lib/test-flag.ts";
import { gateDecisionsOf } from "../../lib/record-rows.ts";

setDefaultTimeout(30_000);

const REMOTE = "github.com/trustmybot/tmb";
const HOST = "claude-code";
/** The syncer's row of the session listener, and the claim it names a listener process by. */
const LISTENER_ROW = "listener";
const listenerId = (pid: number) => `${pid}@${hostname()}`;
const T0 = new Date("2026-12-06T10:00:00.000Z");
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
let project: string;

beforeEach(() => {
  // The host's own variable would name the project this test runs in, not the one under test.
  delete process.env.CLAUDE_PROJECT_DIR;
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-hook-listener-")));
  git(project, "init", "-q");
  git(project, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git");
  openRecord({}, project).close();
});

afterEach(() => {
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
  rmSync(project, { recursive: true, force: true });
});

function withStore<T>(work: (store: Store) => T): T {
  const opened = existingRecord(project);
  try {
    return work(opened.store);
  } finally {
    opened.close();
  }
}

const listenerRow = (): SyncRow | undefined => withStore((store) => syncRowOf(store, REMOTE, LISTENER_ROW));
function putListenerRow(fields: Partial<SyncRow>): void {
  const opened = existingRecord(project);
  opened.putSyncRow(REMOTE, LISTENER_ROW, fields);
  opened.close();
}
/** A listener of the running build, alive and with a minute of its lease left. */
const putLiveRow = (): void => putListenerRow({ tag: `${new Runtime(process as unknown as ProcessPorts).version} ${listenerId(4000)}`, claimedBy: listenerId(4000), claimUntil: new Date(T0.getTime() + 60_000).toISOString() });
const openSession = (hostSessionId: string, host = HOST): string => withStore((store) => store.openSession({ host, hostSessionId, role: "planner" }));
const endSession = (hostSessionId: string): boolean => withStore((store) => store.endSession(HOST, hostSessionId));

/** The process stand-ins: each spawn, kill and liveness question recorded, the clock fixed. */
function standIns(fields: { alive?: boolean; spawnThrows?: boolean } = {}) {
  const spawned: (readonly string[])[] = [];
  const killed: number[] = [];
  let pid = 4242;
  const seams: ListenerSeams = {
    now: () => T0,
    alive: () => fields.alive ?? true,
    commandOf: () => "/opt/bun /opt/tmb/src/cli/index.ts sync listen",
    kill: (target) => {
      killed.push(target);
    },
    spawn: (command) => {
      // What follows a session start is hook-sync.test.ts's.
      if (command.at(-1) === "after-session-start") return 7;
      if (fields.spawnThrows === true) throw new Error("spawn exploded");
      spawned.push(command);
      return pid++;
    },
  };
  return { seams, spawned, killed };
}

/** Runs `tmb hook <event>` in this process, for Claude Code unless `hostArgs` name another host; returns its exit code, stdout and stderr. */
async function hook(event: string, input: Record<string, unknown>, seams: ListenerSeams, env: Record<string, string | undefined> = { TMB_HANDED_OVER: undefined }, hostArgs: readonly string[] = []) {
  let out = "";
  let err = "";
  const ports = {
    env: { ...process.env, ...env },
    stdin: { isTTY: false },
    stdout: { write: (text: string) => ((out += text), true), isTTY: false },
    stderr: { write: (text: string) => ((err += text), true), isTTY: false },
    execPath: "/opt/bun",
    pid: process.pid,
    ppid: process.ppid,
    platform: process.platform,
    cwd: () => project,
    main: "/opt/tmb/src/cli/index.ts",
    readStdin: async () => JSON.stringify({ cwd: project, ...input }),
    once: () => undefined,
    exit: () => undefined,
  } as unknown as ProcessPorts;
  const code = await new HookCommand(new Runtime(ports), seams).run([...hostArgs, event]);
  return { code, out, err };
}

describe("Claude Code's hooks drive the listener", () => {
  test("a session start starts the listener with the hooks' own tmb command", async () => {
    const fake = standIns();
    const { code } = await hook("session-start", { hook_event_name: "SessionStart", source: "startup", session_id: "s1" }, fake.seams);
    expect(code).toBe(0);
    expect(fake.spawned).toEqual([["/opt/bun", "/opt/tmb/src/cli/index.ts", "sync", "listen"]]);
    expect(listenerRow()).toMatchObject({ claimedBy: listenerId(4242), claimUntil: new Date(T0.getTime() + 30 * 60_000).toISOString() });
  });

  test("a renew hook from an open session moves the lease of a live listener", async () => {
    openSession("s1");
    putLiveRow();
    const fake = standIns();
    await hook("pre-tool-use", { hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Read" }, fake.seams);
    expect(fake.spawned).toHaveLength(0);
    expect(listenerRow()!.claimUntil).toBe(new Date(T0.getTime() + 30 * 60_000).toISOString());
  });

  test("a renew hook from an open session restarts a listener that has gone", async () => {
    openSession("s1");
    putListenerRow({ claimedBy: listenerId(4000), claimUntil: new Date(T0.getTime() - 1).toISOString() });
    const fake = standIns();
    await hook("user-prompt-submit", { hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: "go on" }, fake.seams);
    expect(fake.spawned).toHaveLength(1);
    expect(listenerRow()!.claimedBy).toBe(listenerId(4242));
  });

  test("a subagent's stop from an open session starts a listener when none ran", async () => {
    openSession("s1");
    const fake = standIns();
    await hook("subagent-stop", { hook_event_name: "SubagentStop", session_id: "s1" }, fake.seams);
    expect(fake.spawned).toHaveLength(1);
  });

  test("a renew hook other than a prompt from a session the record holds as ended does nothing", async () => {
    openSession("s1");
    endSession("s1");
    putListenerRow({ claimedBy: listenerId(4000), claimUntil: new Date(T0.getTime() - 1).toISOString() });
    const fake = standIns();
    await hook("pre-tool-use", { hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Read" }, fake.seams);
    expect(fake.spawned).toHaveLength(0);
    expect(listenerRow()!.claimUntil).toBe(new Date(T0.getTime() - 1).toISOString());
  });

  test("a prompt of a session the record holds as ended opens it again and starts the listener", async () => {
    openSession("s1");
    endSession("s1");
    putListenerRow({ claimedBy: listenerId(4000), claimUntil: new Date(T0.getTime() - 1).toISOString() });
    const fake = standIns();
    await hook("user-prompt-submit", { hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: "go on" }, fake.seams);
    expect(withStore((store) => store.sessionOf(HOST, "s1")!.endedAt)).toBeNull();
    expect(fake.spawned).toHaveLength(1);
    expect(listenerRow()!.claimedBy).toBe(listenerId(4242));
  });

  test("a renew hook that names no session does nothing", async () => {
    const fake = standIns();
    await hook("user-prompt-submit", { hook_event_name: "UserPromptSubmit", prompt: "go on" }, fake.seams);
    expect(fake.spawned).toHaveLength(0);
    expect(listenerRow()).toBeUndefined();
  });

  test("a renew after the listener's stream failed starts nothing; a session start tries again", async () => {
    openSession("s1");
    putListenerRow({ claimedBy: null, claimUntil: null, lastError: "https://github.com/trustmybot/tmb/pull/2: gh is not installed" });
    const fake = standIns();
    await hook("pre-tool-use", { hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Read" }, fake.seams);
    expect(fake.spawned).toHaveLength(0);
    await hook("session-start", { hook_event_name: "SessionStart", source: "startup", session_id: "s2" }, fake.seams);
    expect(fake.spawned).toHaveLength(1);
  });

  test("a session's end stops the listener when no other session of the project is open", async () => {
    openSession("s1");
    putLiveRow();
    const fake = standIns();
    await hook("session-end", { hook_event_name: "SessionEnd", session_id: "s1", reason: "exit" }, fake.seams);
    expect(withStore((store) => store.sessionOf(HOST, "s1")!.endedAt)).not.toBeNull();
    expect(fake.killed).toEqual([4000]);
    expect(listenerRow()).toMatchObject({ claimedBy: null, claimUntil: null });
  });

  test("a session's end leaves the listener running while another session of the project is open", async () => {
    openSession("s1");
    openSession("s2");
    putLiveRow();
    const fake = standIns();
    await hook("session-end", { hook_event_name: "SessionEnd", session_id: "s1", reason: "exit" }, fake.seams);
    expect(fake.killed).toHaveLength(0);
    expect(listenerRow()!.claimedBy).toBe(listenerId(4000));
  });

  test("a session's end stops it once the other session has ended too", async () => {
    openSession("s1");
    openSession("s2");
    endSession("s2");
    putLiveRow();
    const fake = standIns();
    await hook("session-end", { hook_event_name: "SessionEnd", session_id: "s1", reason: "exit" }, fake.seams);
    expect(fake.killed).toEqual([4000]);
  });

  test("a hook the adapter names for no action leaves the listener alone", async () => {
    openSession("s1");
    const fake = standIns();
    await hook("post-tool-use-failure", { hook_event_name: "PostToolUseFailure", session_id: "s1", tool_name: "Agent" }, fake.seams);
    expect(fake.spawned).toHaveLength(0);
    expect(listenerRow()).toBeUndefined();
  });

  test("a failing listener control never fails the hook or changes its answer", async () => {
    const throwing: ListenerSeams = {
      now: () => {
        throw new Error("clock broke");
      },
      spawn: () => {
        throw new Error("spawn exploded");
      },
      alive: () => {
        throw new Error("ps broke");
      },
      kill: () => {
        throw new Error("kill broke");
      },
    };
    const started = await hook("session-start", { hook_event_name: "SessionStart", source: "startup", session_id: "s1" }, throwing);
    expect(started.code).toBe(0);
    expect(JSON.parse(started.out).hookSpecificOutput.hookEventName).toBe("SessionStart");
    putLiveRow();
    expect((await hook("pre-tool-use", { hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Read" }, throwing)).code).toBe(0);
    expect((await hook("session-end", { hook_event_name: "SessionEnd", session_id: "s1", reason: "exit" }, throwing)).code).toBe(0);
  });
});

/** A host adapter stand-in: answers every hook with nothing, names this project and session, and has the given listener part. */
function stubAdapter(sessionListener?: HostAdapter["sessionListener"], overrides: Partial<HostAdapter> = {}): HostAdapter {
  return {
    id: "stub-host",
    name: "Stub",
    command: "stub",
    restartHost: "restart it",
    reloadTools: "A new session",
    limits: { canDenyToolCall: false, modelPerRole: false, namesAgentOnToolCall: false, events: [] },
    detect: () => ({ installed: true }),
    setup: () => [],
    remove: () => [],
    roleCommand: (role, startLine) => ({ argv: ["stub", role.name, startLine] }),
    runReader: () => { throw new Error("this host runs no role in this test"); },
    answerHook: (_event: string, _stdin: string, _run: HookRun) => "",
    sessionProject: () => project,
    sessionId: () => "stub-session",
    ...(sessionListener === undefined ? {} : { sessionListener }),
    ...overrides,
  };
}

describe("a pinned session's hook spawns the listener with its own build (trustmybot/tmb#159)", () => {
  // Under hand-over the hook runs in the kept build; the installed file is newer and would upgrade the record under the pinned sessions.
  const handedOver = { TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: "/usr/local/bin/tmb" };

  test("a session start under hand-over spawns the running build's command, not the installed file", async () => {
    const fake = standIns();
    await hook("session-start", { hook_event_name: "SessionStart", source: "startup", session_id: "s1" }, fake.seams, handedOver);
    expect(fake.spawned).toEqual([["/opt/bun", "/opt/tmb/src/cli/index.ts", "sync", "listen"]]);
    expect(listenerRow()!.claimedBy).toBe(listenerId(4242));
  });

  test("a renew under hand-over that restarts a gone listener spawns the running build's command", async () => {
    openSession("s1");
    putListenerRow({ claimedBy: listenerId(4000), claimUntil: new Date(T0.getTime() - 1).toISOString() });
    const fake = standIns();
    await hook("pre-tool-use", { hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Read" }, fake.seams, handedOver);
    expect(fake.spawned).toEqual([["/opt/bun", "/opt/tmb/src/cli/index.ts", "sync", "listen"]]);
  });

  test("a renew stops a live listener an older build started and spawns the running build's, once", async () => {
    openSession("s1");
    putListenerRow({ claimedBy: listenerId(4000), claimUntil: new Date(T0.getTime() + 60_000).toISOString() });
    const fake = standIns();
    for (let call = 0; call < 2; call++) await hook("pre-tool-use", { hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Read" }, fake.seams, handedOver);
    expect(fake.spawned).toEqual([["/opt/bun", "/opt/tmb/src/cli/index.ts", "sync", "listen"]]);
    expect(fake.killed).toEqual([4000]);
    expect(listenerRow()).toMatchObject({ claimedBy: listenerId(4242), claimUntil: new Date(T0.getTime() + 30 * 60_000).toISOString() });
  });
});

describe("the adapter alone names the listener's hooks", () => {
  test("an adapter with no sessionListener never starts, renews or stops a listener, whatever the event", () => {
    withStore((store) => store.openSession({ host: "stub-host", hostSessionId: "stub-session", role: "planner" }));
    putListenerRow({ claimedBy: listenerId(4000), claimUntil: new Date(T0.getTime() - 1).toISOString() });
    const fake = standIns({ alive: true });
    for (const event of ["session-start", "user-prompt-submit", "pre-tool-use", "subagent-stop", "session-end", "start", "renew", "stop"]) {
      followSession(stubAdapter(), event, "{}", ["/bin/tmb"], fake.seams);
    }
    expect(fake.spawned).toHaveLength(0);
    expect(fake.killed).toHaveLength(0);
    expect(listenerRow()).toMatchObject({ claimedBy: listenerId(4000), claimUntil: new Date(T0.getTime() - 1).toISOString() });
  });

  test("the hook names and the lease come from the adapter, whatever they are", () => {
    withStore((store) => store.openSession({ host: "stub-host", hostSessionId: "stub-session", role: "planner" }));
    const listener = { start: ["begin"], renew: ["poke"], stop: ["finish"], leaseMs: 5_000 };
    const fake = standIns();
    followSession(stubAdapter(listener), "session-start", "{}", ["/bin/tmb"], fake.seams);
    expect(fake.spawned).toHaveLength(0);
    followSession(stubAdapter(listener), "begin", "{}", ["/bin/tmb"], fake.seams);
    expect(fake.spawned).toEqual([["/bin/tmb", "sync", "listen"]]);
    expect(listenerRow()!.claimUntil).toBe(new Date(T0.getTime() + 5_000).toISOString());
  });

  test("a failing adapter read never throws out of the hook's listener step", () => {
    const listener = { start: ["begin"], renew: ["poke"], stop: ["finish"], leaseMs: 5_000 };
    const broken = stubAdapter(listener, {
      sessionProject: () => {
        throw new Error("unreadable input");
      },
    });
    const fake = standIns();
    expect(() => followSession(broken, "begin", "{}", ["/bin/tmb"], fake.seams)).not.toThrow();
    expect(fake.spawned).toHaveLength(0);
  });
});

describe("the hook all projects share (--shared)", () => {
  test("says nothing and records nothing where the project's own files wire tmb's hooks; the project's own hook answers", async () => {
    wireCodexInProject(project, ["/opt/tmb/bin/tmb"]);
    const input = { session_id: "c1", transcript_path: "/none/rollout.jsonl", hook_event_name: "SessionStart", source: "startup", model: "gpt-6-luna", permission_mode: "default" };
    const fake = standIns();
    expect(await hook("session-start", input, fake.seams, undefined, ["--host", "codex", "--shared"])).toEqual({ code: 0, out: "", err: "" });
    expect(fake.spawned).toHaveLength(0);
    expect(withStore((store) => store.sessionOf("codex", "c1"))).toBeNull();
    expect((await hook("session-start", input, fake.seams, undefined, ["--host", "codex"])).out).not.toBe("");
  });

  test("answers and records the session where the project's own files wire none", async () => {
    const input = { session_id: "c1", transcript_path: "/none/rollout.jsonl", hook_event_name: "SessionStart", source: "startup", model: "gpt-6-luna", permission_mode: "default" };
    const { code, out, err } = await hook("session-start", input, standIns().seams, undefined, ["--host", "codex", "--shared"]);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toContain("bro");
    expect(withStore((store) => store.sessionOf("codex", "c1"))).not.toBeNull();
  });

  test("a worker's spawn in a project not moved yet is judged once and opens one run, though both hooks run", async () => {
    wireCodexInProject(project, ["/opt/tmb/bin/tmb"]);
    const worktree = path.join(project, ".tmb", "worktrees", "a");
    mkdirSync(worktree, { recursive: true });
    const planner = { kind: "agent", role: "planner", host: "codex" } as const;
    const task = withStore((store) => store.appendTask(planner, { issueId: store.createIssue(planner, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree }));
    const input = { session_id: "c1", turn_id: "t1", transcript_path: "/none/rollout.jsonl", hook_event_name: "PreToolUse", model: "gpt-6-luna", permission_mode: "default", tool_name: "collaborationspawn_agent", tool_use_id: "u1", tool_input: { agent_type: "worker", task_name: "task", message: "gAAAAA" } };
    for (const hostArgs of [["--host", "codex", "--shared"], ["--host", "codex"]]) {
      expect(await hook("pre-tool-use", input, standIns().seams, undefined, hostArgs)).toEqual({ code: 0, out: "", err: "" });
    }
    expect(withStore((store) => store.openRuns("worker").map((run) => run.taskId))).toEqual([task]);
    expect(withStore((store) => gateDecisionsOf(store).filter((decision) => decision.event.includes("before-agent-start")))).toHaveLength(1);
  });
});

describe("the hook all projects share, for a role tmb started on Codex in a worktree with no .codex folder of its own", () => {
  useParentClimb();
  const SHARED = ["--host", "codex", "--shared"];
  const planner = { kind: "agent", role: "planner", host: "codex" } as const;
  let worktree: string;
  let started: Record<string, string> = {};

  beforeEach(() => {
    worktree = path.join(project, ".tmb", "worktrees", "a");
    git(project, "commit", "-q", "--allow-empty", "-m", "first");
    git(project, "worktree", "add", "-q", "--detach", worktree);
    wireCodexInProject(project, ["/opt/tmb/bin/tmb"]);
    const task = withStore((store) => store.appendTask(planner, { issueId: store.createIssue(planner, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree }));
    started = roleStartEnvironment({ line: `task_id=${task}`, id: "start-1" }, project);
    Object.assign(process.env, started);
  });
  afterEach(() => {
    for (const name of Object.keys(started)) delete process.env[name];
  });

  const startOf = (session: string) => ({ session_id: session, cwd: worktree, transcript_path: "/none/rollout.jsonl", hook_event_name: "SessionStart", source: "startup", model: "gpt-6-luna", permission_mode: "default" });
  const SILENT = { code: 0, out: "", err: "" };

  test("stays silent in the session tmb started, before and after its own hook claims the run, and answers a plain Codex started inside it", async () => {
    const fake = standIns();
    expect(await hook("session-start", startOf("owner"), fake.seams, undefined, SHARED)).toEqual(SILENT);
    expect(withStore((store) => store.sessionOf("codex", "owner"))).toBeNull();

    expect((await hook("session-start", startOf("owner"), fake.seams, undefined, ["--host", "codex"])).out).toContain("You are a worker");
    expect(withStore((store) => store.runOfStart("start-1")?.sessionId)).toBe(withStore((store) => store.sessionOf("codex", "owner")!.id));
    expect(await hook("session-start", startOf("owner"), fake.seams, undefined, SHARED)).toEqual(SILENT);

    // The inner Codex inherits the variables without the override, so it reads no hooks of the project folder.
    const inner = await hook("session-start", startOf("inner"), fake.seams, undefined, SHARED);
    expect({ code: inner.code, err: inner.err }).toEqual({ code: 0, err: "" });
    expect(inner.out).not.toBe("");
    expect(withStore((store) => store.sessionOf("codex", "inner"))).not.toBeNull();
    expect(withStore((store) => store.runOfStart("start-1")?.sessionId)).toBe(withStore((store) => store.sessionOf("codex", "owner")!.id));
  });

  test("with no start variables answers in that worktree, as before", async () => {
    for (const name of Object.keys(started)) delete process.env[name];
    const plain = await hook("session-start", startOf("plain"), standIns().seams, undefined, SHARED);
    expect({ code: plain.code, err: plain.err }).toEqual({ code: 0, err: "" });
    expect(plain.out).not.toBe("");
    expect(withStore((store) => store.sessionOf("codex", "plain"))).not.toBeNull();
  });
});

describe("Codex's hooks drive the listener and answer in Codex's terms", () => {
  const CODEX = ["--host", "codex"];
  const codexInput = (event: string, fields: Record<string, unknown>) => ({ session_id: "c1", transcript_path: "/none/rollout.jsonl", hook_event_name: event, model: "gpt-6-luna", permission_mode: "default", ...fields });

  test("a session start starts the listener and prints the session start text as plain text", async () => {
    const fake = standIns();
    const { code, out } = await hook("session-start", codexInput("SessionStart", { source: "startup" }), fake.seams, undefined, CODEX);
    expect(code).toBe(0);
    expect(out.trimStart().startsWith("{")).toBe(false);
    expect(out).toContain("bro");
    expect(fake.spawned).toEqual([["/opt/bun", "/opt/tmb/src/cli/index.ts", "sync", "listen"]]);
    expect(listenerRow()!.claimUntil).toBe(new Date(T0.getTime() + 30 * 60_000).toISOString());
  });

  test("a tool call and a prompt from an open session renew the lease; the session's end stops the listener", async () => {
    openSession("c1", "codex");
    putLiveRow();
    const fake = standIns();
    const call = await hook("pre-tool-use", codexInput("PreToolUse", { turn_id: "t1", tool_name: "shell", tool_input: { command: ["ls"] }, tool_use_id: "u1" }), fake.seams, undefined, CODEX);
    expect(call).toEqual({ code: 0, out: "", err: "" });
    expect(listenerRow()!.claimUntil).toBe(new Date(T0.getTime() + 30 * 60_000).toISOString());
    putLiveRow();
    await hook("user-prompt-submit", codexInput("UserPromptSubmit", { turn_id: "t2", prompt: "go on" }), fake.seams, undefined, CODEX);
    expect(listenerRow()!.claimUntil).toBe(new Date(T0.getTime() + 30 * 60_000).toISOString());

    await hook("session-end", { session_id: "c1", transcript_path: "/none/rollout.jsonl", hook_event_name: "SessionEnd", permission_mode: "default", reason: "other" }, fake.seams, undefined, CODEX);
    expect(fake.killed).toEqual([4000]);
  });

  test("a tmb tool call the engine denies ends with exit code 2 and the reason on stderr", async () => {
    const record = existingRecord(project);
    const dbFile = record.path;
    record.close();
    for (const suffix of ["-wal", "-shm"]) rmSync(dbFile + suffix, { force: true });
    writeFileSync(dbFile, "this is not a database, only text long enough to look like a header");
    const input = codexInput("PreToolUse", { turn_id: "t1", tool_name: "mcp__tmb__task_close", tool_input: { id: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }, tool_use_id: "u1" });
    const { code, out, err } = await hook("pre-tool-use", input, standIns().seams, undefined, CODEX);
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(err).toContain("cannot read the project's record");
  });
});
