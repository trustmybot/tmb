// How `tmb role start` ends with its host's process: a host that ends at once, and one whose own child outlives it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { dispatchPlan } from "../../../src/cli/commands/subscription-routing.ts";
import { appendOpenTask } from "../../lib/task-fixtures.ts";
import { RoleCommand } from "../../../src/cli/commands/role.ts";
import { HUMAN } from "../../../src/cli/program/index.ts";
import type { HostCommand } from "../../../src/engine/index.ts";
import { openRecord, registerRoleCommand, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

/** The stand-ins are shell scripts, which Windows does not run. */
const POSIX = process.platform !== "win32";

/** A host whose own command tmb registered, and which takes an API key; the program it names is the test's. */
const PAID_HOST = { id: "claude-code", program: "claude" };
const MADE_UP_KEY = "made-up-key-0123456789";
/** How often a test starts a host that ends at once: whether it ends before its start returns differs from start to start. */
const REPEATED_STARTS = 20;

let record: TestRecord;

beforeEach(() => {
  record = openRecord({ host_roles: { "host-a": "planner", [PAID_HOST.id]: "planner" } });
  record.store.createRole(HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
  record.set("role_hosts", { designer: "host-a" });
});

afterEach(() => record.close());

type Printed = { code: number; out: string[]; err: string[] };

/** Starts the role with `flags` on a stand-in for the host `id`, whose programs are looked up in the record's folder first; returns the start's exit code and what it printed. */
async function startHost(id: string, ...flags: string[]): Promise<Printed> {
  const said: string[] = [];
  const reader = { read: (line: string) => said.push(line) > 0, end: () => ({ report: { hostSessionId: null, error: null }, answer: said.join("\n") || null, model: null }) };
  const apiKey = { variable: "TMB_HOST_A_KEY", hostVariable: "HOST_A_KEY", vendorVariable: "VENDOR_KEY" };
  const host = { id, name: "Host A", apiKey, runReader: () => reader } as unknown as HostAdapter;
  const out: string[] = [];
  const err: string[] = [];
  const starter = new RoleCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => record.dir }, [host], {
    env: { ...process.env, PATH: `${record.dir}${path.delimiter}${process.env.PATH}` },
    apiKeys: new Map([[id, MADE_UP_KEY]]),
    stdin: {},
    readStdin: async () => "",
    once: () => {},
  });
  return { code: await starter.run(["start", "designer", "agent=designer", ...flags]), out, err };
}

/** Runs the role on a stand-in host that runs `command`. */
function startCommand(command: HostCommand): Promise<Printed> {
  registerRoleCommand("host-a", () => command);
  return startHost("host-a");
}

/** The command of a stand-in host that is the shell script `body`, a program called `name`. */
function script(body: string, name = "host.sh"): HostCommand {
  const program = path.join(record.dir, name);
  writeFileSync(program, `#!/bin/sh\n${body}`, { mode: 0o755 });
  return { argv: [program] };
}

/** Runs the role on the host that is the shell script `body`; returns the start's exit code and its answer. */
async function startOn(body: string): Promise<{ code: number; out: string[] }> {
  const { code, out } = await startCommand(script(body));
  return { code, out };
}

describe.skipIf(!POSIX)("a start ends with its host", () => {
  test("that is an empty script, with exit code 0", async () => {
    expect(await startOn("")).toEqual({ code: 0, out: [] });
  });

  test("that fails at once, with the host's exit code", async () => {
    expect(await startOn("exit 7\n")).toEqual({ code: 7, out: [] });
  });

  test("that a signal ends at once, with the signal's exit code", async () => {
    expect(await startOn("kill -KILL $$\n")).toEqual({ code: 137, out: [] });
  });

  test("that prints and ends at once, with its answer and exit code each time", async () => {
    const command = script("echo drawn\nexit 3\n");
    for (let start = 0; start < REPEATED_STARTS; start += 1) expect(await startCommand(command)).toMatchObject({ code: 3, out: ["drawn"] });
  });

  test("that the user's API key pays for and that fails at once, with its message shown and the key hidden each time", async () => {
    script('echo "refused $HOST_A_KEY" >&2\nexit 4\n', PAID_HOST.program);
    for (let start = 0; start < REPEATED_STARTS; start += 1) {
      const { code, err } = await startHost(PAID_HOST.id, "--host", PAID_HOST.id, "--billing", "api");
      expect({ code, first: err[0] }).toEqual({ code: 4, first: "refused <API key>" });
    }
  });

  test("with a last line that has no newline", async () => {
    expect(await startOn("printf 'first\\nlast'\n")).toEqual({ code: 0, out: ["first\nlast"] });
  });

  test("with a line break and a character that each came in two chunks read as one", async () => {
    expect(await startOn("printf 'a\\r'\nsleep 0.2\nprintf '\\nb\\303'\nsleep 0.2\nprintf '\\251\\n'\n")).toEqual({ code: 0, out: ["a\nb\u00e9"] });
  });

  test("that never reads a prompt longer than its pipe holds", async () => {
    expect(await startCommand({ ...script("echo drawn\nexit 3\n"), stdin: "x".repeat(1_000_000) })).toMatchObject({ code: 3, out: ["drawn"] });
  });

  test("two seconds after it, when a child of the host keeps the output open", async () => {
    const childPid = path.join(record.dir, "child.pid");
    const startedAt = performance.now();
    try {
      expect(await startOn(`sleep 25 &\necho $! > '${childPid}'\necho drawn\nexit 3\n`)).toEqual({ code: 3, out: ["drawn"] });
      const tookMs = performance.now() - startedAt;
      expect(tookMs).toBeGreaterThanOrEqual(1_990);
      expect(tookMs).toBeLessThan(20_000);
    } finally {
      process.kill(Number(readFileSync(childPid, "utf8")), "SIGKILL");
    }
  });
});

test("a host that is not installed is named as such", async () => {
  expect(await startCommand({ argv: ["no-such-host-program"] })).toEqual({
    code: 1,
    out: [],
    err: ["tmb role start: Host A could not start: no-such-host-program is not installed, or not on PATH"],
  });
});

test("dispatch rechecks Claude after a slow Codex probe and rejects stale Codex evidence", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  try {
    const quota = (used: number) => ({
      program: "/fixture/claude",
      account: "a".repeat(64), source: "fake", observedAt: Date.now(), weekly: { used, resetAt: now + 900_000 },
    });
    let claude = quota(42);
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    record.set("quota_balancer", { enabled: true, limits: { "claude-code": { weekly: 90 } } });
    const task = appendOpenTask(record.store, record.dir, { kind: "agent", role: "planner", host: "codex" });
    const ready = Promise.withResolvers<void>();
    const plan = dispatchPlan(use => use(record.store), record.dir, { role: "worker", prompt: "task_id=" + task },
      undefined, undefined, {}, async (host) => {
        if (host === "claude-code") {
          const reading = { ...claude, recheck: () => claude };
          ready.resolve();
          return reading;
        }
        await ready.promise;
        setSystemTime(new Date(now + 10));
        claude = quota(90);
        return { program: "/fixture/codex", account: "a".repeat(64), source: "fake", observedAt: now - 300_000,
          weekly: { used: 1, resetAt: now + 900_000 } };
      });
    await expect(plan).rejects.toThrow(/weekly 90%.*codex: stale|codex: stale.*weekly 90%/);
  } finally {
    setSystemTime();
  }
});

test("dispatch follows earlier and later resets at unchanged usage on retries", async () => {
  const now = Date.now();
  setSystemTime(new Date(now));
  try {
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    const task = appendOpenTask(record.store, record.dir, { kind: "agent", role: "planner", host: "codex" });
    const legacy = await dispatchPlan(use => use(record.store), record.dir,
      { role: "worker", prompt: "task_id=" + task, host: "codex" }, undefined, undefined, {},
      async () => { throw new Error("Legacy start should not probe quota"); });
    expect(legacy?.argv[0]).toBe("codex");
    record.set("quota_balancer", { enabled: true });
    for (const minutes of [30, 10, 40]) {
      const plan = await dispatchPlan(use => use(record.store), record.dir, { role: "worker", prompt: "task_id=" + task },
        undefined, undefined, {}, async (host) => ({
          program: host === "codex" ? "/fixture/codex" : "/fixture/claude",
          account: "a".repeat(64), source: "fake", observedAt: now,
          weekly: host === "codex" ? { used: 50, resetAt: now + minutes * 60_000 }
            : { used: 50, resetAt: now + 60_000, scoringResetAt: now + 20 * 60_000 },
        }));
      expect(plan?.host).toBe(minutes < 20 ? "codex" : "claude-code");
      expect(plan?.argv[0]).toBe(minutes < 20 ? "/fixture/codex" : "/fixture/claude");
    }
  } finally {
    setSystemTime();
  }
});
