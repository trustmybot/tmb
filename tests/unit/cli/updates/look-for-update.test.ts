// An open session's look for updates (docs/flows/1_INSTALL.md, "An open session looks for updates"): one look per
// interval for the machine, what each update mode does with it, and which kept builds an install deletes. A local
// server stands in for the releases, and the clock and the start of a look are the test's own.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runChecks, sessionStartLine } from "../../../../src/cli/commands/doctor/index.ts";
import type { DoctorEnv } from "../../../../src/cli/commands/doctor/types.ts";
import { HookCommand } from "../../../../src/cli/commands/hook.ts";
import { LookForUpdateCommand } from "../../../../src/cli/commands/look-for-update.ts";
import { applyAtSessionEnd } from "../../../../src/cli/commands/mcp.ts";
import { UpdateCommand } from "../../../../src/cli/commands/update.ts";
import { type ProcessPorts, Runtime } from "../../../../src/cli/program/runtime.ts";
import { followUpdates } from "../../../../src/cli/updates/look-timer.ts";
import { assetName, LOOK_INTERVAL_MS } from "../../../../src/cli/updates/release-channel.ts";
import { readUpdateMode, setUpdateMode } from "../../../../src/cli/updates/update-mode.ts";
import { isRunning } from "../../../../src/cli/updates/update-state.ts";
import { Updater } from "../../../../src/cli/updates/updater.ts";
import { CodeGraphReleases } from "../../../lib/code-graph-release.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";
import { noPoll } from "../session-sync-fixtures.ts";

setDefaultTimeout(30_000);

/** The version this build is. */
const { version } = new Runtime({ main: "/src/main.ts", env: {}, stderr: { isTTY: false } } as unknown as ProcessPorts);
const NEXT = "999.0.0-dev.1";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** No process has this id. */
const ENDED_PID = 2 ** 22 + 1;
type ActivityProbe = Parameters<Updater["inUse"]>[0];
const BUILD = "#!/bin/sh\nexit 0\n";

let scratch: string;
let stateDir: string;
let target: string;
let server: ReturnType<typeof Bun.serve>;
let codeGraphs: CodeGraphReleases;
/** The version the dev channel has; null while its release is being republished. */
let published: string | null;
let requests: string[];

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-look-")));
  stateDir = path.join(scratch, "state");
  target = path.join(scratch, "bin", "tmb-dev");
  mkdirSync(path.dirname(target));
  install(`build ${version}`);
  codeGraphs = new CodeGraphReleases("0.1.2");
  published = NEXT;
  requests = [];
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const name = new URL(request.url).pathname.split("/").at(-1)!;
      requests.push(name);
      if (published === null) return new Response("not found", { status: 404 });
      if (name === "VERSION") return new Response(published);
      if (name === "SHA256SUMS") return new Response(`${createHash("sha256").update(BUILD).digest("hex")}  ${assetName()}\n`);
      return name === assetName() ? new Response(BUILD) : new Response("not found", { status: 404 });
    },
  });
});

afterEach(() => {
  server.stop(true);
  codeGraphs.stop();
  rmSync(scratch, { recursive: true, force: true });
});

function install(text: string): void {
  writeFileSync(target, text);
  chmodSync(target, 0o755);
}

const installed = () => readFileSync(target, "utf8");
const looks = () => requests.filter((name) => name === "VERSION").length;
const url = () => `http://127.0.0.1:${server.port}`;
const updater = () => new Updater({ version, target, stateDir, releasesUrl: url(), releasesApi: `${url()}/api`, enabled: true });
const readState = (name: string) => JSON.parse(readFileSync(path.join(stateDir, name), "utf8")) as Record<string, unknown>;

/** A runtime of the installed program, with no terminal; what it prints goes to `printed`. */
function runtime(options: { env?: Record<string, string>; stdin?: string; printed?: string[] } = {}): Runtime {
  const stream = { write: (text: string) => (options.printed?.push(text), true), isTTY: false };
  const env = { PATH: process.env.PATH, HOME: scratch, TMB_UPDATE_FILE: target, TMB_STATE_DIR: stateDir, TMB_RELEASES_URL: url(), TMB_RELEASES_API: `${url()}/api`, ...codeGraphs.env(), ...options.env };
  return new Runtime({ env, stdin: { isTTY: false }, stdout: stream, stderr: stream, cwd: () => scratch, main: "/src/main.ts", pid: process.pid, ppid: process.ppid, platform: process.platform, execPath: process.execPath, readStdin: async () => options.stdin ?? "", once: () => {}, exit: () => {} } as unknown as ProcessPorts);
}

/** Runs the command a front starts; it prints nothing and exits 0, whatever happened. */
async function look(env: Record<string, string> = {}): Promise<void> {
  const printed: string[] = [];
  expect(await new LookForUpdateCommand(runtime({ env, printed }), { check: async () => null }).run([])).toBe(0);
  expect(printed).toEqual([]);
}

/** Puts the start of the last look an interval back. */
function anIntervalLater(): void {
  writeFileSync(path.join(stateDir, "check.json"), JSON.stringify({ at: new Date(Date.now() - LOOK_INTERVAL_MS.dev).toISOString() }));
}

async function update(...args: string[]) {
  const said: string[] = [];
  const status = await new UpdateCommand(runtime({ printed: said }), { check: async () => null }).run(args);
  return { status, said: said.join("") };
}

const doctorEnv = () => ({ ...runtime().doctorEnvironment(scratch), installed: target }) as DoctorEnv;
const updateFindings = () => runChecks(doctorEnv()).filter(({ check }) => check === "update");

function keepBuild(name: string): string {
  const dir = path.join(stateDir, "builds", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "tmb-dev"), "old build");
  return dir;
}

describe("one look per interval for the machine", () => {
  test("dev looks every two minutes, rc and stable every hour", () => {
    expect(LOOK_INTERVAL_MS).toEqual({ dev: 2 * MINUTE, rc: HOUR, stable: HOUR });
  });

  test("however many are started at once, one looks; the next comes an interval later", async () => {
    published = version;
    await Promise.all([look(), look(), look()]);
    expect(looks()).toBe(1);
    await look();
    expect(looks()).toBe(1);
    anIntervalLater();
    await look();
    expect(looks()).toBe(2);
    expect(existsSync(path.join(stateDir, "check.lock"))).toBe(false);
  });

  test("a look that failed waits for the next interval too, and doctor tells its reason, its time and the mode", async () => {
    published = null;
    await look();
    await look();
    expect(looks()).toBe(1);
    expect(installed()).toBe(`build ${version}`);
    const { at } = readState("last-check.json");
    const [failed, last] = updateFindings();
    expect(failed!.summary).toContain(`the last look for an update, at ${String(at)}, failed: `);
    expect(failed!.summary).toContain("answered 404");
    expect(last!.summary).toContain("the update mode is auto (the default)");
    published = version;
    anIntervalLater();
    await look();
    expect(updateFindings().map(({ summary }) => summary)).toEqual([expect.stringMatching(/^no downloaded update is waiting; the update mode is auto \(the default\); the last look, at \S+, found nothing newer$/)]);
  });

  test("a claim of an ended process holds nothing back, also when another process has its id by now; one under way does", () => {
    mkdirSync(stateDir);
    const lock = path.join(stateDir, "check.lock");
    writeFileSync(lock, String(ENDED_PID));
    expect(updater().lookDue()).toBe(true);
    updater().claimLook()!();
    anIntervalLater();
    writeFileSync(lock, String(process.ppid));
    expect(updater().lookDue()).toBe(false);
    expect(updater().claimLook()).toBeNull();
    const old = new Date(Date.now() - 31 * MINUTE);
    utimesSync(lock, old, old);
    const release = updater().claimLook();
    expect(release).not.toBeNull();
    release!();
  });

  test.each<[string, Record<string, string>]>([["TMB_NO_UPDATE=1", { TMB_NO_UPDATE: "1" }], ["a kept build", { TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: "/x/tmb-dev" }]])("%s looks for nothing", async (_, env) => {
    await look(env);
    expect(requests).toEqual([]);
  });
});

describe("failures the planner hears of at a session start", () => {
  const start = Date.parse("2026-12-20T08:00:00Z");
  const fail = (hours: number, error = "offline") => updater().keepOutcome({ outcome: "failed", error }, start + hours * HOUR);
  const line = () => sessionStartLine(doctorEnv());

  test("are those of a whole day, with the reason; a shorter one is only doctor's to show", () => {
    mkdirSync(stateDir);
    fail(0);
    for (const hours of [10, 23]) fail(hours);
    expect(updateFindings()[0]).toMatchObject({ status: "ok", summary: expect.stringContaining("failed: offline") });
    expect(line() ?? "").not.toContain("updates have failed");
    fail(24, "the disk is full");
    expect(updateFindings()[0]!.status).toBe("warn");
    expect(line()).toContain("updates have failed since 2026-12-20T08:00:00.000Z: the disk is full; ");
    setUpdateMode(stateDir, "off");
    expect(line() ?? "").not.toContain("updates have failed");
    setUpdateMode(stateDir, "auto");
    updater().keepOutcome({ outcome: "current", version }, start + 25 * HOUR);
    expect(line() ?? "").not.toContain("updates have failed");
    fail(26);
    expect(readState("last-check.json").failingSince).toBe(new Date(start + 26 * HOUR).toISOString());
  });

  test("count no pause: a failure a day or more after the one before starts anew", () => {
    mkdirSync(stateDir);
    fail(0);
    fail(60);
    expect(line() ?? "").not.toContain("updates have failed");
  });

  test.skipIf(process.platform === "win32")("an install that fails counts as a look that does", async () => {
    chmodSync(path.dirname(target), 0o555);
    try {
      await look();
    } finally {
      chmodSync(path.dirname(target), 0o755);
    }
    expect(readState("last-check.json")).toMatchObject({ outcome: "failed", error: expect.stringContaining(`${NEXT} was not installed`), failingSince: expect.any(String) });
    expect(installed()).toBe(`build ${version}`);
  });
});

describe("the update mode", () => {
  test("tmb update mode shows and sets it with no terminal, and refuses any other value", async () => {
    expect(await update("mode")).toEqual({ status: 0, said: "The update mode of tmb-dev on this machine is auto (the default).\n" });
    for (const mode of ["notify", "off", "auto"]) {
      expect(await update("mode", mode)).toEqual({ status: 0, said: `The update mode of tmb-dev on this machine is ${mode} (as you set it).\n` });
      expect((await update("mode")).said).toContain(`${mode} (as you set it)`);
    }
    await expect(update("mode", "never")).rejects.toThrow("update mode takes one of auto, notify, off, got 'never'");
    await expect(update("mode", "off", "auto")).rejects.toThrow("at most one value");
    expect(readUpdateMode(stateDir)).toEqual({ mode: "auto", isDefault: false });
    writeFileSync(path.join(stateDir, "update-mode.json"), "{");
    expect(readUpdateMode(stateDir)).toEqual({ mode: "auto", isDefault: true });
  });

  test("auto installs the newer build at once, and with nothing newer brings the newest code-graph", async () => {
    await look();
    expect(installed()).toBe(BUILD);
    expect(readState("last-check.json")).toMatchObject({ outcome: "installed", version: NEXT });
    expect(codeGraphs.downloaded).toEqual([]);
    published = version;
    anIntervalLater();
    await look();
    expect(codeGraphs.downloaded).toEqual(["0.1.2"]);
  });

  test("a code-graph that could not be brought is kept beside the look's outcome", async () => {
    published = version;
    await look({ TMB_CODE_GRAPH_RELEASES_URL: "http://127.0.0.1:9" });
    expect(readState("last-check.json")).toMatchObject({ outcome: "current", codeGraphError: expect.any(String) });
  });

  test("notify keeps the build and installs nothing, also at a session's end, and tmb update installs it", async () => {
    setUpdateMode(stateDir, "notify");
    await look();
    expect(updater().staged()?.version).toBe(NEXT);
    const lines: string[] = [];
    applyAtSessionEnd(updater(), process.env, (line) => lines.push(line));
    expect(lines).toEqual([]);
    expect(installed()).toBe(`build ${version}`);
    expect(codeGraphs.downloaded).toEqual([]);
    expect((await update("mode")).said).toContain(`tmb-dev ${NEXT} is downloaded and not installed; \`tmb-dev update\` installs it.`);
    expect(updateFindings()[0]).toMatchObject({ status: "ok", summary: expect.stringContaining("the update mode is notify, so it waits for `tmb-dev update`") });
    expect((await update()).said).toContain(`Updated tmb-dev from ${version} to ${NEXT}.`);
    expect(installed()).toBe(BUILD);
  });

  test("off looks for nothing by itself, and tmb update works", async () => {
    setUpdateMode(stateDir, "off");
    await look();
    expect(requests).toEqual([]);
    expect(updater().lookDue()).toBe(false);
    expect((await update()).said).toContain(`Updated tmb-dev from ${version} to ${NEXT}.`);
  });
});

describe("a build older than the installed one", () => {
  test("never takes it back: what it kept before another tmb installed one is dropped", async () => {
    const front = updater();
    await front.check();
    install("a newer build, installed meanwhile");
    expect(front.apply()).toEqual({ outcome: "waiting", version: NEXT, reason: "another tmb installed a build meanwhile" });
    expect(installed()).toBe("a newer build, installed meanwhile");
    expect(front.staged()).toBeNull();
  });
});

describe("a look beaten to the install by another tmb", () => {
  /** Has another tmb install the build once the look's own check is over. */
  async function lookBeatenBy(other: () => void): Promise<void> {
    const realCheck = Updater.prototype.check;
    Updater.prototype.check = async function (this: Updater, options) {
      const checked = await realCheck.call(this, options);
      other();
      return checked;
    };
    try {
      await look();
    } finally {
      Updater.prototype.check = realCheck;
    }
  }

  test.each<[string, () => void]>([
    ["and its kept build dropped with it", () => expect(updater().apply().outcome).toBe("applied")],
    ["from a build kept elsewhere", () => install(BUILD)],
  ])("records no failure over the other's outcome, %s", async (_, installs) => {
    await lookBeatenBy(() => {
      installs();
      updater().keepOutcome({ outcome: "installed", version: NEXT });
    });
    expect(installed()).toBe(BUILD);
    expect(readState("last-check.json")).toMatchObject({ outcome: "installed", version: NEXT });
    expect(updateFindings().map(({ summary }) => summary).join()).not.toContain("failed");
  });

  test("records none either while the other still installs", async () => {
    await lookBeatenBy(() => writeFileSync(path.join(stateDir, "update.lock"), String(process.ppid)));
    expect(existsSync(path.join(stateDir, "last-check.json"))).toBe(false);
  });

  test("a kept build that is gone with nothing installed is still a failure", async () => {
    await lookBeatenBy(() => rmSync(path.join(stateDir, "staged"), { recursive: true }));
    expect(readState("last-check.json")).toMatchObject({ outcome: "failed", error: expect.stringContaining("no longer kept") });
  });
});

describe("installs on Windows, simulated", () => {
  test("a second and a third succeed while sessions run from the files moved aside before; each goes once it is free", async () => {
    const running = new Set<string>();
    const remove = (file: string) => {
      if (running.has(file)) throw Object.assign(new Error(`EPERM: operation not permitted, unlink '${file}'`), { code: "EPERM" });
      rmSync(file, { force: true });
    };
    const options = { target, stateDir, releasesUrl: url(), releasesApi: `${url()}/api`, enabled: true };
    const aside = () => readdirSync(path.dirname(target)).filter((name) => name !== "tmb-dev").sort();
    const versions = [version, "999.0.0-dev.1", "999.0.0-dev.2", "999.0.0-dev.3", "999.0.0-dev.4"];
    const installNext = async (from: number) => {
      install(`build ${versions[from]}`);
      published = versions[from + 1]!;
      const tmb = new Updater({ ...options, version: versions[from]! }, { isWindows: true, remove });
      await tmb.check();
      expect(tmb.apply()).toEqual({ outcome: "applied", version: published });
      expect(installed()).toBe(BUILD);
    };
    await installNext(0);
    running.add(`${target}.old`);
    await installNext(1);
    running.add(`${target}.1.old`);
    await installNext(2);
    expect(aside()).toEqual(["tmb-dev.1.old", "tmb-dev.2.old", "tmb-dev.old"]);
    expect(readFileSync(`${target}.old`, "utf8")).toBe(`build ${version}`);
    // The first session ended: its file's name is free again.
    running.delete(`${target}.old`);
    await installNext(3);
    expect(readFileSync(`${target}.old`, "utf8")).toBe(`build ${versions[3]}`);
    const tidied = new Updater({ ...options, version }, { isWindows: true, remove });
    tidied.tidy();
    expect(aside()).toEqual(["tmb-dev.1.old"]);
    running.clear();
    tidied.tidy();
    expect(aside()).toEqual([]);
    expect(installed()).toBe(BUILD);
  });
});

describe("old builds after an install", () => {
  test("go when no running session uses them; those in use stay", async () => {
    const unused = keepBuild("0.0.1-dev.1");
    const used = keepBuild("0.0.1-dev.2");
    updater().startSession(path.join(scratch, "a"), process.ppid, { build: "0.0.1-dev.2" });
    updater().startSession(path.join(scratch, "b"), ENDED_PID, { build: "0.0.1-dev.1" });
    await look();
    expect(installed()).toBe(BUILD);
    expect(existsSync(unused)).toBe(false);
    expect(existsSync(used)).toBe(true);
    expect(readdirSync(path.join(stateDir, "builds"))).toEqual(["0.0.1-dev.2"]);
  });

  test("the build just replaced stays while a session runs on it", async () => {
    updater().startSession(path.join(scratch, "a"), process.ppid);
    await look();
    expect(readdirSync(path.join(stateDir, "builds"))).toEqual([version]);
  });

  test("all stay while a running session's entry cannot be read; that of an ended process holds none", async () => {
    const unused = keepBuild("0.0.1-dev.1");
    mkdirSync(path.join(stateDir, "sessions"), { recursive: true });
    const entry = path.join(stateDir, "sessions", `${process.ppid}.json`);
    writeFileSync(entry, "{");
    expect((await update()).said).toContain(`Updated tmb-dev from ${version}`);
    expect(existsSync(unused)).toBe(true);
    rmSync(entry);
    writeFileSync(path.join(stateDir, "sessions", `${ENDED_PID}.json`), "{");
    expect((await update()).said).toContain(`Updated tmb-dev from ${version}`);
    expect(existsSync(unused)).toBe(false);
  });
});

describe("the timer of an open session", () => {
  let now: number;
  const lease = (pid: number) => path.join(stateDir, "sessions", `${pid}.json`);
  /** Sets when the front of session `pid` last heard from its host, against the test's clock. */
  const heard = (pid: number, minutesAgo: number) => utimesSync(lease(pid), new Date(now - minutesAgo * MINUTE), new Date(now - minutesAgo * MINUTE));
  const cannotTell: ActivityProbe = () => null;
  const until = async (done: () => boolean) => {
    for (const stop = Date.now() + 10_000; !done(); await Bun.sleep(5)) if (Date.now() > stop) throw new Error("waited 10 seconds in vain");
  };

  beforeEach(() => {
    now = Date.now();
    updater().startSession(path.join(scratch, "a"), process.pid, { hostSession: { host: "host-a", id: "one" } });
  });

  /** A front's timer on the test's clock; `claims` says whether what it starts claims the look, as the real command does. */
  function front(probe: ActivityProbe = cannotTell, claims = true) {
    let started = 0;
    const tmb = updater();
    const start = () => {
      started++;
      if (claims) tmb.claimLook(now)?.();
    };
    return { started: () => started, stop: followUpdates(tmb, {}, probe, { tickMs: 5, now: () => now, start }) };
  }

  test("starts a look at once, then one per interval between all sessions", async () => {
    const one = front();
    const other = front();
    const both = () => one.started() + other.started();
    try {
      expect(both()).toBe(1);
      await Bun.sleep(50);
      expect(both()).toBe(1);
      now += LOOK_INTERVAL_MS.dev;
      await until(() => both() === 2);
      await Bun.sleep(50);
      expect(both()).toBe(2);
    } finally {
      one.stop();
      other.stop();
    }
    now += LOOK_INTERVAL_MS.dev;
    await Bun.sleep(50);
    expect(both()).toBe(2);
  });

  test("an installed program that claims no look is started once per interval, not at every tick", async () => {
    const one = front(cannotTell, false);
    await Bun.sleep(50);
    one.stop();
    expect(one.started()).toBe(1);
  });

  test("a clock put back stops no looks", async () => {
    const one = front();
    try {
      expect(one.started()).toBe(1);
      now -= HOUR;
      await until(() => one.started() === 2);
    } finally {
      one.stop();
    }
  });

  test("starts none once every session was inactive for 30 minutes, and goes on once a front hears from its host", async () => {
    heard(process.pid, 30);
    for (const probe of [cannotTell, () => new Date(now - 30 * MINUTE)]) {
      const one = front(probe);
      await Bun.sleep(30);
      one.stop();
      expect(one.started()).toBe(0);
    }
    const one = front();
    updater().heardFromHost(process.pid);
    await until(() => one.started() === 1);
    one.stop();
  });

  test("one active session in another project keeps the looks going: by its front, or by its host while it makes no tmb call", () => {
    heard(process.pid, 45);
    updater().startSession(path.join(scratch, "b"), process.ppid, { hostSession: { host: "host-b", id: "two" } });
    heard(process.ppid, 29);
    expect(updater().inUse(cannotTell, now)).toBe(true);
    heard(process.ppid, 45);
    expect(updater().inUse(cannotTell, now)).toBe(false);
    const asked: unknown[] = [];
    const probe: ActivityProbe = (host, session) => {
      asked.push([host, session]);
      return host === "host-b" ? new Date(now - 5 * MINUTE) : null;
    };
    expect(updater().inUse(probe, now)).toBe(true);
    expect(asked).toContainEqual(["host-b", { projectDir: path.join(scratch, "b"), hostSessionId: "two", hostAgentId: null }]);
    const broken: ActivityProbe = () => {
      throw new Error("no folder");
    };
    expect(updater().inUse(broken, now)).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("a prompt", () => {
  let record: TestRecord;
  const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
  beforeEach(() => {
    delete process.env.CLAUDE_PROJECT_DIR;
    record = openRecord();
  });
  afterEach(() => {
    if (savedProjectDir !== undefined) process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
    record.close();
  });

  async function hook(event: string, name: string, options: { env?: Record<string, string>; host?: string; input?: Record<string, unknown> } = {}): Promise<string> {
    const said: string[] = [];
    const stdin = JSON.stringify({ hook_event_name: name, cwd: record.dir, prompt: "go on", session_id: "s1", source: "startup", ...options.input });
    const command = new HookCommand(runtime({ env: options.env, stdin, printed: said }), noPoll, { spawn: () => 4242, alive: () => true, kill: () => {} });
    expect(await command.run([event, "--host", options.host ?? "claude-code"])).toBe(0);
    return said.join("");
  }
  const prompt = (options?: Parameters<typeof hook>[2]) => hook("user-prompt-submit", "UserPromptSubmit", options);

  test("after a pause starts one look when one is due, and none within the interval", async () => {
    const log = path.join(scratch, "started.log");
    const release = path.join(scratch, "release");
    // The hook does not wait for it.
    install(`#!/bin/sh\necho "$*" >>'${log}'\nwhile [ -e "$0" ] && [ ! -e '${release}' ]; do sleep 0.05; done\n`);
    mkdirSync(stateDir, { recursive: true });
    anIntervalLater();
    try {
      await prompt();
      for (const stop = Date.now() + 10_000; (!existsSync(log) || readFileSync(log, "utf8") === "") && Date.now() < stop; ) await Bun.sleep(20);
      expect(readFileSync(log, "utf8")).toBe("look-for-update\n");
      updater().claimLook()!();
      await prompt();
      await Bun.sleep(300);
      expect(readFileSync(log, "utf8")).toBe("look-for-update\n");
    } finally {
      writeFileSync(release, "");
    }
  });

  test.skipIf(process.getuid?.() === 0)("and a tool call start no look while the state folder cannot be written", async () => {
    const log = path.join(scratch, "started.log");
    install(`#!/bin/sh\necho "$*" >>'${log}'\n`);
    mkdirSync(stateDir);
    chmodSync(stateDir, 0o555);
    const toolCall = () => hook("pre-tool-use", "PreToolUse", { input: { tool_name: "Bash", tool_input: { command: "ls" } } });
    try {
      expect(updater().lookDue()).toBe(true);
      await prompt();
      await toolCall();
      await Bun.sleep(300);
      expect(existsSync(log)).toBe(false);
    } finally {
      chmodSync(stateDir, 0o755);
    }
    await toolCall();
    for (const stop = Date.now() + 10_000; (!existsSync(log) || readFileSync(log, "utf8") === "") && Date.now() < stop; ) await Bun.sleep(20);
    expect(readFileSync(log, "utf8")).toBe("look-for-update\n");
    expect(readdirSync(stateDir)).toEqual([]);
  });

  test("in mode notify has the planner, and no one else, tell the Human of a kept build, once", async () => {
    setUpdateMode(stateDir, "notify");
    await look();
    const line = `Tell the user this in your next answer, once: tmb-dev ${NEXT} is ready to install; ${version} is installed. Run \`tmb-dev update\` on the user's yes.`;
    // None of these uses it up: an unattended run, a subagent, a session started as a worker, a session start.
    expect(await prompt({ env: { TMB_UNATTENDED: "1" } })).not.toContain(NEXT);
    expect(await prompt({ input: { agent_id: "a1", agent_type: "worker" } })).not.toContain(NEXT);
    expect(await prompt({ input: { session_id: "s2", agent_type: "worker" } })).not.toContain(NEXT);
    expect(await prompt({ host: "codex", input: { agent_type: "worker" } })).not.toContain(NEXT);
    expect(await hook("session-start", "SessionStart")).not.toContain(NEXT);
    const told = JSON.parse(await prompt()) as Record<string, unknown> & { hookSpecificOutput: { additionalContext: string } };
    expect(told.hookSpecificOutput.additionalContext).toContain(line);
    expect(told).not.toHaveProperty("systemMessage");
    expect(await prompt()).not.toContain(NEXT);
    expect(await prompt({ host: "codex" })).not.toContain(NEXT);
    // A newer build is told anew; here the one told of was another.
    writeFileSync(path.join(stateDir, "notified.json"), JSON.stringify({ version: "998.0.0-dev.1" }));
    expect(await prompt({ host: "codex" })).toContain(line);
    setUpdateMode(stateDir, "auto");
    rmSync(path.join(stateDir, "notified.json"));
    expect(await prompt()).not.toContain(NEXT);
  });

  test("a host with no prompt event tells it at the session's start", async () => {
    setUpdateMode(stateDir, "notify");
    await look();
    const start = () => hook("session-start", "PreInvocation", { host: "antigravity", input: { conversationId: "c1", workspacePaths: [record.dir], invocationNum: 0 } });
    expect(await start()).toContain(`tmb-dev ${NEXT} is ready to install`);
  });
});

test("the process ids the tests take for ended and running are", () => {
  expect([isRunning(ENDED_PID), isRunning(process.ppid)]).toEqual([false, true]);
});
