// An update applies at once, and every running session moves to it at its next tool call, whatever
// tasks and runs are open (trustmybot/tmb#159, #827). These cover the updater's own bookkeeping;
// the update scenario test covers the whole story with real builds.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { CommandLine } from "../../../src/cli/dispatch/command-line.ts";
import type { CommandTable } from "../../../src/cli/dispatch/registry.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { Updater } from "../../../src/cli/updates/updater.ts";
import { type Actor, openProjectStore, versionLine } from "../../../src/engine/index.ts";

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

/** Opens a task in the project's record, making the record, with a live run of the host session "busy" on it. */
function openTask(project: string): void {
  mkdirSync(project, { recursive: true });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  const issueId = opened.store.createIssue(HUMAN, { title: "Work in progress" });
  const taskId = opened.store.appendTask(HUMAN, { issueId, title: "A task in the middle", state: "in_progress" });
  const session = opened.store.openSession({ host: "claude-code", hostSessionId: "busy", role: "worker" });
  opened.store.appendRun({ kind: "agent", role: "worker", host: "claude-code", session }, { role: "worker", taskId });
  opened.store.close();
}

describe("a running session on an old build (trustmybot/tmb#159)", () => {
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

  test("tmb update names each session still on an old build: it moves at its next tool call, whatever tasks are open", () => {
    const installed = updater("0.1.0-dev.2");
    const pid = liveProcess();
    installed.startSession(path.join(scratch, "a"), pid, { build: "0.1.0-dev.1" });
    const moves = ["it moves at its next tool call"];
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(moves);
    // A task in progress with a live run of that very session changes nothing: no task holds a build.
    openTask(path.join(scratch, "a"));
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(moves);
    installed.updateSession(pid, { moveError: "no answer to initialize within 30s" });
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(["it could not move: no answer to initialize within 30s"]);
    expect(installed.waiting("0.1.0-dev.1")).toEqual([]);
  });

  test("tmb update shows the reason a session recorded for waiting, before any guess, and a move error before that", () => {
    const installed = updater("0.1.0-dev.2");
    const pid = liveProcess();
    installed.startSession(path.join(scratch, "a"), pid, { build: "0.1.0-dev.1" });
    installed.updateSession(pid, { waitReason: "the installed build did not say its version" });
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(["the installed build did not say its version"]);
    installed.updateSession(pid, { moveError: "no answer to initialize within 30s" });
    expect(installed.waiting("0.1.0-dev.2").map((entry) => entry.reason)).toEqual(["it could not move: no answer to initialize within 30s"]);
  });
});

describe("a running session's front (docs/flows/1_INSTALL.md, \"Hot update\")", () => {
  test("tmb update names a session whose engine moved and whose front did not, with why and how to reconnect", () => {
    const installed = updater("0.1.0-dev.2");
    const pid = liveProcess();
    installed.startSession(path.join(scratch, "a"), pid, { build: "0.1.0-dev.1" });
    installed.updateSession(pid, { build: "0.1.0-dev.2" });
    const named = () => installed.waiting("0.1.0-dev.2").map(({ front, reason }) => ({ front, reason }));
    expect(named()).toEqual([{ front: "0.1.0-dev.1", reason: "it moves once no call is running" }]);
    installed.updateSession(pid, { frontError: "no way; to move it, restart it" });
    expect(named()).toEqual([{ front: "0.1.0-dev.1", reason: "it could not move: no way; to move it, restart it" }]);
    installed.updateSession(pid, { front: "0.1.0-dev.2", frontError: null });
    expect(named()).toEqual([]);
  });

  test("tmb update claims no version for a front whose entry records none", () => {
    const installed = updater("0.1.0-dev.2");
    const pid = liveProcess();
    installed.startSession(path.join(scratch, "a"), pid, { build: "0.1.0-dev.1" });
    installed.updateSession(pid, { front: undefined });
    expect(installed.waiting("0.1.0-dev.2").map(({ reason }) => reason)).toEqual(["it moves at its next tool call; its front stays on an older build even then: to move it, reconnect the tool server in its host, or restart the session"]);
    installed.updateSession(pid, { build: "0.1.0-dev.2" });
    expect(installed.waiting("0.1.0-dev.2").map(({ front, reason }) => ({ front, reason }))).toEqual([{ front: "an older build", reason: "it cannot move by itself; to move it, reconnect the tool server in its host, or restart the session" }]);
  });

  test("a hand-over nobody read is cleared once its process ended, and is never taken for a session", () => {
    const installed = updater("0.1.0-dev.2");
    const pid = liveProcess();
    installed.startSession(path.join(scratch, "a"), pid);
    const ended = installed.handOverFile(2 ** 22 + 1);
    writeFileSync(ended, "{}");
    writeFileSync(installed.handOverFile(pid), "{}");
    expect(installed.leases(-1).map((lease) => lease.pid)).toEqual([pid]);
    expect(existsSync(ended)).toBe(false);
    expect(existsSync(installed.handOverFile(pid))).toBe(true);
  });
});

describe("tmb --version in a project with a session on an old build", () => {
  test.skipIf(process.platform === "win32")("it prints its own line alone: no task or run holds the project on another build", async () => {
    const project = path.join(scratch, "a");
    openTask(project);
    updater("0.1.0-dev.1").startSession(project, liveProcess());
    const stateDir = path.join(scratch, "state");
    const target = path.join(scratch, "bin", "tmb-dev");
    const env = { TMB_UPDATE_FILE: target, TMB_STATE_DIR: stateDir, PATH: process.env.PATH };
    let printed = "";
    const stream = { write: (text: string) => ((printed += text), true), isTTY: false };
    const ports = { env, stdout: stream, stderr: stream, cwd: () => project, main: "/src/main.ts", pid: process.pid, ppid: process.ppid, platform: process.platform, execPath: process.execPath } as unknown as ProcessPorts;
    const runtime = new Runtime(ports);
    const kept = runtime.updater().keptFile("0.1.0-dev.1");
    mkdirSync(path.dirname(kept), { recursive: true });
    writeFileSync(kept, "#!/bin/sh\necho kept build ran\nexit 0\n");
    chmodSync(kept, 0o755);
    const table = { get: () => undefined, help: {} } as unknown as CommandTable;
    expect(await new CommandLine(runtime, table).run(["--version"])).toBe(0);
    expect(printed).toBe(`${versionLine({ name: "tmb-dev", channel: "dev" })}\n`);
  });
});

describe("the session's title (trustmybot/tmb#159)", () => {
  test("Claude Code passes the title the Human gave the session at its start", () => {
    expect(claudeCode.sessionTitle!(JSON.stringify({ session_id: "x", session_title: "  release prep " }))).toBe("release prep");
    expect(claudeCode.sessionTitle!(JSON.stringify({ session_id: "x" }))).toBeNull();
    expect(claudeCode.sessionTitle!("not json")).toBeNull();
  });
});
