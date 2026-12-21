// An update applies at once; a running session pins its project to the build it started with
// (trustmybot/tmb#159). These cover the updater's own bookkeeping; the update scenario test
// covers the whole story with real builds.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { CommandLine } from "../../../src/cli/dispatch/command-line.ts";
import { HandOver, pinnedVersionLine } from "../../../src/cli/dispatch/hand-over.ts";
import type { CommandTable } from "../../../src/cli/dispatch/registry.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { pinLines } from "../../../src/cli/updates/pin-hold.ts";
import { Updater } from "../../../src/cli/updates/updater.ts";
import { type Actor, openProjectStore, projectDbPath, SCHEMA_VERSION, version, versionLine } from "../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let scratch: string;
let alive: ReturnType<typeof spawn> | undefined;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-pin-")));
});

afterEach(() => {
  alive?.kill();
  alive = undefined;
  rmSync(scratch, { recursive: true, force: true });
});

function updater(version: string, schema?: number): Updater {
  const target = path.join(scratch, "bin", "tmb-dev");
  mkdirSync(path.dirname(target), { recursive: true });
  // With a schema, the installed file answers the record-schema probe as a real build does.
  writeFileSync(target, schema === undefined ? `build ${version}` : `#!/bin/sh\necho ${schema}\n`);
  if (schema !== undefined) chmodSync(target, 0o755);
  return new Updater({ version, target, stateDir: path.join(scratch, "state"), releasesUrl: "http://127.0.0.1:9", releasesApi: "http://127.0.0.1:9", enabled: true });
}

/** A process that stays alive, standing in for a session's tool server. */
function liveProcess(): number {
  alive = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  return alive.pid!;
}

const HUMAN: Actor = { kind: "human" };

/** The host session "busy", which the live sessions of these tests run as and whose worker run `openTask` leaves open. */
const BUSY = { hostSession: { host: "claude-code", hostSessionId: "busy" } };

/** Opens a task in the project's record, making the record, with a run of the host session "busy" on it; returns a function that closes the task. */
function openTask(project: string): () => void {
  mkdirSync(project, { recursive: true });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  const issueId = opened.store.createIssue(HUMAN, { title: "Work in progress" });
  const taskId = opened.store.appendTask(HUMAN, { issueId, title: "A task in the middle", state: "in_progress" });
  const session = opened.store.openSession({ host: "claude-code", hostSessionId: "busy", role: "worker" });
  opened.store.appendRun({ kind: "agent", role: "worker", host: "claude-code", session }, { role: "worker", taskId });
  opened.store.close();
  return () => {
    const again = openProjectStore(project, { create: false });
    if (!again.ok) throw again.error;
    again.store.updateTask(HUMAN, taskId, { state: "done", move: { cause: "folded", causeRef: null } });
    again.store.close();
  };
}

describe("a running session pins its project (trustmybot/tmb#159)", () => {
  test("a session on another build pins its project; a session on this build, or one that ended, does not", async () => {
    const project = path.join(scratch, "a");
    openTask(project);
    const old = updater("0.1.0-dev.1");
    const pid = liveProcess();
    old.startSession(project, pid, BUSY);
    expect(old.pinOf(project)).toBeNull();
    const installed = updater("0.1.0-dev.2");
    expect(installed.pinOf(project)).toBe("0.1.0-dev.1");
    expect(installed.pinOf(path.join(scratch, "b"))).toBeNull();
    // Once the session moves to the installed build, the project is free.
    installed.updateSession(pid, { build: "0.1.0-dev.2" });
    expect(installed.pinOf(project)).toBeNull();
    // A session that ended without saying so pins nothing.
    installed.updateSession(pid, { build: "0.1.0-dev.1" });
    const exited = new Promise((resolve) => alive!.once("exit", resolve));
    alive!.kill("SIGKILL");
    await exited;
    expect(installed.pinOf(project)).toBeNull();
  });

  test("once one session of a project is on the installed build, the others no longer pin it", () => {
    const project = path.join(scratch, "a");
    openTask(project);
    const old = updater("0.1.0-dev.1");
    const lagging = liveProcess();
    old.startSession(project, lagging);
    old.startSession(project, process.ppid, BUSY);
    const installed = updater("0.1.0-dev.2");
    expect(installed.pinOf(project)).toBe("0.1.0-dev.1");
    installed.updateSession(process.ppid, { build: "0.1.0-dev.2" });
    expect(installed.pinOf(project)).toBeNull();
  });

  test("a kept build lives under the program's own name, by version, and says whether a session uses it", () => {
    const installed = updater("0.1.0-dev.2");
    const kept = installed.keptFile("0.1.0-dev.1");
    expect(path.basename(kept).replace(/\.exe$/, "")).toBe("tmb-dev");
    expect(path.basename(path.dirname(kept))).toBe("0.1.0-dev.1");
    mkdirSync(path.dirname(kept), { recursive: true });
    writeFileSync(kept, "old build");
    expect(installed.keptBuilds().map(({ version, dir, bytes, usedBy }) => ({ version, dir, bytes, used: usedBy.length }))).toEqual([{ version: "0.1.0-dev.1", dir: path.dirname(kept), bytes: 9, used: 0 }]);
    installed.startSession(path.join(scratch, "a"), liveProcess(), { build: "0.1.0-dev.1" });
    expect(installed.keptBuilds()[0]!.usedBy.length).toBe(1);
  });

  test("tmb update names each session still on an old build, and why", () => {
    const installed = updater("0.1.0-dev.2");
    const pid = liveProcess();
    installed.startSession(path.join(scratch, "a"), pid, { build: "0.1.0-dev.1", ...BUSY });
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(["it moves at its next tool call; no run of its own holds it there, so commands typed there already run 0.1.0-dev.2"]);
    const close = openTask(path.join(scratch, "a"));
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(["it waits: one of its own tasks has a live run"]);
    close();
    installed.updateSession(pid, { moveError: "no answer to initialize within 30s" });
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(["it could not move: no answer to initialize within 30s"]);
    expect(installed.waiting("0.1.0-dev.1")).toEqual([]);
  });

  test("tmb update shows the reason a session recorded for waiting, before any guess, and a move error before that", () => {
    const installed = updater("0.1.0-dev.2");
    const pid = liveProcess();
    installed.startSession(path.join(scratch, "a"), pid, { build: "0.1.0-dev.1" });
    installed.updateSession(pid, { waitReason: "a call of its own is still running" });
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(["a call of its own is still running"]);
    installed.updateSession(pid, { moveError: "no answer to initialize within 30s" });
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(["it could not move: no answer to initialize within 30s"]);
  });
});

const HOST = "claude-code";

/** An agent acting in the session the host names `hostSessionId`, opening it in the record. */
function agentIn(project: string, hostSessionId: string): Actor {
  mkdirSync(project, { recursive: true });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    const session = opened.store.openSession({ host: HOST, hostSessionId, role: "planner" });
    return { kind: "agent", role: "planner", host: HOST, session };
  } finally {
    opened.store.close();
  }
}

/** Opens a task in progress that `maker` started; with `live`, a worker run of `maker`'s session with no end on it too. Returns its id. */
function taskOf(project: string, maker: Actor, title: string, live = false): string {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    const issueId = opened.store.createIssue(maker, { title });
    const taskId = opened.store.appendTask(maker, { issueId, title, state: "in_progress" });
    if (live) opened.store.appendRun(maker, { role: "worker", taskId });
    return taskId;
  } finally {
    opened.store.close();
  }
}

/** A session of `project` running as the host session `hostSessionId`, on `build`, with its own process. */
function sessionOf(project: string, hostSessionId: string, build: string): number {
  const pid = liveProcess();
  updater(build).startSession(project, pid, { hostSession: { host: HOST, hostSessionId } });
  return pid;
}

// trustmybot/tmb#827: a project stayed on an old build after every session was quit, because a task
// left in progress pinned it. Only a live run holds a build: a run with no end whose session's
// process still runs (1_INSTALL.md, "A running session keeps its build").
describe("only a live run pins a project (trustmybot/tmb#827)", () => {
  test.skipIf(process.platform === "win32")("a task in progress with no run, or only a run of a session that is gone, does not pin", () => {
    const project = path.join(scratch, "a");
    agentIn(project, "idle");
    taskOf(project, agentIn(project, "norun"), "Never run");
    taskOf(project, agentIn(project, "gone"), "Left by a quit session", true);
    sessionOf(project, "idle", "0.1.0-dev.1");
    const installed = updater("0.1.0-dev.2", SCHEMA_VERSION - 1);
    expect(installed.pinOf(project)).toBeNull();
    expect(installed.holdOf(project)).toBeNull();
  });

  test.skipIf(process.platform === "win32")("after every session quit, a new session starts on the installed build, tasks open or not", () => {
    const project = path.join(scratch, "a");
    taskOf(project, agentIn(project, "quit"), "Left in progress", true);
    // The quit session's lease is gone with its process; the session started after it has no run.
    sessionOf(project, "fresh", "0.1.0-dev.1");
    expect(updater("0.1.0-dev.2", SCHEMA_VERSION - 1).pinOf(project)).toBeNull();
  });

  test.skipIf(process.platform === "win32")("the session's own live run pins, and so does a schema the installed build does not share", () => {
    const project = path.join(scratch, "a");
    taskOf(project, agentIn(project, "busy"), "Work under way", true);
    sessionOf(project, "busy", "0.1.0-dev.1");
    expect(updater("0.1.0-dev.2", SCHEMA_VERSION).pinOf(project)).toBe("0.1.0-dev.1");
  });

  test.skipIf(process.platform === "win32")("another live session's run blocks a session's move only while the installed build's record schema differs from the record's", () => {
    const project = path.join(scratch, "a");
    agentIn(project, "idle");
    taskOf(project, agentIn(project, "other"), "Work of another session", true);
    sessionOf(project, "idle", "0.1.0-dev.1");
    sessionOf(project, "other", "0.1.0-dev.0");
    const idleReason = (installed: Updater) => installed.waiting("0.1.0-dev.2").find((entry) => entry.lease.build === "0.1.0-dev.1")!.reason;
    expect(idleReason(updater("0.1.0-dev.2", SCHEMA_VERSION))).toBe("it moves at its next tool call; no run of its own holds it there, so commands typed there already run 0.1.0-dev.2");
    expect(idleReason(updater("0.1.0-dev.2", SCHEMA_VERSION - 1))).toBe(`it waits: another session's task has a live run, and the installed build's record schema ${SCHEMA_VERSION - 1} differs from the record's ${SCHEMA_VERSION}`);
    // The session with the live run holds the project; the one waiting on it is not named a holder.
    const hold = updater("0.1.0-dev.2", SCHEMA_VERSION - 1).holdOf(project)!;
    expect(hold.sessions.map((entry) => entry.lease.build)).toEqual(["0.1.0-dev.0"]);
  });

  test("a session that names no host session owns the unended runs no known live session owns, so it pins", () => {
    const project = path.join(scratch, "a");
    taskOf(project, agentIn(project, "gone"), "Left in progress", true);
    updater("0.1.0-dev.1").startSession(project, liveProcess());
    expect(updater("0.1.0-dev.2", SCHEMA_VERSION).pinOf(project)).toBe("0.1.0-dev.1");
  });

  test("a lease whose process has ended pins nothing, even with its own run open", async () => {
    const project = path.join(scratch, "a");
    taskOf(project, agentIn(project, "busy"), "Work under way", true);
    const pid = sessionOf(project, "busy", "0.1.0-dev.1");
    const installed = updater("0.1.0-dev.2");
    expect(installed.pinOf(project)).toBe("0.1.0-dev.1");
    const exited = new Promise((resolve) => alive!.once("exit", resolve));
    alive!.kill("SIGKILL");
    await exited;
    expect(pid).toBeGreaterThan(0);
    expect(installed.pinOf(project)).toBeNull();
    expect(installed.holdOf(project)).toBeNull();
  });

  test.skipIf(process.platform === "win32")("what holds a pinned project: the session with a live run of its own and its tasks, never a dormant one", () => {
    const project = path.join(scratch, "a");
    const id = taskOf(project, agentIn(project, "busy"), "Work under way", true);
    taskOf(project, agentIn(project, "gone"), "Left by a quit session", true);
    taskOf(project, agentIn(project, "norun"), "Never run");
    const pid = sessionOf(project, "busy", "0.1.0-dev.1");
    sessionOf(project, "idle", "0.1.0-dev.1");
    updater("0.1.0-dev.1").updateSession(pid, { title: "Fix login" });
    const hold = updater("0.1.0-dev.2", SCHEMA_VERSION - 1).holdOf(project)!;
    expect(hold.build).toBe("0.1.0-dev.1");
    expect(hold.sessions.map((entry) => ({ pid: entry.lease.pid, reason: entry.reason }))).toEqual([{ pid, reason: "one of its own tasks has a live run" }]);
    expect(hold.tasks).toEqual([{ id, title: "Work under way" }]);
    const lines = pinLines(hold).join("\n");
    expect(lines).toContain(`"Fix login"`);
    expect(lines).toContain(`process ${pid} still runs`);
    expect(lines).toContain(`"Work under way" (${id})`);
    expect(lines).not.toContain("Left by a quit session");
    expect(lines).toMatch(/end or restart that session/);
    expect(lines).toMatch(/close or abandon/);
  });
});

describe("a project with no live run is not pinned", () => {
  test("lagging sessions pin their project only while a live run is open there", () => {
    const project = path.join(scratch, "a");
    const close = openTask(project);
    updater("0.1.0-dev.1").startSession(project, liveProcess(), BUSY);
    const installed = updater("0.1.0-dev.2");
    expect(installed.pinOf(project)).toBe("0.1.0-dev.1");
    close();
    expect(installed.pinOf(project)).toBeNull();
  });

  test("a project with no record is not pinned", () => {
    const project = path.join(scratch, "a");
    updater("0.1.0-dev.1").startSession(project, liveProcess());
    expect(updater("0.1.0-dev.2").pinOf(project)).toBeNull();
  });

  test("a record that cannot say keeps the pin: one that is not a database, or one a newer tmb made", () => {
    const project = path.join(scratch, "a");
    const close = openTask(project);
    close();
    updater("0.1.0-dev.1").startSession(project, liveProcess(), BUSY);
    const installed = updater("0.1.0-dev.2");
    expect(installed.pinOf(project)).toBeNull();
    const db = new Database(projectDbPath(project));
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    expect(installed.pinOf(project)).toBe("0.1.0-dev.1");
    for (const suffix of ["", "-wal", "-shm"]) rmSync(projectDbPath(project) + suffix, { force: true });
    writeFileSync(projectDbPath(project), "not a database");
    expect(installed.pinOf(project)).toBe("0.1.0-dev.1");
  });

  test("asking never makes or upgrades a record", () => {
    const project = path.join(scratch, "a");
    openTask(project);
    const db = new Database(projectDbPath(project));
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`);
    db.close();
    updater("0.1.0-dev.1").startSession(project, liveProcess(), BUSY);
    const installed = updater("0.1.0-dev.2");
    expect(installed.pinOf(project)).toBe("0.1.0-dev.1");
    const after = new Database(projectDbPath(project), { readonly: true });
    expect((after.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION - 1);
    after.close();
    const bare = path.join(scratch, "b");
    updater("0.1.0-dev.1").startSession(bare, process.ppid);
    expect(installed.pinOf(bare)).toBeNull();
    expect(existsSync(path.dirname(projectDbPath(bare)))).toBe(false);
  });
});

// A session whose tool server names no host session id (Codex's) cannot be matched to its runs
// (move-rule.ts): while one lives, an unended run matching no live session is its own.
describe("a live session with no host session id (trustmybot/tmb#827)", () => {
  test("it keeps its build and pins the project while an unended run is open; with no live lease the same run pins nothing", () => {
    const project = path.join(scratch, "a");
    const close = openTask(project);
    const installed = updater("0.1.0-dev.2");
    expect(installed.pinOf(project)).toBeNull();
    const pid = liveProcess();
    updater("0.1.0-dev.1").startSession(project, pid);
    expect(installed.pinOf(project)).toBe("0.1.0-dev.1");
    expect(installed.holdOf(project)?.tasks).toEqual([expect.objectContaining({ title: "A task in the middle" })]);
    close();
    expect(installed.pinOf(project)).toBeNull();
  });

  test("with only known live sessions, an unmatched unended run holds nothing", () => {
    const project = path.join(scratch, "a");
    openTask(project);
    updater("0.1.0-dev.1").startSession(project, liveProcess(), { hostSession: { host: "claude-code", hostSessionId: "other" } });
    expect(updater("0.1.0-dev.2").pinOf(project)).toBeNull();
  });

  test("a known session's own live run still pins", () => {
    const project = path.join(scratch, "a");
    openTask(project);
    updater("0.1.0-dev.1").startSession(project, liveProcess(), BUSY);
    expect(updater("0.1.0-dev.2").pinOf(project)).toBe("0.1.0-dev.1");
  });

  test("an unreadable lease list makes the host-file refresh wait", () => {
    const runtime = new Runtime({ env: { TMB_STATE_DIR: path.join(scratch, "state") }, stdout: { write: () => true, isTTY: false }, stderr: { write: () => true, isTTY: false }, cwd: () => scratch } as unknown as ProcessPorts);
    runtime.updater = () => {
      throw new Error("lease list unreadable");
    };
    expect((runtime as unknown as { liveLeases(project: string): { leasesUnreadable: boolean } }).liveLeases(scratch).leasesUnreadable).toBe(true);
  });
});

describe("tmb --version in a project", () => {
  /** Runs `tmb --version` as the installed build in `project`, with a kept build standing in for the old one; what it printed itself. */
  async function versionOutput(project: string): Promise<string> {
    const stateDir = path.join(scratch, "state");
    const target = path.join(scratch, "bin", "tmb-dev");
    const env = { TMB_UPDATE_FILE: target, TMB_STATE_DIR: stateDir, PATH: process.env.PATH };
    let printed = "";
    const stream = { write: (text: string) => ((printed += text), true), isTTY: false };
    const ports = { env, stdout: stream, stderr: stream, cwd: () => project, main: "/src/main.ts", pid: process.pid, ppid: process.ppid, platform: process.platform, execPath: process.execPath } as unknown as ProcessPorts;
    const runtime = new Runtime(ports);
    const kept = runtime.updater().keptFile("0.1.0-dev.1");
    mkdirSync(path.dirname(kept), { recursive: true });
    writeFileSync(kept, "#!/bin/sh\nexit 0\n");
    chmodSync(kept, 0o755);
    const table = { get: () => undefined, help: {} } as unknown as CommandTable;
    expect(await new CommandLine(runtime, table).run(["--version"])).toBe(0);
    return printed;
  }

  test.skipIf(process.platform === "win32")("pinned, it names the installed build and why the project waits; not pinned, it prints its own line alone", async () => {
    const project = path.join(scratch, "a");
    const close = openTask(project);
    updater("0.1.0-dev.1").startSession(project, liveProcess(), BUSY);
    // The kept build prints its own line; the installed one adds the reason below it, then what holds the project and how to free it.
    const printed = await versionOutput(project);
    expect(printed).toStartWith(`tmb-dev ${version} is installed; this project stays on 0.1.0-dev.1 while a session there has a live run, and its sessions move at their next tool call once the run ends.\n`);
    expect(printed).toContain("Held by the session in");
    expect(printed).toContain('"A task in the middle"');
    expect(printed).toContain("To free the project: end or restart that session, or close or abandon the task named above.");
    close();
    expect(await versionOutput(project)).toBe(`${versionLine({ name: "tmb-dev", channel: "dev" })}\n`);
  });

  test("the added line names both builds", () => {
    expect(pinnedVersionLine("tmb", "1.2.0", "1.1.0")).toBe("tmb 1.2.0 is installed; this project stays on 1.1.0 while a session there has a live run, and its sessions move at their next tool call once the run ends.");
  });
});

describe("tmb dashboard in a pinned project (trustmybot/tmb#827)", () => {
  /** A HandOver of the installed build, whose installed file answers the record-schema probe with `schema`, and what it printed; the kept build 0.1.0-dev.1 prints its own marker. */
  function dashboardHandOver(schema: number): { handOver: HandOver; printed: () => string } {
    const target = path.join(scratch, "bin", "tmb-dev");
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `#!/bin/sh\necho ${schema}\n`);
    chmodSync(target, 0o755);
    const env = { TMB_UPDATE_FILE: target, TMB_STATE_DIR: path.join(scratch, "state"), PATH: process.env.PATH };
    let out = "";
    const stream = { write: (text: string) => ((out += text), true), isTTY: false };
    const ports = { env, stdout: stream, stderr: stream, cwd: () => path.join(scratch, "a"), main: "/src/main.ts", pid: process.pid, ppid: process.ppid, platform: process.platform, execPath: process.execPath } as unknown as ProcessPorts;
    const runtime = new Runtime(ports);
    const kept = runtime.updater().keptFile("0.1.0-dev.1");
    mkdirSync(path.dirname(kept), { recursive: true });
    writeFileSync(kept, "#!/bin/sh\nexit 7\n");
    chmodSync(kept, 0o755);
    return { handOver: new HandOver(runtime), printed: () => out };
  }

  test.skipIf(process.platform === "win32")("it runs the installed build when its record schema equals the record's, as another command does not", () => {
    const project = path.join(scratch, "a");
    openTask(project);
    updater("0.1.0-dev.1").startSession(project, liveProcess(), BUSY);
    const { handOver, printed } = dashboardHandOver(SCHEMA_VERSION);
    expect(handOver.run("dashboard", undefined, [])).toBeNull();
    expect(printed()).toBe("");
    expect(handOver.run("status", undefined, [])?.status).toBe(7);
  });

  test.skipIf(process.platform === "win32")("it stays on the kept build when the schemas differ, and its first line names that build and why", () => {
    const project = path.join(scratch, "a");
    openTask(project);
    updater("0.1.0-dev.1").startSession(project, liveProcess(), BUSY);
    const { handOver, printed } = dashboardHandOver(SCHEMA_VERSION - 1);
    expect(handOver.run("dashboard", undefined, [])?.status).toBe(7);
    expect(printed()).toBe(`tmb-dev dashboard serves tmb-dev 0.1.0-dev.1, not the installed ${version}: the installed build's record schema ${SCHEMA_VERSION - 1} differs from the record's ${SCHEMA_VERSION}.\n`);
  });
});

describe("the session's title (trustmybot/tmb#159)", () => {
  test("Claude Code passes the title the Human gave the session at its start", () => {
    expect(claudeCode.sessionTitle!(JSON.stringify({ session_id: "x", session_title: "  release prep " }))).toBe("release prep");
    expect(claudeCode.sessionTitle!(JSON.stringify({ session_id: "x" }))).toBeNull();
    expect(claudeCode.sessionTitle!("not json")).toBeNull();
  });
});
