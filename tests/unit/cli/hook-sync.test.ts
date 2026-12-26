// A planner's session start waits for nothing: it answers from the record, then starts one process of its
// own that polls the remote and runs doctor's quick checks, whose count the next start says. Every process
// and poll is a stand-in.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { AfterStartCommand } from "../../../src/cli/commands/doctor/index.ts";
import { HookCommand, type ListenerSeams } from "../../../src/cli/commands/hook.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { git } from "../../lib/git.ts";
import { existingRecord, openRecord, type TestRecord } from "../../lib/record.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import { wireRoleHook } from "../../lib/wired-project.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const AFTER = [process.execPath, "/opt/tmb/src/cli/index.ts", "after-session-start"];
const T0 = new Date("2026-12-26T09:00:00.000Z");
const minutesLater = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
let record: TestRecord;
let project: string;

beforeEach(() => {
  // The host's own variable would name the project this test runs in, not the one under test.
  delete process.env.CLAUDE_PROJECT_DIR;
  record = openRecord();
  project = record.dir;
  wireRoleHook(project);
});

afterEach(() => {
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
  record.close();
});

function runtime(stdin: string, write: (text: string) => void): Runtime {
  return new Runtime({
    env: process.env,
    stdin: { isTTY: false },
    stdout: { write: (text: string) => (write(text), true), isTTY: false },
    stderr: { write: () => true, isTTY: false },
    execPath: process.execPath,
    pid: process.pid,
    ppid: process.ppid,
    platform: process.platform,
    cwd: () => project,
    main: "/opt/tmb/src/cli/index.ts",
    readStdin: async () => stdin,
    once: () => undefined,
    exit: () => undefined,
  } as unknown as ProcessPorts);
}

type HookFields = { now?: Date; input?: Record<string, unknown>; spawn?: ListenerSeams["spawn"] };

/** Runs `tmb hook <event>` in this process; returns its exit code, its context, each process it started and what it had answered at the first. */
async function hook(event = "session-start", { now = T0, input = {}, spawn = () => 7 }: HookFields = {}) {
  let out = "";
  let answeredAtSpawn: string | undefined;
  const spawned: (readonly string[])[] = [];
  const seams: ListenerSeams = {
    now: () => now,
    alive: () => true,
    spawn: (command, options) => {
      answeredAtSpawn ??= out;
      spawned.push(command);
      return spawn(command, options);
    },
  };
  const stdin = JSON.stringify({ hook_event_name: "SessionStart", source: "startup", session_id: "s1", cwd: project, ...input });
  const code = await new HookCommand(runtime(stdin, (text) => (out += text)), seams).run([event]);
  return { code, spawned, answered: out !== "" && answeredAtSpawn === out, context: out === "" ? "" : (JSON.parse(out).hookSpecificOutput.additionalContext as string) };
}

/** Runs what a start's process runs, with `poll` for the remote. */
const afterStart = (poll: (projectDir: string) => Promise<unknown> = async () => []) => new AfterStartCommand(runtime("", () => undefined), poll).run([]);

const createIssue = (title: string) => record.store.createIssue(PLANNER, { title });

test("a session start whose poll never ends still answers, and only then starts the one process that polls", async () => {
  createIssue("Already in the record");
  let polled = 0;
  const neverEnds = () => (polled++, new Promise<never>(() => {}));
  const started = await hook("session-start", { spawn: () => (void afterStart(neverEnds), 7) });
  expect(started).toMatchObject({ code: 0, answered: true, spawned: [AFTER] });
  expect(started.context).toContain("Already in the record");
  await Bun.sleep(0);
  expect(polled).toBe(1);
});

test("a start close behind starts none, and one two minutes later does", async () => {
  expect((await hook()).spawned).toEqual([AFTER]);
  expect((await hook("session-start", { now: minutesLater(1), input: { session_id: "s2" } })).spawned).toEqual([]);
  expect((await hook("session-start", { now: minutesLater(2) })).spawned).toEqual([AFTER]);
});

test("one that cannot start changes neither the answer nor the exit code, and holds the next start's back no longer", async () => {
  const thrown = await hook("session-start", { spawn: () => { throw new Error("spawn exploded"); } });
  expect(thrown).toMatchObject({ code: 0, answered: true, spawned: [AFTER] });
  expect((await hook("session-start", { spawn: () => null })).spawned).toEqual([AFTER]);
  expect((await hook()).spawned).toEqual([AFTER]);
});

test("the role's hook and every other event start none", async () => {
  expect((await hook("session-start-role")).context).not.toBe("");
  const others = [await hook("session-start-role"), await hook("user-prompt-submit", { input: { hook_event_name: "UserPromptSubmit" } }), await hook("session-end", { input: { hook_event_name: "SessionEnd" } })];
  expect(others.flatMap(({ spawned }) => spawned)).toEqual([]);
});

test("the start runs no check, and the next one says what the process found, with its time", async () => {
  // An unattended kind of work doctor counts: a task in progress that no run is on.
  record.store.appendTask(PLANNER, { issueId: createIssue("An issue"), title: "Nobody runs it", state: "in_progress", kind: "code" });
  expect((await hook()).context).not.toContain("a look: ");
  const order: string[] = [];
  expect(await afterStart(async (projectDir) => void order.push(projectDir, String(record.store.startChecks.state().found)))).toBe(0);
  // Polled first, so the checks read what it brought.
  expect(order).toEqual([project, "null"]);
  const { at, things } = record.store.startChecks.state().found!;
  expect(things).toBeGreaterThan(0);
  expect((await hook()).context).toMatch(new RegExp(`${things} things? needs? a look: \`\\S+ doctor\` \\(checked ${at}\\)`));
});

test("a poll that throws still leaves the checks to run", async () => {
  expect(await afterStart(() => Promise.reject(new Error("no syncer")))).toBe(0);
  expect(record.store.startChecks.state().found).not.toBeNull();
});

test("the session that started, and one opened meanwhile, are not counted as left open", async () => {
  await afterStart();
  const before = record.store.startChecks.state().found!.things;
  await hook("session-start", { now: new Date(Date.now() - 1_000) });
  expect(record.store.startChecks.state().startingSession).toBe(record.store.sessionOf("claude-code", "s1")!.id);
  record.store.openSession({ host: "claude-code", hostSessionId: "s2", role: "planner" });
  await afterStart();
  expect(record.store.startChecks.state().found!.things).toBe(before);
});

const REMOTE = "github.com/trustmybot/tmb";
const UNREAD = "The remote could not be read";
const LISTS = ["issues", "comments", "review_comments", "pull_requests", "milestones", "releases", "tags"];

/** Gives the project a GitHub origin whose last poll kept `lastError` on every list. */
function lastPoll(lastError: string | null, syncedAt: string | null = null): void {
  git(project, "init", "-q");
  git(project, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git");
  for (const list of LISTS) record.putSyncRow(REMOTE, list, { lastError, syncedAt, claimUntil: "2026-12-26T08:02:00.000Z" });
}

const unreadLines = async () => (await hook()).context.split("\n").filter((line) => line.includes(UNREAD));

test("a last poll that could not reach the remote adds one line naming the reason and the last sync, not the listener's start", async () => {
  lastPoll("no_network: could not reach api.github.com", "2026-11-29T08:00:00.000Z");
  record.putSyncRow(REMOTE, "listener", { syncedAt: "2026-11-30T09:00:00.000Z" });
  expect(await unreadLines()).toEqual([`${UNREAD} at the last try, so this brief is from the record as it is: ${REMOTE} (no_network: could not reach api.github.com; last synced 2026-11-29T08:00:00.000Z).`]);
});

test("a remote never synced is said to be never synced", async () => {
  lastPoll("no_sign_in: gh is not signed in");
  expect(await unreadLines()).toEqual([expect.stringContaining(`${REMOTE} (no_sign_in: gh is not signed in; never synced).`)]);
});

test("a last poll that read, sync turned off or no GitHub origin adds no line", async () => {
  expect(await unreadLines()).toEqual([]);
  lastPoll(null, "2026-12-26T08:00:00.000Z");
  expect(await unreadLines()).toEqual([]);
  for (const list of LISTS) record.putSyncRow(REMOTE, list, { lastError: "no_network: offline" });
  expect(await unreadLines()).toHaveLength(1);
  const opened = existingRecord(project);
  opened.set("sync", SYNC_OFF);
  opened.close();
  expect(await unreadLines()).toEqual([]);
});
