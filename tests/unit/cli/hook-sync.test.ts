// A planner's session start waits for nothing: it answers from the record, then starts one process of its
// own that polls the remote and runs doctor's quick checks, whose count the next start says. Every process
// and poll is a stand-in.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AfterStartCommand } from "../../../src/cli/commands/doctor/index.ts";
import { HookCommand, type ListenerSeams } from "../../../src/cli/commands/hook.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { fakeEnv } from "../../lib/feedback.ts";
import { git } from "../../lib/git.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../lib/project.ts";
import { existingRecord, openRecord, type TestRecord } from "../../lib/record.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import { wireProject, wireRoleHook } from "../../lib/wired-project.ts";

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

type HookFields = { now?: Date; input?: Record<string, unknown>; spawn?: ListenerSeams["spawn"]; feedbackState?: string };

/** Runs `tmb hook <event>` in this process, on the dev channel with its feedback state in `feedbackState` when given; returns its exit code, its context, each process it started and what it had answered at the first. */
async function hook(event = "session-start", { now = T0, input = {}, spawn = () => 7, feedbackState }: HookFields = {}) {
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
  const own = runtime(stdin, (text) => (out += text));
  if (feedbackState !== undefined) own.feedbackEnvironment = () => fakeEnv({ stateDir: feedbackState });
  const code = await new HookCommand(own, seams).run([event]);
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

const scratch: string[] = [];
afterEach(() => {
  for (const folder of scratch.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function scratchFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), "tmb-hook-sync-"));
  scratch.push(folder);
  return folder;
}

/** The arguments of each `git fetch` that `run` starts, from a git first on PATH that notes them; with `answers` false no fetch reaches its remote. */
async function fetchesOf(run: () => Promise<unknown>, answers = true): Promise<string[]> {
  const bin = scratchFolder();
  const log = path.join(bin, "fetches");
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\nif [ "$1" = fetch ]; then echo "$*" >> '${log}'; ${answers ? "" : "exit 128; "}fi\nexec '${Bun.which("git")}' "$@"\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  try {
    await run();
  } finally {
    process.env.PATH = before;
  }
  return existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
}

/** A reviewed feature branch with no pull request, whose work is on origin's main while the clone's copy of main is still at the base. */
function mergedOnOrigin(): string {
  const origin = scratchFolder();
  git(origin, "init", "-q", "--bare", "-b", "main");
  const base = gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
  git(project, "remote", "add", "origin", origin);
  git(project, "push", "-q", "origin", "main");
  git(project, "checkout", "-q", "-b", "feat/reviewed");
  const tip = commitFiles(project, { "b.txt": "b\n" }, "the feature's change");
  git(project, "checkout", "-q", "main");
  git(project, "push", "-q", "origin", `${tip}:refs/heads/main`);
  git(project, "update-ref", "refs/remotes/origin/main", base);
  const id = record.store.createFeature(PLANNER, { name: "feat/reviewed", baseBranch: "main", baseCommit: base });
  record.store.appendTask(PLANNER, { issueId: createIssue("The work"), title: "work", state: "done", kind: "code", featureId: id, commitSha: tip, baseCommit: base });
  record.store.appendReview(PLANNER, { featureId: id, commitSha: tip, verdict: "pass" });
  return id;
}

const ENDED = "## Pull requests and local merges that ended since the last session";
const FETCH_MAIN = expect.stringMatching(/^fetch .*origin \+refs\/heads\/main:refs\/remotes\/origin\/main$/);

test.skipIf(process.platform === "win32")("a start with a reviewed branch and an origin that does not answer fetches nothing; the process that follows it fetches the base branch", async () => {
  mergedOnOrigin();
  expect(await fetchesOf(hook, false)).toEqual([]);
  const order: string[] = [];
  expect(await fetchesOf(() => afterStart(async () => void order.push("polled")), false)).toEqual([FETCH_MAIN]);
  expect(order).toEqual(["polled"]);
  // The fetch that failed kept nothing from the checks.
  expect(record.store.startChecks.state().found).not.toBeNull();
});

test.skipIf(process.platform === "win32")("a start with pull requests off fetches nothing for a branch whose pull request is open either", async () => {
  const id = mergedOnOrigin();
  record.set("sync", SYNC_OFF);
  record.store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: "https://github.com/o/r/pull/1" });
  expect(await fetchesOf(hook)).toEqual([]);
  expect(await fetchesOf(afterStart)).toEqual([FETCH_MAIN]);
  await hook("session-start", { input: { session_id: "s2" } });
  expect(record.store.getFeature(id)!.state).toBe("merged");
});

test("a merge the process fetched is recorded and told once, by the next start", async () => {
  const id = mergedOnOrigin();
  expect((await hook()).context).not.toContain(ENDED);
  await afterStart();
  // It only fetches.
  expect(record.store.getFeature(id)!.state).toBe("open");
  await Bun.sleep(5);
  const next = (await hook("session-start", { input: { session_id: "s2" } })).context;
  expect(next).toContain(ENDED);
  expect(next).toContain("- feat/reviewed: the base branch main at ");
  expect(record.store.getFeature(id)!.state).toBe("merged");
  await Bun.sleep(5);
  expect((await hook("session-start", { input: { session_id: "s3" } })).context).not.toContain(ENDED);
});

const REMOTE = "github.com/trustmybot/tmb";
const READING = "GitHub is being read now";
const UNREAD = "The remote could not be read";
const HELD = "This brief is the record as of the last sync";
const LISTS = ["issues", "comments", "review_comments", "pull_requests", "milestones", "releases", "tags"];

/** A time a minute after the start, inside the floor of the poll that kept it. */
const IN_FLOOR = "2026-12-26T09:01:00.000Z";

function onGithub(): void {
  git(project, "init", "-q");
  git(project, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git");
}

/** Gives the project a GitHub origin whose last poll kept `lastError` on every list, and a floor until `claimUntil`. */
function lastPoll(lastError: string | null, syncedAt: string | null = null, claimUntil = IN_FLOOR): void {
  onGithub();
  for (const list of LISTS) record.putSyncRow(REMOTE, list, { lastError, syncedAt, claimUntil });
}

const linesOf = (context: string) => context.split("\n").filter((line) => [UNREAD, READING, HELD].some((opening) => line.includes(opening)));
const unreadLines = async () => linesOf((await hook()).context);

const PAST_FLOOR = "2026-12-26T08:02:00.000Z";
const AGAIN = "Read an issue again before you act on it.";

test("a start whose poll is left to the process says in one line when the record was last synced", async () => {
  lastPoll(null, "2026-12-26T08:00:00.000Z", PAST_FLOOR);
  expect(await unreadLines()).toEqual([`${READING}, so this brief is the record as of the last sync: ${REMOTE} (last synced 2026-12-26T08:00:00.000Z). ${AGAIN}`]);
});

test("a start before the first poll says the remote was never synced", async () => {
  onGithub();
  expect(await unreadLines()).toEqual([`${READING}, so this brief is the record as of the last sync: ${REMOTE} (never synced). ${AGAIN}`]);
});

test("a last poll that could not read and a poll left to the process are one line", async () => {
  lastPoll("no_network: offline", "2026-11-29T08:00:00.000Z", PAST_FLOOR);
  expect(await unreadLines()).toEqual([`${READING}, so this brief is the record as of the last sync: ${REMOTE} (not read at the last try, no_network: offline; last synced 2026-11-29T08:00:00.000Z). ${AGAIN}`]);
});

/** A whole poll at 23:00, then the listener's read of the comment lists alone at `at`, whose floor ends two minutes later. */
function commentsReadAt(at: string): void {
  lastPoll(null, "2026-12-25T23:00:00.000Z", "2026-12-25T23:02:00.000Z");
  const claimUntil = new Date(Date.parse(at) + 2 * 60_000).toISOString();
  for (const list of ["comments", "review_comments"]) record.putSyncRow(REMOTE, list, { syncedAt: at, claimUntil });
}

test("a later read of the comments alone does not make the brief younger than its issues", async () => {
  commentsReadAt("2026-12-26T08:50:00.000Z");
  expect(await unreadLines()).toEqual([`${READING}, so this brief is the record as of the last sync: ${REMOTE} (last synced 2026-12-25T23:00:00.000Z). ${AGAIN}`]);
});

test("a start held back by the comments' floor, or by the listener's claim on them, gives the age and does not say GitHub is being read", async () => {
  const held = [`${HELD}: ${REMOTE} (last synced 2026-12-25T23:00:00.000Z). ${AGAIN}`];
  commentsReadAt("2026-12-26T08:59:00.000Z");
  expect(await unreadLines()).toEqual(held);
  for (const list of ["comments", "review_comments"]) record.putSyncRow(REMOTE, list, { syncedAt: "2026-12-26T08:57:00.000Z", claimedBy: "listener@host", claimUntil: IN_FLOOR });
  expect(await unreadLines()).toEqual(held);
});

test("a start while another process reads the remote says so too, and one the remote asked to wait does not", async () => {
  lastPoll(null, "2026-12-26T08:00:00.000Z");
  for (const list of LISTS) record.putSyncRow(REMOTE, list, { syncedAt: "2026-12-26T08:00:00.000Z", claimedBy: "other@host", claimUntil: IN_FLOOR });
  expect(await unreadLines()).toHaveLength(1);
  for (const list of LISTS) record.putSyncRow(REMOTE, list, { syncedAt: "2026-12-26T08:00:00.000Z", claimUntil: PAST_FLOOR, waitUntil: "2026-12-26T10:00:00.000Z" });
  expect(await unreadLines()).toEqual([`${HELD}: ${REMOTE} (last synced 2026-12-26T08:00:00.000Z). ${AGAIN}`]);
});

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
  lastPoll(null, "2026-12-26T08:59:00.000Z");
  expect(await unreadLines()).toEqual([]);
  for (const list of LISTS) record.putSyncRow(REMOTE, list, { lastError: "no_network: offline", claimUntil: IN_FLOOR });
  expect(await unreadLines()).toHaveLength(1);
  const opened = existingRecord(project);
  opened.set("sync", SYNC_OFF);
  opened.close();
  expect(await unreadLines()).toEqual([]);
  for (const list of LISTS) record.putSyncRow(REMOTE, list, { claimUntil: PAST_FLOOR });
  expect(await unreadLines()).toEqual([]);
});

// trustmybot/tmb#561: the lines are the hook's own, so a refresh whose line is reworded fails here.
const NOTICE = "## tmb's feedback program";

test("the feedback notice is told once when the starts say only the brief's age", async () => {
  lastPoll("no_network: offline", "2026-11-29T08:00:00.000Z");
  const feedbackState = scratchFolder();
  const first = (await hook("session-start", { feedbackState })).context;
  expect(first).toContain(UNREAD);
  expect(first).toContain(NOTICE);
  expect((await hook("session-start", { feedbackState })).context).not.toContain(NOTICE);
});

test("a start that refreshed the host files says so before the brief's age, and the next start gives the feedback notice again", async () => {
  lastPoll("no_network: offline", "2026-11-29T08:00:00.000Z");
  const own = runtime("", () => undefined);
  const command = own.tmbCommand();
  writeFileSync(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { tmb: { command: command[0], args: [...command.slice(1), "mcp"] } } }));
  wireProject(record, { program: own.runningProgram().name, version: "0.0.1", command });
  const feedbackState = scratchFolder();
  const start = async () => (await hook("session-start", { feedbackState })).context;
  const refreshed = await start();
  expect(refreshed).toMatch(/## tmb's files in this project\n\ntmb refreshed this project's host files .*The remote could not be read/);
  expect(refreshed).toContain(NOTICE);
  expect(await start()).toContain(NOTICE);
  expect(await start()).not.toContain(NOTICE);
});
