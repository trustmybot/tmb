// How `tmb role start` ends with its host's process: a host that ends at once, and one whose own child outlives it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { RoleCommand } from "../../../src/cli/commands/role.ts";
import { HUMAN } from "../../../src/cli/program/index.ts";
import { type HostCommand, registerResume, registerSubscriptionHost } from "../../../src/engine/index.ts";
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

test("resuming a subscription conversation checks its own cap before reserving the answer", async () => {
  const { store, dir } = record;
  const host = "quota-resume";
  const role = "designer";
  registerSubscriptionHost(host);
  registerRoleCommand(host, () => ({ argv: ["unused"] }));
  registerResume(host, { holds: () => true, command: () => ({ argv: ["unused"] }) });
  record.set("host_roles", { [host]: "planner" });
  record.set("work_balancer", { enabled: true, limits: { [host]: { weekly: 80 } } });
  const session = store.openSession({ host, hostSessionId: "conversation", role, launchFolder: "." });
  const actor = { kind: "agent", role, host, session } as const;
  const runId = store.appendRun(actor, { role, host, billing: "subscription" });
  store.bindRunAgent(actor, runId, "conversation", "start-" + runId, {});
  const { id } = store.questions.ask(actor, { runId, question: "Which screen?" });
  store.endRun(actor, runId, { outcome: "stopped", stopCause: "input_required" });
  store.questions.answer(HUMAN, id, "Home", "planner");
  const errors: string[] = [];
  const command = new RoleCommand({ output: { out: () => {}, err: (message) => errors.push(message) }, cwd: () => dir }, [], {
    env: {}, stdin: {}, readStdin: async () => "", once: () => {},
    readQuota: async (id) => {
      expect(id).toBe(host);
      return { source: "fixture", observedAt: Date.now(), weekly: { used: 80, resetAt: Date.now() + 10000 } };
    },
  });
  expect(await command.run(["start", role, "--resume", id])).toBe(1);
  expect(errors.join(" ")).toContain("weekly 80%");
  expect(store.questions.reservation(id)).toBeNull();
});
