// `tmb hook` starts the price copy that is due after its answer to a session start or to the end of a run or a
// session, on every host, and `tmb role start` once its report is stored: from an installed build only and never with TMB_NO_UPDATE=1. Every process is a stand-in: no network, no detached process.
import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { followPrices, HookCommand } from "../../../src/cli/commands/hook.ts";
import { RoleCommand } from "../../../src/cli/commands/role.ts";
import type { HostAdapter } from "../../../src/adapters/host-adapter.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { SyncCommand } from "../../../src/cli/commands/sync.ts";
import { openSplitSession, price, priceFetch, splitUsage } from "../../lib/prices.ts";
import { handleEvent, openRecord, registerRoleCommand, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const INSTALLED = "/$bunfs/root/tmb";
const SOURCE = "/opt/tmb/src/cli/index.ts";
const COPY = ["/opt/tmb/bin/tmb", "sync", "prices"];
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
let record: TestRecord;
let project: string;

beforeEach(() => {
  delete process.env.CLAUDE_PROJECT_DIR;
  // Not a git repo, so no listener starts and each spawn is the copy's.
  record = openRecord();
  project = record.dir;
  openSplitSession(record.store, "a");
});

afterEach(() => {
  setSystemTime();
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
  record.close();
});

type HookFields = { event?: string; main?: string; env?: Record<string, string | undefined>; host?: string; spawnThrows?: boolean; input?: Record<string, unknown> };

/** Runs `tmb hook` in this process; returns its exit code, its answer, each command spawned, and what it had answered at the first spawn. */
async function hook({ event = "session-start", main = INSTALLED, env = {}, host = "claude-code", spawnThrows = false, input = {} }: HookFields = {}) {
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
    readStdin: async () => JSON.stringify({ cwd: project, session_id: "s1", hook_event_name: "SessionStart", source: "startup", ...input }),
    once: () => undefined,
    exit: () => undefined,
  } as unknown as ProcessPorts;
  const seams = {
    spawn: (command: readonly string[]) => {
      // What follows a session start is hook-sync.test.ts's.
      if (command.at(-1) === "after-session-start") return 7;
      answeredAtSpawn ??= out;
      spawned.push(command);
      if (spawnThrows) throw new Error("spawn exploded");
      return 7;
    },
  };
  const code = await new HookCommand(new Runtime(ports), seams).run(["--host", host, event]);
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

test("starts none with TMB_NO_UPDATE=1, from source, even with a file to update named, or on an event that ends nothing", async () => {
  expect((await hook({ env: { TMB_NO_UPDATE: "1" } })).spawned).toEqual([]);
  expect((await hook({ main: SOURCE })).spawned).toEqual([]);
  expect((await hook({ main: SOURCE, env: { TMB_UPDATE_FILE: "/opt/tmb/bin/tmb" } })).spawned).toEqual([]);
  expect((await hook({ event: "user-prompt-submit" })).spawned).toEqual([]);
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

const T0 = "2026-12-21T09:00:00.000Z";
/** The last copy, minutes before T0 and good, looked for the one model used so far. */
const copiedMinutesAgo = (): void => record.store.prices.setCopyState({ readAt: "2026-12-21T08:55:00.000Z", triedAt: "2026-12-21T08:55:00.000Z", failure: null, lookedFor: [{ vendor: null, models: ["a"] }], dueFor: [] });

/** Each host's events that end a run or a session. */
const ENDS = [
  ["claude-code", "subagent-stop"], ["claude-code", "stop"], ["claude-code", "session-end"],
  ["codex", "subagent-stop"], ["codex", "stop"], ["codex", "session-end"],
  ["antigravity", "stop"],
] as const;

for (const [host, event] of ENDS) {
  test(`${event} on ${host} answers, then starts one copy at once for a model the last copy did not look for`, async () => {
    setSystemTime(new Date(T0));
    copiedMinutesAgo();
    const input = { workspacePaths: [project], conversationId: "s1", rootConversationId: "s1", fullyIdle: true };
    expect((await hook({ host, event, input })).spawned).toEqual([]);
    openSplitSession(record.store, "b");
    expect((await hook({ host, event, input, env: { TMB_NO_UPDATE: "1" } })).spawned).toEqual([]);
    const ended = await hook({ host, event, input });
    expect({ code: ended.code, spawned: ended.spawned, answered: ended.answeredAtSpawn === ended.out }).toEqual({ code: 0, spawned: [COPY], answered: true });
    expect((await hook({ host, event, input })).spawned).toEqual([]);
  });
}

test("a run that ended with no amount gets it from the copy its stop starts, at the price in force when it ran", async () => {
  setSystemTime(new Date(T0));
  copiedMinutesAgo();
  record.store.createRole({ kind: "agent", role: "planner", host: "test" }, { name: "counter", purpose: "Counts lines.", prompt: "You count lines." });
  const transcript = path.join(project, "session.jsonl");
  const usage = { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  writeFileSync(transcript, `${JSON.stringify({ type: "assistant", timestamp: "2026-12-21T10:00:00.000Z", message: { id: "m-1", model: "new-model", usage, content: [] } })}\n`);
  await hook({ event: "user-prompt-submit", input: { prompt: "agent=counter\nCount them." } });
  const [opened] = record.store.runs.openRuns("counter");
  const run = () => record.store.getRun(opened!.id)!;
  const stopped = await hook({ event: "stop", input: { transcript_path: transcript } });
  expect(run()).toMatchObject({ endedAt: expect.any(String), amount: { lines: [], missing: [{ model: "new-model", why: "no_price" }] } });
  expect(stopped.spawned).toEqual([COPY]);

  // What the started process does: the rest of the spawned command.
  const prices = [price({ model: "new-model", amount: 3 }), price({ model: "new-model", amount: 9, valid_from: "2026-12-22T07:00:00.000Z" })];
  setSystemTime(new Date("2026-12-23T09:00:00.000Z"));
  const ports = { env: process.env, stderr: { isTTY: false }, stdout: { write: () => true }, cwd: () => project, main: INSTALLED } as unknown as ProcessPorts;
  expect(await new SyncCommand(new Runtime(ports), { prices: { fetch: priceFetch({ prices }) } }).run(stopped.spawned[0]!.slice(2))).toBe(0);
  expect(run().amount).toMatchObject({ lines: [{ model: "new-model", day: "2026-12-21", low: 3, high: 3, currency: "USD" }], missing: [] });
});

/** Runs `tmb role start` in this process on a stand-in host whose session claims the run and used `model`; returns its end and each command spawned. */
async function roleStart(model: string, env: Record<string, string | undefined> = {}, spawnThrows = false) {
  const out: string[] = [];
  const err: string[] = [];
  const spawned: (readonly string[])[] = [];
  // Reads its prompt to the end, as a host does: one that ends before spawn returns gives this runtime no exit event.
  registerRoleCommand("host-a", () => ({ argv: [process.execPath, "-e", "process.stdin.resume()"] }));
  const hostSessionId = `role-${model}`;
  const reading = { report: { hostSessionId, error: null }, answer: "Counted.", model, provider: "anthropic", usage: [splitUsage(model)], tools: null, nestedTools: null };
  // The host's session claims its run before the process ends, as its own hooks do.
  const claims = () => {
    handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "host-a", hostSessionId, folder: project, prompt: "agent=counter" });
    return reading;
  };
  const host = { id: "host-a", name: "Host A", runReader: () => ({ read: () => true, end: claims }) } as unknown as HostAdapter;
  const runtime = new Runtime({ env: { ...process.env, TMB_NO_UPDATE: undefined, ...env }, main: INSTALLED, execPath: "/opt/tmb/bin/tmb", stderr: { isTTY: false } } as unknown as ProcessPorts);
  const spawn = (command: readonly string[]) => {
    spawned.push(command);
    if (spawnThrows) throw new Error("spawn exploded");
    return 7;
  };
  const prices = { copiesPrices: runtime.copiesPrices, ownCommand: () => runtime.ownCommand(), spawn };
  const code = await new RoleCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => project }, [host], { env: process.env, stdin: {}, readStdin: async () => "", once: () => undefined }, prices).run(["start", "counter", "agent=counter", "--host", "host-a"]);
  return { code, out, err, spawned };
}

test("a role start starts one copy once its host's report is stored, and its result is the same with none or a failed one", async () => {
  copiedMinutesAgo();
  record.set("host_roles", { "host-a": "planner" });
  record.store.createRole({ kind: "agent", role: "planner", host: "test" }, { name: "counter", purpose: "Counts lines.", prompt: "You count lines." });
  const result = { code: 0, out: ["Counted."], err: [] };
  expect(await roleStart("b", { TMB_NO_UPDATE: "1" })).toEqual({ ...result, spawned: [] });
  expect(await roleStart("b", {}, true)).toEqual({ ...result, spawned: [COPY] });
  // The failed try holds the next one back for an hour.
  expect(await roleStart("c")).toEqual({ ...result, spawned: [] });
  copiedMinutesAgo();
  expect(await roleStart("c")).toEqual({ ...result, spawned: [COPY] });
  expect(record.store.modelRequests.modelsByProvider()).toContainEqual({ provider: "anthropic", models: ["b", "c"] });
});
