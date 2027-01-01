// An update installed while `tmb dashboard` runs: the dashboard moves to it in its own process and on its
// own port, or serves on and says why (docs/flows/1_INSTALL.md, "Hot update").
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { type DashboardStays, serveFollowing } from "../../../src/cli/updates/index.ts";
import { git } from "../../lib/git.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);
/** How long a test's waits may take together: short of the limit above, so that the one that runs out says what it waited for. */
const WAITS_LIMIT_MS = 25_000;

const PROGRAM = path.join(import.meta.dir, "dashboard-program.ts");
const OLD = "1.0.0";
const NEW = "2.0.0";
/** The time between two looks at the installed file. */
const LOOK_MS = 200;
/** Long enough for several looks at the installed file. */
const SEVERAL_LOOKS_MS = 7 * LOOK_MS;
/** How long a dashboard waits for a build that is not ready: past any case's end, save where the case is about that wait. */
const READY_MS = 120_000;
const SHORT_READY_MS = 2_000;

type Version = { data_version: number; build: string; stays: { installed: string | null; reason: string; command: string } | null };

let record: TestRecord;
let scratch: string;
let installed: string;
let running: ChildProcess | null = null;
/** The exit code of `running`, once what it said is read to the end: `exit` comes before that, `close` after it. */
let closed: Promise<number | null>;
let said = "";
let waitsEndAt = 0;

beforeEach(() => {
  record = openRecord();
  scratch = mkdtempSync(path.join(tmpdir(), "tmb-dashboard-update-"));
  installed = path.join(scratch, "tmb-dev");
  said = "";
  waitsEndAt = Date.now() + WAITS_LIMIT_MS;
});

afterEach(async () => {
  if (running !== null) {
    running.kill("SIGKILL");
    // Nothing reads the output from here on: with the pipes dropped, `close` comes even while another process holds one.
    running.stdout!.destroy();
    running.stderr!.destroy();
    await closed;
  }
  running = null;
  record.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** Puts a stand-in build in the installed file's place, by a rename as an update does; `first` is shell run before it. */
function install(version: string, first = ""): void {
  renameSync(download(version, first), installed);
}

/** Writes a stand-in build beside the installed file; returns its path. */
function download(version: string, first = ""): string {
  const next = `${installed}.${version}`;
  writeFileSync(next, `#!/bin/sh\necho "$*" >> '${scratch}/calls-${version}'\n${first}\nexec '${process.execPath}' '${PROGRAM}' ${version} "$@"\n`);
  chmodSync(next, 0o755);
  return next;
}

/** Shell for a build's `first`: as its dashboard's process starts, the downloaded build at `next` is put in the installed file's place. */
const replacedAtStart = (next: string) => `case "$1 $2" in "dashboard --port") mv '${next}' '${installed}';; esac`;

const calls = (version: string) => {
  const file = path.join(scratch, `calls-${version}`);
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
};

/** Resolves as `waited` does, or fails at the end of the test's waits with what it waited for. */
async function within<T>(what: string, waited: T | Promise<T>): Promise<T> {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => late.reject(new Error(`timed out waiting until ${what}; the terminal says: ${said}`)), waitsEndAt - Date.now());
  try {
    return await Promise.race([waited, late.promise]);
  } finally {
    clearTimeout(timer);
  }
}

async function until<T>(what: string, read: () => T | Promise<T>): Promise<NonNullable<T>> {
  for (;;) {
    const found = await within(what, read());
    if (found) return found;
    await within(what, Bun.sleep(50));
  }
}

/** Starts the installed file's dashboard on a free port; resolves to its address. */
async function start(env: Record<string, string> = {}): Promise<string> {
  running = spawn(installed, ["dashboard", "--port", "0", "--project", record.dir], {
    cwd: scratch,
    env: { ...process.env, TMB_STATE_DIR: path.join(scratch, "state"), TMB_UPDATE_FILE: installed, TMB_NO_UPDATE: "1", STAND_IN_LOOK_MS: String(LOOK_MS), STAND_IN_READY_MS: String(READY_MS), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  closed = new Promise((resolve) => running!.once("close", resolve));
  for (const stream of [running.stdout!, running.stderr!]) stream.on("data", (chunk) => (said += String(chunk)));
  return until("the dashboard serves", () => /: (http:\/\/127\.0\.0\.1:\d+)\/$/m.exec(said)?.[1]);
}

const versionAt = (url: string) => fetch(`${url}/api/version`).then((res) => res.json() as Promise<Version>, () => null);
const servedBy = (url: string, build: string) => until(`${build} serves`, async () => (await versionAt(url))?.build === build);
const staying = (url: string) => until("the dashboard stays", async () => (await versionAt(url))?.stays);
/** The dashboards' entries by process id; an entry being written is a file of another name until it is whole. */
const entries = () => {
  const dir = path.join(scratch, "state", "dashboards");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({ name, ...(JSON.parse(readFileSync(path.join(dir, name), "utf8")) as { pid: number; project: string; port: number; build: string; stays: string | null }) }))
    .sort((a, b) => a.pid - b.pid);
};

/** Writes the entry of a dashboard whose process ended, in the file of `name`; returns the dashboards' folder. */
function endedEntry(pid: number, name = pid): string {
  const dashboards = path.join(scratch, "state", "dashboards");
  mkdirSync(dashboards, { recursive: true });
  writeFileSync(path.join(dashboards, `${name}.json`), JSON.stringify({ pid, project: record.dir, port: 1, startedAt: "", build: OLD, stays: null }));
  return dashboards;
}

/**
 * Stops the dashboard as Ctrl+C does; resolves to its exit code once what it said is read to the end. No
 * process a dashboard starts inherits its pipes; if one did and outlived it, this wait would fail at the waits' limit.
 */
function stop(): Promise<number | null> {
  running!.kill("SIGINT");
  return within("the dashboard ends and its output is read to the end", closed);
}

describe.skipIf(process.platform === "win32")("an update installed while a dashboard runs", () => {
  test("the dashboard moves to it on the same port, project and process id, and still stops on Ctrl+C", async () => {
    install(OLD);
    endedEntry(99999999);
    const url = await start({ TMB_HANDED_OVER: "", TMB_INSTALLED_FILE: "elsewhere" });
    const port = Number(new URL(url).port);
    const pid = running!.pid!;
    expect(await versionAt(url)).toMatchObject({ build: OLD, stays: null });
    expect(entries()).toMatchObject([{ name: `${pid}.json`, pid, project: record.dir, port, build: OLD, stays: null }]);
    expect(existsSync(path.join(scratch, "state", "sessions"))).toBe(false);

    install(NEW);
    await servedBy(url, NEW);
    expect(running!.exitCode).toBeNull();
    expect(calls(NEW).at(-1)).toBe(`dashboard --port ${port} --project ${record.dir} --take-over`);
    expect(said).toContain(`tmb dashboard moved to tmb-dev ${NEW}: ${url}/`);
    await until("the new build keeps the entry", () => entries()[0]?.build === NEW);
    expect(entries()).toMatchObject([{ pid, project: record.dir, port, stays: null }]);

    expect(await stop()).toBe(0);
    expect(entries()).toEqual([]);
  });

  describe.skipIf(process.getuid?.() === 0)("with a folder whose entries cannot be removed", () => {
    test("the dashboard starts, serves, moves and stops, and says only that doctor cannot name it", async () => {
      install(OLD);
      const dashboards = endedEntry(99999999);
      chmodSync(dashboards, 0o500);
      try {
        const url = await start();
        await until("the dashboard says that it has no entry", () => said.includes("doctor cannot name this dashboard"));
        expect(said).not.toContain("99999999");
        install(NEW);
        await servedBy(url, NEW);
        expect(await stop()).toBe(0);
        expect(readdirSync(dashboards)).toEqual(["99999999.json"]);
      } finally {
        chmodSync(dashboards, 0o700);
      }
    });

    test("the dashboard stops without an error when its own entry is there", async () => {
      install(OLD);
      await start();
      await until("the dashboard keeps its entry", () => existsSync(path.join(scratch, "state", "dashboards")) && entries().length === 1);
      const dashboards = path.join(scratch, "state", "dashboards");
      chmodSync(dashboards, 0o500);
      try {
        expect(await stop()).toBe(0);
        expect(readdirSync(dashboards)).toEqual([`${running!.pid}.json`]);
        expect(said.match(/doctor cannot name this dashboard/g)).toHaveLength(1);
      } finally {
        chmodSync(dashboards, 0o700);
      }
    });
  });

  test("an ended dashboard's entry that cannot be removed does not keep the others from being cleared", async () => {
    install(OLD);
    // The first entry names a folder, which is not removed as a file is.
    const dashboards = endedEntry(99999998, 1);
    mkdirSync(path.join(dashboards, "99999998.json"));
    endedEntry(99999999);
    await start();
    await until("the other entry is cleared", () => !existsSync(path.join(dashboards, "99999999.json")));
    expect(existsSync(path.join(dashboards, "99999998.json"))).toBe(true);
    expect(await stop()).toBe(0);
  });

  test("a build installed while the dashboard starts, or while it starts again after a move, is moved to", async () => {
    const newest = download("3.0.0");
    const next = download(NEW, replacedAtStart(newest));
    install(OLD, replacedAtStart(next));
    const url = await start();
    await servedBy(url, "3.0.0");
    expect(calls(NEW).at(-1)).toEndWith("--take-over");
    expect(said).not.toContain("stays on");
  });

  test("the same version, found at the start or put in place again, is asked once and changes nothing", async () => {
    install(OLD);
    const url = await start();
    const versionCalls = () => calls(OLD).filter((call) => call === "--version").length;
    await until("the file found at the start is asked", () => versionCalls() === 1);
    await Bun.sleep(SEVERAL_LOOKS_MS);
    expect(versionCalls()).toBe(1);
    install(OLD, "# built again");
    await until("the file put in place is asked", () => versionCalls() === 2);
    await Bun.sleep(SEVERAL_LOOKS_MS);
    expect(calls(OLD)).toEqual([expect.stringContaining("dashboard --port 0"), "--version", "--version"]);
    expect(await versionAt(url)).toMatchObject({ build: OLD, stays: null });
    expect(entries()).toMatchObject([{ build: OLD, stays: null }]);
    expect(said).not.toContain("stays on");
  });

  test("a build that does not say yes is asked once; the dashboard stays and says why, until a newer one takes it over", async () => {
    install(OLD);
    const url = await start();
    install(NEW, `case "$*" in *--takes-over*) echo "Unknown option" >&2; exit 2;; esac`);
    expect(await staying(url)).toEqual({ installed: NEW, reason: "the installed build did not say that it can take a running dashboard over", command: `tmb-dev dashboard --port ${new URL(url).port}` });
    await Bun.sleep(SEVERAL_LOOKS_MS);
    expect(calls(NEW).filter((call) => call.includes("--takes-over"))).toEqual(["dashboard --takes-over 1"]);
    expect(said.match(/stays on/g)).toHaveLength(1);
    expect(said).toContain(`This dashboard stays on tmb-dev ${OLD}, while ${NEW} is installed: the installed build did not say`);
    expect(said).toContain(`press Ctrl+C and run \`tmb-dev dashboard --port ${new URL(url).port}\` again`);
    expect(entries()[0]!.stays).toContain("did not say that it can take");

    install("3.0.0");
    await servedBy(url, "3.0.0");
    expect(await versionAt(url)).toMatchObject({ stays: null });
  });

  test("a build that is too old for the record is not moved to", async () => {
    install(OLD);
    const url = await start();
    install(NEW, "export STAND_IN_SCHEMA=1");
    expect((await staying(url)).reason).toBe("the installed build is too old to read this project's record");
  });

  test("a build that gives no version yet is asked until it does, and nothing says that the dashboard stays", async () => {
    install(OLD);
    const url = await start();
    install(NEW, `[ -e '${scratch}/ready' ] || exit 1`);
    await until("it is asked twice", () => calls(NEW).length >= 2);
    writeFileSync(path.join(scratch, "ready"), "");
    await servedBy(url, NEW);
    expect(said).not.toContain("stays on");
  });

  test.each([
    ["fails", "exit 1"],
    ["gives no number", "echo soon; exit 0"],
    ["is empty", "exit 0"],
  ])("a build whose schema answer %s at first is asked again, and moved to once it gives a number", async (_, answer) => {
    install(OLD);
    const url = await start();
    install(NEW, `case "$*" in *--schema-version*) [ -e '${scratch}/ready' ] || { ${answer}; };; esac`);
    await until("it is asked twice", () => calls(NEW).filter((call) => call === "mcp --schema-version").length >= 2);
    expect(await versionAt(url)).toMatchObject({ build: OLD, stays: null });
    writeFileSync(path.join(scratch, "ready"), "");
    await servedBy(url, NEW);
    expect(said).not.toContain("stays on");
  });

  test.each([
    ["version", "exit 1", null, "does not say its version"],
    ["schema version", `case "$*" in *--schema-version*) exit 1;; esac`, NEW, "does not say which record it can read"],
  ])("a build that goes on giving no %s leaves the dashboard as it is, with the reason", async (_, first, version, reason) => {
    install(OLD);
    const url = await start({ STAND_IN_READY_MS: String(SHORT_READY_MS) });
    install(NEW, first);
    const stays = await staying(url);
    expect(stays.installed).toBe(version);
    expect(stays.reason).toContain(reason);
    expect(stays.reason).toEndWith("it is asked again every 2 seconds");
  });

  test("a replacement that fails serves on, on the same port, and is not tried again", async () => {
    install(OLD);
    const url = await start();
    // It can no longer be started once it has answered its last question; its time, size and inode stay.
    install(NEW, `case "$*" in *--schema-version*) chmod 644 "$0";; esac`);
    const stays = await staying(url);
    expect(stays.reason).toStartWith("replacing its process failed (");
    expect(await versionAt(url)).toMatchObject({ build: OLD });
    await Bun.sleep(SEVERAL_LOOKS_MS);
    expect(said.match(/stays on/g)).toHaveLength(1);
    expect(running!.exitCode).toBeNull();
    expect(await stop()).toBe(0);
  });

  test("a change being served is finished first", async () => {
    install(OLD);
    const url = await start();
    const { token } = (await (await fetch(`${url}/api/token`)).json()) as { token: string };
    const { port } = new URL(url);
    const body = JSON.stringify({ key: "background", value: "aurora" });
    const socket = connect(Number(port), "127.0.0.1");
    let answer = "";
    socket.on("data", (chunk) => (answer += String(chunk)));
    socket.write(`POST /api/theme HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nx-tmb-token: ${token}\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 5)}`);
    install(NEW);
    await until("the build was asked", () => calls(NEW).includes("mcp --schema-version"));
    await Bun.sleep(SEVERAL_LOOKS_MS);
    expect(await versionAt(url)).toMatchObject({ build: OLD, stays: null });
    socket.write(body.slice(5));
    await until("the change is answered", () => answer.includes("HTTP/1.1"));
    expect(answer).toStartWith("HTTP/1.1 200");
    await servedBy(url, NEW);
    socket.destroy();
  });

  test("a code graph build the dashboard started is finished first", async () => {
    git(record.dir, "init", "-q", "-b", "main");
    git(record.dir, "commit", "-q", "--allow-empty", "-m", "first");
    record.set("base_branch", "main");
    const mayEnd = path.join(scratch, "build-may-end");
    install(OLD);
    const url = await start({ STAND_IN_BUILD_ENDS: mayEnd });
    const { token } = (await (await fetch(`${url}/api/token`)).json()) as { token: string };
    const asked = await fetch(`${url}/api/graph/build`, { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: "{}" });
    expect(await asked.json()).toMatchObject({ builds: [{ started: true, state: "running" }] });
    install(NEW);
    await until("the build was asked", () => calls(NEW).includes("mcp --schema-version"));
    await Bun.sleep(SEVERAL_LOOKS_MS);
    expect(await versionAt(url)).toMatchObject({ build: OLD, stays: null });
    writeFileSync(mayEnd, "");
    await servedBy(url, NEW);
  });
});

describe.skipIf(process.platform === "win32")("where a process cannot be replaced", () => {
  test("the dashboard stays and gives that reason", async () => {
    install(OLD);
    const stopped = Promise.withResolvers<void>();
    const told = Promise.withResolvers<DashboardStays>();
    let isStopped = false;
    const served = serveFollowing({
      file: installed, stateDir: path.join(scratch, "state"), version: OLD, projectDir: record.dir, pid: process.pid, env: {}, port: 1, execve: null, lookMs: LOOK_MS,
      start: (port) => ({ port, url: "", isBusy: () => false, stop: async () => void (isStopped = true) }),
      onServing: () => install(NEW),
      untilStopped: () => stopped.promise,
      onStays: told.resolve,
      onNoEntry: () => {},
    });
    expect(await within("the dashboard says that it stays", told.promise)).toEqual({ installed: NEW, reason: "this system cannot replace a running process" });
    expect(isStopped).toBe(false);
    stopped.resolve();
    await within("the dashboard ends", served);
    expect(isStopped).toBe(true);
  });
});
