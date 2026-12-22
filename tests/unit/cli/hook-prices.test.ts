// `tmb hook session-start` starts the day's price copy after its answer, on every host, from an installed
// build only and never with TMB_NO_UPDATE=1. Every process is a stand-in: no network, no detached process.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { followPrices, HookCommand, type SessionStartSync } from "../../../src/cli/commands/hook.ts";
import type { HostAdapter } from "../../../src/adapters/host-adapter.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { openProjectStore } from "../../../src/engine/index.ts";
import { openSplitSession } from "../../lib/prices.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const INSTALLED = "/$bunfs/root/tmb";
const SOURCE = "/opt/tmb/src/cli/index.ts";
const COPY = ["/opt/tmb/bin/tmb", "sync", "prices"];
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
let project: string;

beforeEach(() => {
  delete process.env.CLAUDE_PROJECT_DIR;
  // Not a git repo, so no listener starts and each spawn is the copy's.
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-hook-prices-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  openSplitSession(opened.store, "a");
  opened.store.close();
});

afterEach(() => {
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
  rmSync(project, { recursive: true, force: true });
});

const noPoll: SessionStartSync = async () => ({ ended: () => true, outcomes: () => [], giveUp: () => false });

type HookFields = { event?: string; main?: string; env?: Record<string, string | undefined>; host?: string; spawnThrows?: boolean };

/** Runs `tmb hook` in this process; returns its exit code, its answer, each command spawned, and what it had answered at the first spawn. */
async function hook({ event = "session-start", main = INSTALLED, env = {}, host = "claude-code", spawnThrows = false }: HookFields = {}) {
  let out = "";
  let answeredAtSpawn: string | undefined;
  const spawned: (readonly string[])[] = [];
  const ports = {
    env: { ...process.env, TMB_STATE_DIR: path.join(project, "state"), TMB_HANDED_OVER: undefined, TMB_NO_UPDATE: undefined, TMB_UPDATE_FILE: undefined, ...env },
    stdin: { isTTY: false },
    stdout: { write: (text: string) => ((out += text), true), isTTY: false },
    stderr: { write: () => true, isTTY: false },
    execPath: "/opt/tmb/bin/tmb",
    pid: process.pid,
    ppid: process.ppid,
    platform: process.platform,
    cwd: () => project,
    main,
    readStdin: async () => JSON.stringify({ cwd: project, session_id: "s1", hook_event_name: "SessionStart", source: "startup" }),
    once: () => undefined,
    exit: () => undefined,
  } as unknown as ProcessPorts;
  const seams = {
    spawn: (command: readonly string[]) => {
      answeredAtSpawn ??= out;
      spawned.push(command);
      if (spawnThrows) throw new Error("spawn exploded");
      return 7;
    },
  };
  const code = await new HookCommand(new Runtime(ports), noPoll, seams).run(["--host", host, event]);
  return { code, out, spawned, answeredAtSpawn };
}

test("a session start answers first, then starts one copy with the running build's command; the next starts none", async () => {
  const first = await hook();
  expect(first.code).toBe(0);
  expect(first.spawned).toEqual([COPY]);
  expect(first.out).not.toBe("");
  expect(first.answeredAtSpawn).toBe(first.out);
  expect((await hook()).spawned).toEqual([]);
});

test("a session start on Codex starts it too", async () => {
  expect((await hook({ host: "codex" })).spawned).toEqual([COPY]);
});

test("starts none with TMB_NO_UPDATE=1, from source, even with a file to update named, or on another event", async () => {
  expect((await hook({ env: { TMB_NO_UPDATE: "1" } })).spawned).toEqual([]);
  expect((await hook({ main: SOURCE })).spawned).toEqual([]);
  expect((await hook({ main: SOURCE, env: { TMB_UPDATE_FILE: "/opt/tmb/bin/tmb" } })).spawned).toEqual([]);
  expect((await hook({ event: "session-end" })).spawned).toEqual([]);
  // The same record starts one once nothing holds it back.
  expect((await hook()).spawned).toEqual([COPY]);
});

test("a copy that cannot start changes neither the answer nor the exit code", async () => {
  const failed = await hook({ spawnThrows: true });
  expect(failed.spawned).toEqual([COPY]);
  expect({ code: failed.code, answered: failed.out === failed.answeredAtSpawn }).toEqual({ code: 0, answered: true });
});

test("an adapter that cannot read its input, or names no project, starts nothing and never throws", () => {
  const spawn = () => {
    throw new Error("nothing may start");
  };
  const unreadable = { sessionProject: () => { throw new Error("unreadable input"); } } as unknown as HostAdapter;
  expect(() => followPrices(unreadable, "{}", ["/bin/tmb"], { spawn })).not.toThrow();
  expect(() => followPrices({} as HostAdapter, "{}", ["/bin/tmb"], { spawn })).not.toThrow();
});
