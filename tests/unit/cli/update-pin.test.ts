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
import { pinnedVersionLine } from "../../../src/cli/dispatch/hand-over.ts";
import type { CommandTable } from "../../../src/cli/dispatch/registry.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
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

function updater(version: string): Updater {
  const target = path.join(scratch, "bin", "tmb-dev");
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `build ${version}`);
  return new Updater({ version, target, stateDir: path.join(scratch, "state"), releasesUrl: "http://127.0.0.1:9", releasesApi: "http://127.0.0.1:9", enabled: true });
}

/** A process that stays alive, standing in for a session's tool server. */
function liveProcess(): number {
  alive = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  return alive.pid!;
}

const HUMAN: Actor = { kind: "human" };

/** Opens a task in the project's record, making the record; returns a function that closes the task. */
function openTask(project: string): () => void {
  mkdirSync(project, { recursive: true });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  const issueId = opened.store.createIssue(HUMAN, { title: "Work in progress" });
  const taskId = opened.store.appendTask(HUMAN, { issueId, title: "A task in the middle", state: "in_progress" });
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
    old.startSession(project, pid);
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
    old.startSession(project, process.ppid);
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
    installed.startSession(path.join(scratch, "a"), pid, { build: "0.1.0-dev.1" });
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(["it moves at its next tool call; no task is open there, so commands typed there already run 0.1.0-dev.2"]);
    const close = openTask(path.join(scratch, "a"));
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(["a task is open there; it moves once the task closes"]);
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

describe("a project with no open task is not pinned", () => {
  test("lagging sessions pin their project only while a task is open there", () => {
    const project = path.join(scratch, "a");
    const close = openTask(project);
    updater("0.1.0-dev.1").startSession(project, liveProcess());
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
    updater("0.1.0-dev.1").startSession(project, liveProcess());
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
    updater("0.1.0-dev.1").startSession(project, liveProcess());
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
    updater("0.1.0-dev.1").startSession(project, liveProcess());
    // The kept build prints its own line; the installed one adds the reason below it.
    expect(await versionOutput(project)).toBe(`tmb-dev ${version} is installed; this project stays on 0.1.0-dev.1 while a task is open there, and its sessions move at their next tool call once the task closes.\n`);
    close();
    expect(await versionOutput(project)).toBe(`${versionLine({ name: "tmb-dev", channel: "dev" })}\n`);
  });

  test("the added line names both builds", () => {
    expect(pinnedVersionLine("tmb", "1.2.0", "1.1.0")).toBe("tmb 1.2.0 is installed; this project stays on 1.1.0 while a task is open there, and its sessions move at their next tool call once the task closes.");
  });
});

describe("the session's title (trustmybot/tmb#159)", () => {
  test("Claude Code passes the title the Human gave the session at its start", () => {
    expect(claudeCode.sessionTitle!(JSON.stringify({ session_id: "x", session_title: "  release prep " }))).toBe("release prep");
    expect(claudeCode.sessionTitle!(JSON.stringify({ session_id: "x" }))).toBeNull();
    expect(claudeCode.sessionTitle!("not json")).toBeNull();
  });
});
